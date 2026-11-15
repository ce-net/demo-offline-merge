//! db.diff: what happened when two replicas that were apart met again.
//!
//! [`resolve`] takes the ops each side made while apart and says, per key and field, whether the two sides touched the
//! same thing, which op won and by which rule. [`row_diffs`] says what each side saw change in its own rows, with
//! ce-db's field diff (the same diff `update` sends as a patch).
use ce_db_core::serde_json::{json, Value};
use ce_db_core::{diff, Obj};
use db_replica::{Hlc, Kind, Op, State};
use std::collections::BTreeSet;

fn val(op: &Op, field: &str) -> Value {
    match &op.kind {
        Kind::Set(f) => f.get(field).cloned().unwrap_or(Value::Null),
        Kind::Delete => Value::Null,
    }
}

fn why(win: &Hlc, lose: &Hlc) -> &'static str {
    if win.w != lose.w {
        "later hybrid clock"
    } else if win.c != lose.c {
        "same millisecond, higher counter"
    } else {
        "same clock reading, node name breaks the tie"
    }
}

/// The resolutions for keys both sides touched while apart (`a` and `b` are each side's own ops since the cut),
/// sorted by key, then field.
pub fn resolve(a: &[Op], b: &[Op]) -> Vec<Value> {
    let keys = |ops: &[Op]| ops.iter().map(|o| o.key.clone()).collect::<BTreeSet<_>>();
    let both: Vec<String> = keys(a).intersection(&keys(b)).cloned().collect();
    let mut out = vec![];
    for k in both {
        let on = |ops: &[Op]| ops.iter().filter(|o| o.key == k).cloned().collect::<Vec<_>>();
        let (oa, ob) = (on(a), on(b));
        let dels: Vec<&Op> = oa.iter().chain(ob.iter()).filter(|o| o.kind == Kind::Delete).collect();
        if !dels.is_empty() {
            let deleters: BTreeSet<&str> = dels.iter().map(|o| o.by.as_str()).collect();
            let lost: Vec<Value> = oa
                .iter()
                .chain(ob.iter())
                .filter(|o| !deleters.contains(o.by.as_str()))
                .filter_map(|o| match &o.kind {
                    Kind::Set(f) => Some(json!({ "by": o.by, "hlc": o.hlc.label(), "fields": f })),
                    Kind::Delete => None,
                })
                .collect();
            out.push(json!({
                "key": k,
                "field": Value::Null,
                "rule": if deleters.len() > 1 { "both deleted it" } else { "delete beats edit" },
                "winner": { "by": deleters.iter().copied().collect::<Vec<_>>().join("+"), "value": "deleted", "hlc": dels[0].hlc.label() },
                "lost": lost,
            }));
            continue;
        }
        let fields = |ops: &[Op]| {
            ops.iter()
                .flat_map(|o| match &o.kind {
                    Kind::Set(f) => f.keys().cloned().collect::<Vec<_>>(),
                    Kind::Delete => vec![],
                })
                .collect::<BTreeSet<_>>()
        };
        let (fa, fb) = (fields(&oa), fields(&ob));
        for f in fa.union(&fb) {
            let last = |ops: &[Op]| ops.iter().filter(|o| matches!(&o.kind, Kind::Set(x) if x.contains_key(f))).max_by(|x, y| x.hlc.cmp(&y.hlc)).cloned();
            match (last(&oa), last(&ob)) {
                (Some(x), Some(y)) => {
                    let (w, l) = if x.hlc > y.hlc { (x, y) } else { (y, x) };
                    out.push(json!({
                        "key": k, "field": f, "rule": why(&w.hlc, &l.hlc),
                        "winner": { "by": w.by, "value": val(&w, f), "hlc": w.hlc.label() },
                        "lost": [{ "by": l.by, "value": val(&l, f), "hlc": l.hlc.label() }],
                    }));
                }
                (Some(x), None) | (None, Some(x)) => {
                    out.push(json!({
                        "key": k, "field": f, "rule": "only one side wrote this field: both edits kept",
                        "winner": { "by": x.by, "value": val(&x, f), "hlc": x.hlc.label() },
                        "lost": [],
                    }));
                }
                (None, None) => {}
            }
        }
    }
    out
}

/// What changed in one replica's rows from `before` to `after`: added, removed, and per changed row ce-db's diff.
pub fn row_diffs(before: &State, after: &State) -> Value {
    let mut changed = Obj::new();
    let mut added = vec![];
    let mut removed = vec![];
    for (k, _) in &after.live {
        match (before.row(k), after.row(k)) {
            (None, Some(_)) => added.push(k.clone()),
            (Some(o), Some(n)) => {
                let d = diff(&o, &n);
                if !d.is_empty() {
                    changed.insert(k.clone(), Value::Object(d));
                }
            }
            _ => {}
        }
    }
    for k in before.live.keys() {
        if !after.live.contains_key(k) {
            removed.push(k.clone());
        }
    }
    json!({ "added": added, "removed": removed, "changed": changed })
}
