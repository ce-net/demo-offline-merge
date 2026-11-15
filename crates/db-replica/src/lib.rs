//! db.replica: one copy of a ce-db typed collection that keeps working with no connection.
//!
//! Every change is an op in an append-only log, stamped with a hybrid logical clock (HLC). Two replicas sync by
//! sending each other the ops the other has not seen (a version vector says which). The state is a pure function of
//! the set of ops, so two replicas that hold the same ops hold the same rows, whatever order the ops arrived in:
//!
//! - field-level last-writer-wins: each field takes the value of the op with the highest HLC that wrote it;
//! - delete beats edit: a key with any delete op is gone, whatever the clocks say, and stays gone.
//!
//! The rows are typed with `#[derive(Record)]` from ce-db-core: a local edit is checked against the record before it
//! enters the log, rows are stored in ce-db's canonical encoding, and the state hash is SHA-256 over those bytes.
//! The TypeScript replica (`ts/src/replica.ts`) follows the same rules byte for byte.
use ce_db_core::prelude::*;
use ce_db_core::serde_json::{self, json, Value};
use ce_db_core::{canonical, decode_obj, encode, Obj};
use sha2::{Digest, Sha256};
use std::cmp::Ordering;
use std::collections::BTreeMap;

/// One row of the shared parts list.
#[derive(Record, Clone, Debug, PartialEq)]
#[db(app = "offline-merge", collection = "parts", version = 1)]
pub struct Part {
    #[db(key, max = 8)]
    pub id: String,
    #[db(max = 40)]
    pub name: String,
    pub qty: u32,
    #[db(max = 6)]
    pub bin: String,
}

/// A hybrid logical clock reading: physical milliseconds, a counter, and the node that made it. Ordered by all three,
/// so two different ops never compare equal.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Hlc {
    pub w: u64,
    pub c: u32,
    pub n: String,
}

impl Ord for Hlc {
    fn cmp(&self, o: &Self) -> Ordering {
        (self.w, self.c, self.n.as_bytes()).cmp(&(o.w, o.c, o.n.as_bytes()))
    }
}
impl PartialOrd for Hlc {
    fn partial_cmp(&self, o: &Self) -> Option<Ordering> {
        Some(self.cmp(o))
    }
}

impl Hlc {
    pub fn to_json(&self) -> Value {
        json!({ "w": self.w, "c": self.c, "n": self.n })
    }
    pub fn from_json(v: &Value) -> Result<Hlc, String> {
        Ok(Hlc {
            w: v["w"].as_u64().ok_or("hlc.w")?,
            c: v["c"].as_u64().ok_or("hlc.c")? as u32,
            n: v["n"].as_str().ok_or("hlc.n")?.to_string(),
        })
    }
    /// `1000.0.laptop`
    pub fn label(&self) -> String {
        format!("{}.{}.{}", self.w, self.c, self.n)
    }
}

/// A clock's state: the last reading it gave or saw.
#[derive(Clone, Debug)]
pub struct Clock {
    pub node: String,
    pub w: u64,
    pub c: u32,
}

impl Clock {
    pub fn new(node: &str) -> Clock {
        Clock { node: node.into(), w: 0, c: 0 }
    }
    /// A local event at physical time `pt`.
    pub fn tick(&mut self, pt: u64) -> Hlc {
        if pt > self.w {
            self.w = pt;
            self.c = 0;
        } else {
            self.c += 1;
        }
        Hlc { w: self.w, c: self.c, n: self.node.clone() }
    }
    /// An op from elsewhere, received at physical time `pt`.
    pub fn recv(&mut self, m: &Hlc, pt: u64) {
        let w = self.w.max(m.w).max(pt);
        let c = if w == self.w && w == m.w {
            self.c.max(m.c) + 1
        } else if w == self.w {
            self.c + 1
        } else if w == m.w {
            m.c + 1
        } else {
            0
        };
        self.w = w;
        self.c = c;
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Kind {
    /// Write these fields (an insert writes all of them).
    Set(Obj),
    Delete,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Op {
    pub by: String,
    pub seq: u64,
    pub hlc: Hlc,
    pub key: String,
    pub kind: Kind,
}

impl Op {
    pub fn to_json(&self) -> Value {
        let mut o = Obj::new();
        o.insert("by".into(), json!(self.by));
        o.insert("seq".into(), json!(self.seq));
        o.insert("hlc".into(), self.hlc.to_json());
        o.insert("key".into(), json!(self.key));
        match &self.kind {
            Kind::Set(f) => {
                o.insert("kind".into(), json!("set"));
                o.insert("fields".into(), Value::Object(f.clone()));
            }
            Kind::Delete => {
                o.insert("kind".into(), json!("delete"));
            }
        }
        Value::Object(o)
    }
    pub fn from_json(v: &Value) -> Result<Op, String> {
        let kind = match v["kind"].as_str() {
            Some("set") => Kind::Set(v["fields"].as_object().ok_or("op.fields")?.clone()),
            Some("delete") => Kind::Delete,
            _ => return Err("op.kind".into()),
        };
        Ok(Op {
            by: v["by"].as_str().ok_or("op.by")?.into(),
            seq: v["seq"].as_u64().ok_or("op.seq")?,
            hlc: Hlc::from_json(&v["hlc"])?,
            key: v["key"].as_str().ok_or("op.key")?.into(),
            kind,
        })
    }
    /// One line of an op log file: the canonical JSON text.
    pub fn line(&self) -> String {
        canonical(&self.to_json())
    }
}

/// What a local edit asks for.
#[derive(Clone, Debug)]
pub enum Edit {
    Set { key: String, fields: Obj },
    Delete { key: String },
}

/// The merged rows of a set of ops.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct State {
    /// key -> the row in ce-db's canonical encoding
    pub live: BTreeMap<String, String>,
    pub gone: Vec<String>,
}

impl State {
    /// The bytes the hash is taken over: `key<TAB>row<LF>` per live row, then `-<TAB>key<LF>` per deleted key, both
    /// sorted by key.
    pub fn hash_input(&self) -> String {
        let mut s = String::new();
        for (k, row) in &self.live {
            s.push_str(&format!("{k}\t{row}\n"));
        }
        for k in &self.gone {
            s.push_str(&format!("-\t{k}\n"));
        }
        s
    }
    pub fn hash(&self) -> String {
        let d = Sha256::digest(self.hash_input().as_bytes());
        d.iter().map(|b| format!("{b:02x}")).collect()
    }
    pub fn row(&self, key: &str) -> Option<Obj> {
        self.live.get(key).and_then(|t| serde_json::from_str::<Value>(t).ok()).and_then(|v| v.as_object().cloned())
    }
    pub fn to_json(&self) -> Value {
        json!({
            "rows": self.live.values().map(|t| serde_json::from_str::<Value>(t).unwrap()).collect::<Vec<_>>(),
            "gone": self.gone,
            "hash": self.hash(),
        })
    }
}

/// The merge rules: a pure function of the ops, order does not matter.
pub fn merge<'a>(ops: impl IntoIterator<Item = &'a Op>) -> State {
    let mut deleted: BTreeMap<String, bool> = BTreeMap::new();
    let mut fields: BTreeMap<String, BTreeMap<String, (Hlc, Value)>> = BTreeMap::new();
    for op in ops {
        match &op.kind {
            Kind::Delete => {
                deleted.insert(op.key.clone(), true);
            }
            Kind::Set(f) => {
                let row = fields.entry(op.key.clone()).or_default();
                for (name, v) in f {
                    match row.get(name) {
                        Some((h, _)) if *h >= op.hlc => {}
                        _ => {
                            row.insert(name.clone(), (op.hlc.clone(), v.clone()));
                        }
                    }
                }
            }
        }
    }
    let mut st = State::default();
    for (k, _) in deleted.iter() {
        st.gone.push(k.clone());
    }
    for (k, row) in fields {
        if deleted.contains_key(&k) {
            continue;
        }
        let mut o: Obj = row.into_iter().map(|(n, (_, v))| (n, v)).collect();
        o.insert("id".into(), Value::String(k.clone()));
        // a row whose insert has not arrived yet is not shown
        if let Ok(d) = decode_obj::<Part>(&o) {
            if let Ok(text) = encode(&d.value) {
                st.live.insert(k, text);
            }
        }
    }
    st
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// One replica: its clock, its op log in arrival order, and what it has seen from each node.
#[derive(Clone, Debug)]
pub struct Replica {
    pub name: String,
    pub clock: Clock,
    pub log: Vec<Op>,
    pub seen: BTreeMap<String, u64>,
    /// The scripted physical clock (scenarios); None reads the system clock.
    pub wall: Option<u64>,
}

const FIELDS: [&str; 3] = ["name", "qty", "bin"];

impl Replica {
    pub fn new(name: &str) -> Replica {
        Replica { name: name.into(), clock: Clock::new(name), log: vec![], seen: BTreeMap::new(), wall: None }
    }
    fn pt(&self) -> u64 {
        self.wall.unwrap_or_else(now_ms)
    }
    pub fn state(&self) -> State {
        merge(&self.log)
    }
    pub fn vv(&self) -> Value {
        json!(self.seen)
    }

    /// A local edit: checked against the `Part` record and the merge state, then logged. The error is ce-db's.
    pub fn local(&mut self, e: Edit) -> Result<Op, String> {
        let st = self.state();
        let (key, kind) = match e {
            Edit::Delete { key } => {
                if st.gone.contains(&key) {
                    return Err(format!("not found: {key} is already deleted"));
                }
                if !st.live.contains_key(&key) {
                    return Err(format!("not found: {key}"));
                }
                (key, Kind::Delete)
            }
            Edit::Set { key, fields } => {
                if st.gone.contains(&key) {
                    return Err(format!("not found: {key} was deleted"));
                }
                for k in fields.keys() {
                    if !FIELDS.contains(&k.as_str()) {
                        return Err(format!("invalid {k}: not a field of parts"));
                    }
                }
                if fields.is_empty() {
                    return Err("invalid fields: nothing to write".into());
                }
                let mut cand = st.row(&key).unwrap_or_default();
                for (k, v) in &fields {
                    cand.insert(k.clone(), v.clone());
                }
                cand.insert("id".into(), Value::String(key.clone()));
                let d = decode_obj::<Part>(&cand).map_err(|e| e.to_string())?;
                d.value.check().map_err(|e| e.to_string())?;
                // the written fields in their canonical encoding
                let enc = d.value.encode_fields();
                let norm: Obj = fields.keys().map(|k| (k.clone(), enc[k.as_str()].clone())).collect();
                (key, Kind::Set(norm))
            }
        };
        let pt = self.pt();
        let hlc = self.clock.tick(pt);
        let seq = self.seen.get(&self.name).copied().unwrap_or(0) + 1;
        let op = Op { by: self.name.clone(), seq, hlc, key, kind };
        self.seen.insert(self.name.clone(), seq);
        self.log.push(op.clone());
        Ok(op)
    }

    /// The ops a peer with version vector `vv` lacks, each origin in sequence order.
    pub fn missing(&self, vv: &Value) -> Vec<Op> {
        self.log.iter().filter(|o| o.seq > vv.get(&o.by).and_then(Value::as_u64).unwrap_or(0)).cloned().collect()
    }

    /// Ops from a peer: each one is taken once, in sequence order per origin; a gap waits for a resend.
    pub fn receive(&mut self, mut ops: Vec<Op>) -> usize {
        ops.sort_by(|a, b| (a.by.as_bytes(), a.seq).cmp(&(b.by.as_bytes(), b.seq)));
        let pt = self.pt();
        let mut n = 0;
        for op in ops {
            let have = self.seen.get(&op.by).copied().unwrap_or(0);
            if op.seq != have + 1 {
                continue;
            }
            self.clock.recv(&op.hlc, pt);
            self.seen.insert(op.by.clone(), op.seq);
            self.log.push(op);
            n += 1;
        }
        n
    }
}

/// The schema entry this record registers (the same text `defineRecord` gives in TypeScript).
pub fn schema_entry() -> String {
    canonical(&Part::meta().schema_entry())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn set(r: &mut Replica, at: u64, key: &str, f: Value) -> Result<Op, String> {
        r.wall = Some(at);
        r.local(Edit::Set { key: key.into(), fields: f.as_object().unwrap().clone() })
    }
    fn sync(a: &mut Replica, b: &mut Replica) {
        let m = b.missing(&a.vv());
        a.receive(m);
        let m = a.missing(&b.vv());
        b.receive(m);
    }

    #[test]
    fn delete_beats_edit_and_lww_per_field() {
        let (mut a, mut b) = (Replica::new("laptop"), Replica::new("phone"));
        set(&mut a, 1000, "p7", json!({"name": "washer", "qty": 10, "bin": "A1"})).unwrap();
        set(&mut a, 1001, "p12", json!({"name": "bolt", "qty": 10, "bin": "A2"})).unwrap();
        sync(&mut a, &mut b);
        set(&mut a, 2000, "p12", json!({"qty": 40})).unwrap();
        set(&mut b, 2001, "p12", json!({"name": "bolt M6"})).unwrap();
        a.wall = Some(2002);
        a.local(Edit::Delete { key: "p7".into() }).unwrap();
        set(&mut b, 2500, "p7", json!({"qty": 9})).unwrap();
        sync(&mut a, &mut b);
        let (sa, sb) = (a.state(), b.state());
        assert_eq!(sa, sb);
        assert_eq!(sa.gone, vec!["p7".to_string()]);
        assert_eq!(sa.live["p12"], r#"{"_v":1,"bin":"A2","id":"p12","name":"bolt M6","qty":40}"#);
    }

    #[test]
    fn typed_check_refuses() {
        let mut a = Replica::new("laptop");
        assert_eq!(set(&mut a, 1, "p1", json!({"name": "x", "qty": -1, "bin": "A"})).unwrap_err(), "invalid qty: expected an integer in u32");
        assert!(set(&mut a, 1, "p1", json!({"qty": 3})).unwrap_err().starts_with("invalid name"));
        assert!(a.log.is_empty());
    }

    #[test]
    fn hlc_keeps_causality_under_a_slow_clock() {
        let mut c = Clock::new("phone");
        c.recv(&Hlc { w: 5000, c: 0, n: "laptop".into() }, 3000);
        let h = c.tick(3001);
        assert!(h > Hlc { w: 5000, c: 0, n: "laptop".into() });
        assert_eq!((h.w, h.c), (5000, 2));
    }
}
