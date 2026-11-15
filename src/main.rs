//! offline-merge: a laptop and a phone (two replica processes) share a parts list through a virtual cable.
//!
//!   offline-merge scenario partition-1            the story, two Rust replica processes
//!   offline-merge scenario all --phone ts         all five, the phone is the TypeScript replica (node)
//!   offline-merge scenario all --memory           in one process, no sockets (how the golden files are made)
//!   offline-merge golden                          write `expect` into scenarios/*.json from the in-memory run
//!   offline-merge replica --name laptop --cable 127.0.0.1:PORT    one replica process (the driver starts these)
//!   offline-merge schema                          the ce-db schema entry of the Part record
use ce_db_core::canonical;
use db_replica::{Edit, Op, Replica, State};
use net_partition::Cable;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let code = match args.first().map(String::as_str) {
        Some("scenario") => scenario_cmd(&args[1..]),
        Some("golden") => golden_cmd(&args[1..]),
        Some("replica") => replica_cmd(&args[1..]),
        Some("schema") => {
            println!("{}", db_replica::schema_entry());
            0
        }
        _ => {
            eprintln!("usage: offline-merge scenario <partition-N|all> [--phone rs|ts] [--laptop rs|ts] [--memory] [--dir scenarios] [--out proof]\n       offline-merge golden [--dir scenarios]\n       offline-merge replica --name NAME --cable ADDR\n       offline-merge schema");
            2
        }
    };
    std::process::exit(code);
}

fn opt(args: &[String], name: &str) -> Option<String> {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1).cloned())
}
fn flag(args: &[String], name: &str) -> bool {
    args.iter().any(|a| a == name)
}

// ---------------------------------------------------------------- the replica process

fn send(w: &Mutex<TcpStream>, v: &Value) {
    let mut s = canonical(v);
    s.push('\n');
    let _ = w.lock().unwrap().write_all(s.as_bytes());
}

fn replica_cmd(args: &[String]) -> i32 {
    let name = opt(args, "--name").expect("--name");
    let cable = opt(args, "--cable").expect("--cable");
    let r = Arc::new(Mutex::new(Replica::new(&name)));
    let ctl = TcpListener::bind("127.0.0.1:0").unwrap();
    // sync: a version vector every 30 ms; the peer answers with the ops it holds that we lack
    let c = TcpStream::connect(&cable).expect("cable");
    let _ = c.set_nodelay(true);
    let w = Arc::new(Mutex::new(c.try_clone().unwrap()));
    send(&w, &json!({ "t": "hi", "name": name }));
    {
        let (r, w) = (r.clone(), w.clone());
        std::thread::spawn(move || loop {
            let vv = r.lock().unwrap().vv();
            send(&w, &json!({ "t": "vv", "vv": vv }));
            std::thread::sleep(Duration::from_millis(30));
        });
    }
    {
        let (r, w) = (r.clone(), w.clone());
        std::thread::spawn(move || {
            for line in BufReader::new(c).lines() {
                let Ok(line) = line else { break };
                let Ok(m) = serde_json::from_str::<Value>(&line) else { continue };
                match m["t"].as_str() {
                    Some("vv") => {
                        let missing = r.lock().unwrap().missing(&m["vv"]);
                        if !missing.is_empty() {
                            send(&w, &json!({ "t": "ops", "ops": missing.iter().map(Op::to_json).collect::<Vec<_>>() }));
                        }
                    }
                    Some("ops") => {
                        let ops: Vec<Op> = m["ops"].as_array().into_iter().flatten().filter_map(|v| Op::from_json(v).ok()).collect();
                        r.lock().unwrap().receive(ops);
                    }
                    _ => {}
                }
            }
        });
    }
    println!("CONTROL {}", ctl.local_addr().unwrap());
    let _ = std::io::stdout().flush();
    let Ok((s, _)) = ctl.accept() else { return 1 };
    let mut out = s.try_clone().unwrap();
    for line in BufReader::new(s).lines() {
        let Ok(line) = line else { break };
        let q: Value = serde_json::from_str(&line).unwrap_or(Value::Null);
        let a = control(&r, &q);
        let mut t = canonical(&a);
        t.push('\n');
        if out.write_all(t.as_bytes()).is_err() || q["c"] == "quit" {
            break;
        }
    }
    0
}

/// One control request: `set`, `delete`, `state`, `log`, `quit`.
fn control(r: &Mutex<Replica>, q: &Value) -> Value {
    let mut r = r.lock().unwrap();
    if let Some(at) = q["at"].as_u64() {
        r.wall = Some(at);
    }
    let res = match q["c"].as_str() {
        Some("set") => r.local(Edit::Set { key: q["key"].as_str().unwrap_or("").into(), fields: q["fields"].as_object().cloned().unwrap_or_default() }),
        Some("delete") => r.local(Edit::Delete { key: q["key"].as_str().unwrap_or("").into() }),
        Some("state") => return json!({ "ok": true, "state": r.state().to_json(), "vv": r.vv(), "log_len": r.log.len() }),
        Some("log") => return json!({ "ok": true, "log": r.log.iter().map(Op::to_json).collect::<Vec<_>>() }),
        Some("quit") => return json!({ "ok": true }),
        _ => return json!({ "ok": false, "err": "unknown request" }),
    };
    match res {
        Ok(op) => json!({ "ok": true, "op": op.to_json() }),
        Err(e) => json!({ "ok": false, "err": e }),
    }
}

// ---------------------------------------------------------------- the two sides of a scenario

trait Side {
    fn label(&self) -> String;
    fn req(&mut self, q: Value) -> Value;
}

struct Mem(Replica);
impl Side for Mem {
    fn label(&self) -> String {
        "in-memory rust replica".into()
    }
    fn req(&mut self, q: Value) -> Value {
        let m = Mutex::new(self.0.clone());
        let a = control(&m, &q);
        self.0 = m.into_inner().unwrap();
        a
    }
}

struct Proc {
    lang: String,
    child: Child,
    r: BufReader<TcpStream>,
    w: TcpStream,
}
impl Proc {
    fn spawn(lang: &str, name: &str, cable: &str) -> Result<Proc, String> {
        let mut cmd = if lang == "ts" {
            let js = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("ts/dist/src/proc.js");
            if !js.exists() {
                return Err(format!("{} is missing: run (cd ts && npm install && npm run build) first", js.display()));
            }
            let mut c = Command::new("node");
            c.arg(js);
            c
        } else {
            Command::new(std::env::current_exe().unwrap())
        };
        if lang != "ts" {
            cmd.arg("replica");
        }
        cmd.args(["--name", name, "--cable", cable]).stdout(Stdio::piped()).stderr(Stdio::inherit());
        let mut child = cmd.spawn().map_err(|e| format!("start {lang} replica: {e}"))?;
        let mut first = String::new();
        BufReader::new(child.stdout.take().unwrap()).read_line(&mut first).map_err(|e| e.to_string())?;
        let addr = first.trim().strip_prefix("CONTROL ").ok_or(format!("{lang} replica said {first:?}"))?.to_string();
        let w = TcpStream::connect(addr).map_err(|e| e.to_string())?;
        let _ = w.set_nodelay(true);
        Ok(Proc { lang: lang.into(), r: BufReader::new(w.try_clone().unwrap()), w, child })
    }
}
impl Side for Proc {
    fn label(&self) -> String {
        format!("{} replica process, pid {}", if self.lang == "ts" { "typescript" } else { "rust" }, self.child.id())
    }
    fn req(&mut self, q: Value) -> Value {
        let mut t = canonical(&q);
        t.push('\n');
        self.w.write_all(t.as_bytes()).unwrap();
        let mut l = String::new();
        self.r.read_line(&mut l).unwrap();
        serde_json::from_str(&l).unwrap_or(json!({ "ok": false, "err": l }))
    }
}
impl Drop for Proc {
    fn drop(&mut self) {
        let _ = self.req(json!({ "c": "quit" }));
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn st(s: &mut dyn Side) -> Value {
    s.req(json!({ "c": "state" }))
}
fn log_of(s: &mut dyn Side) -> Vec<Op> {
    s.req(json!({ "c": "log" }))["log"].as_array().into_iter().flatten().filter_map(|v| Op::from_json(v).ok()).collect()
}
fn state_of(v: &Value) -> State {
    let mut s = State::default();
    for r in v["state"]["rows"].as_array().into_iter().flatten() {
        s.live.insert(r["id"].as_str().unwrap().into(), canonical(r));
    }
    s.gone = v["state"]["gone"].as_array().into_iter().flatten().filter_map(|k| k.as_str().map(String::from)).collect();
    s
}

/// The link between the two sides: in memory a direct exchange, between processes the net.partition cable.
enum Link {
    Mem { plugged: bool },
    Cable(Cable),
}

/// In memory: one exchange each way (what the processes do over the cable, without the sockets).
fn mem_sync(x: &mut Mem, y: &mut Mem) {
    let m = y.0.missing(&x.0.vv());
    x.0.receive(m);
    let m = x.0.missing(&y.0.vv());
    y.0.receive(m);
}

/// Between processes: wait until both sides hold the same ops (only while plugged in). Returns the wait.
fn settle(c: &Cable, a: &mut dyn Side, b: &mut dyn Side) -> Result<Duration, String> {
    let t0 = Instant::now();
    if !c.plugged() {
        return Ok(t0.elapsed());
    }
    loop {
        let (sa, sb) = (st(a), st(b));
        if sa["vv"] == sb["vv"] {
            return Ok(t0.elapsed());
        }
        if t0.elapsed() > Duration::from_secs(10) {
            return Err(format!("no convergence in 10 s: {} vs {}", sa["vv"], sb["vv"]));
        }
        std::thread::sleep(Duration::from_millis(2));
    }
}

fn short(v: &Value) -> String {
    match v {
        Value::Object(o) => o.iter().map(|(k, v)| format!("{k}={v}")).collect::<Vec<_>>().join(" "),
        other => other.to_string(),
    }
}

struct Outcome {
    result: Value,
    logs: Vec<(String, Vec<Op>)>,
    pass: bool,
}

fn run(sc: &Value, langs: (&str, &str), memory: bool, quiet: bool) -> Result<Outcome, String> {
    let names: Vec<String> = sc["replicas"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
    let (na, nb) = (names[0].clone(), names[1].clone());
    let say = |s: String| {
        if !quiet {
            println!("{s}");
        }
    };
    let mut ma = Mem(Replica::new(&na));
    let mut mb = Mem(Replica::new(&nb));
    let (mut pa, mut pb);
    let mut link;
    let cable_addr;
    if memory {
        link = Link::Mem { plugged: true };
        cable_addr = "in memory".to_string();
        pa = None;
        pb = None;
    } else {
        let c = Cable::start().map_err(|e| e.to_string())?;
        cable_addr = c.addr.clone();
        pa = Some(Proc::spawn(langs.0, &na, &c.addr)?);
        pb = Some(Proc::spawn(langs.1, &nb, &c.addr)?);
        let t0 = Instant::now();
        while c.peers().len() < 2 {
            if t0.elapsed() > Duration::from_secs(5) {
                return Err("the replicas did not reach the cable".into());
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        link = Link::Cable(c);
    }
    say(format!("{}  {}", sc["id"].as_str().unwrap(), sc["title"].as_str().unwrap()));
    {
        let la = if memory { ma.label() } else { pa.as_ref().unwrap().label() };
        let lb = if memory { mb.label() } else { pb.as_ref().unwrap().label() };
        say(format!("  {na}: {la}   {nb}: {lb}   cable: {cable_addr}"));
    }
    let mut cut_vv: Option<(Value, Value)> = None;
    let mut plugs = vec![];
    let mut refused = vec![];
    let mut converge_ms = vec![];
    let mut seeded = 0usize;
    let mut dropped_at_cut = 0u64;
    macro_rules! sides {
        () => {
            if memory {
                (&mut ma as &mut dyn Side, &mut mb as &mut dyn Side)
            } else {
                (pa.as_mut().unwrap() as &mut dyn Side, pb.as_mut().unwrap() as &mut dyn Side)
            }
        };
    }
    // the scripted physical clocks: every replica starts at its `clock` value, each step sets it to `at`
    {
        let (a, b) = sides!();
        a.req(json!({ "c": "state", "at": sc["clock"][&na].as_u64().unwrap_or(0) }));
        b.req(json!({ "c": "state", "at": sc["clock"][&nb].as_u64().unwrap_or(0) }));
    }
    for step in sc["steps"].as_array().unwrap() {
        if let Some(d) = step["do"].as_str() {
            match d {
                "clock" => {
                    let (a, b) = sides!();
                    let s: &mut dyn Side = if step["on"] == na.as_str() { a } else { b };
                    s.req(json!({ "c": "state", "at": step["at"] }));
                    say(format!("  {:>6} {:<6} clock reads {} ({})", step["at"].as_u64().unwrap_or(0), step["on"].as_str().unwrap(), step["at"], step["note"].as_str().unwrap_or("")));
                }
                "cut" => {
                    match &mut link {
                        Link::Mem { plugged } => *plugged = false,
                        Link::Cable(c) => c.cut(),
                    }
                    let (a, b) = sides!();
                    cut_vv = Some((st(a)["vv"].clone(), st(b)["vv"].clone()));
                    if let Link::Cable(c) = &link {
                        dropped_at_cut = c.counts().1;
                    }
                    say("  ---- cable pulled out".into());
                }
                "plug" => {
                    let before = {
                        let (a, b) = sides!();
                        (state_of(&st(a)), state_of(&st(b)))
                    };
                    if let Link::Cable(_) = &link {
                        // apart long enough for the sync loops to try (and the cable to drop) a few rounds
                        std::thread::sleep(Duration::from_millis(300));
                    }
                    let dropped0 = if let Link::Cable(c) = &link { c.counts().1 } else { 0 };
                    let t0 = Instant::now();
                    match &mut link {
                        Link::Mem { plugged } => *plugged = true,
                        Link::Cable(c) => c.plug(),
                    }
                    match &link {
                        Link::Mem { plugged: true } => mem_sync(&mut ma, &mut mb),
                        Link::Cable(c) => {
                            let (a, b) = sides!();
                            settle(c, a, b)?;
                        }
                        _ => {}
                    }
                    let wait = t0.elapsed();
                    let (a, b) = sides!();
                    let (la, lb) = (log_of(a), log_of(b));
                    let (va, vb) = cut_vv.take().unwrap_or((json!({}), json!({})));
                    let since = |log: &[Op], who: &str, vv: &Value| -> Vec<Op> {
                        log.iter().filter(|o| o.by == who && o.seq > vv.get(who).and_then(Value::as_u64).unwrap_or(0)).cloned().collect()
                    };
                    let (oa, ob) = (since(&la, &na, &va), since(&lb, &nb, &vb));
                    let res = db_diff::resolve(&oa, &ob);
                    let after = (state_of(&st(a)), state_of(&st(b)));
                    let dropped_apart = dropped0 - dropped_at_cut;
                    if memory {
                        say(format!("  ---- cable plugged in: {} and {} merged", na, nb));
                    } else {
                        say(format!(
                            "  ---- cable plugged in: both sides equal after {} ms ({} sync messages dropped while apart)",
                            wait.as_millis(),
                            dropped_apart
                        ));
                        converge_ms.push(wait.as_millis() as u64);
                    }
                    for r in &res {
                        let lost: Vec<String> = r["lost"].as_array().unwrap().iter().map(|l| format!("{} {}", l["by"].as_str().unwrap(), short(l.get("fields").unwrap_or(&l["value"])))).collect();
                        say(format!(
                            "       {:<4} {:<5} {} {} wins{}  ({})",
                            r["key"].as_str().unwrap(),
                            r["field"].as_str().unwrap_or("row"),
                            r["winner"]["by"].as_str().unwrap(),
                            if r["winner"]["value"] == "deleted" { "deleted".to_string() } else { r["winner"]["value"].to_string() },
                            if lost.is_empty() { String::new() } else { format!(" over {}", lost.join(", ")) },
                            r["rule"].as_str().unwrap()
                        ));
                    }
                    for (who, d) in [(&na, db_diff::row_diffs(&before.0, &after.0)), (&nb, db_diff::row_diffs(&before.1, &after.1))] {
                        let mut parts = vec![];
                        for (k, f) in d["changed"].as_object().unwrap() {
                            parts.push(format!("{k} {}", short(f)));
                        }
                        for k in d["added"].as_array().unwrap() {
                            parts.push(format!("{} added", k.as_str().unwrap()));
                        }
                        for k in d["removed"].as_array().unwrap() {
                            parts.push(format!("{} removed", k.as_str().unwrap()));
                        }
                        if !parts.is_empty() {
                            say(format!("       {who} took: {}", parts.join(", ")));
                        }
                    }
                    plugs.push(json!({
                        "resolutions": res,
                        "changed": { na.clone(): db_diff::row_diffs(&before.0, &after.0), nb.clone(): db_diff::row_diffs(&before.1, &after.1) },
                    }));
                }
                other => return Err(format!("unknown step {other}")),
            }
            continue;
        }
        let on = step["on"].as_str().unwrap();
        let at = step["at"].as_u64().unwrap();
        let mut reqs = vec![];
        if let Some(rows) = step["seed"].as_array() {
            for row in rows {
                let mut f = row.as_object().unwrap().clone();
                let key = f.remove("id").unwrap();
                reqs.push(json!({ "c": "set", "key": key, "fields": f, "at": at }));
            }
        } else if let Some(k) = step["set"].as_str() {
            reqs.push(json!({ "c": "set", "key": k, "fields": step["fields"], "at": at }));
        } else if let Some(k) = step["delete"].as_str() {
            reqs.push(json!({ "c": "delete", "key": k, "at": at }));
        }
        {
            let (a, b) = sides!();
            let s: &mut dyn Side = if on == na { a } else { b };
            for q in &reqs {
                let ans = s.req(q.clone());
                let what = if q["c"] == "delete" { format!("delete {}", q["key"].as_str().unwrap()) } else { format!("set {} {}", q["key"].as_str().unwrap(), short(&q["fields"])) };
                if ans["ok"] == true {
                    if step["seed"].is_null() {
                        say(format!("  {at:>6} {on:<6} {what:<42} hlc {}", db_replica::Op::from_json(&ans["op"]).unwrap().hlc.label()));
                    } else {
                        seeded += 1;
                    }
                } else {
                    let e = ans["err"].as_str().unwrap_or("").to_string();
                    say(format!("  {at:>6} {on:<6} {what:<42} refused: {e}"));
                    refused.push(json!({ "on": on, "at": at, "request": what, "err": e }));
                }
            }
            if !step["seed"].is_null() {
                say(format!("  {at:>6} {on:<6} seeded {seeded} parts"));
                seeded = 0;
            }
        }
        match &link {
            Link::Mem { plugged: true } => mem_sync(&mut ma, &mut mb),
            Link::Cable(c) => {
                let (a, b) = sides!();
                settle(c, a, b)?;
            }
            _ => {}
        }
    }
    let (a, b) = sides!();
    let (sa, sb) = (st(a), st(b));
    let (la, lb) = (log_of(a), log_of(b));
    let (ha, hb) = (sa["state"]["hash"].as_str().unwrap().to_string(), sb["state"]["hash"].as_str().unwrap().to_string());
    let result = json!({
        "id": sc["id"],
        "hash": { na.clone(): ha, nb.clone(): hb },
        "equal": ha == hb,
        "rows": sa["state"]["rows"],
        "gone": sa["state"]["gone"],
        "plugs": plugs,
        "refused": refused,
        "log_len": { na.clone(): la.len(), nb.clone(): lb.len() },
    });
    let expect = &sc["expect"];
    let mut pass = ha == hb;
    say(format!("  {na:<6} {ha}\n  {nb:<6} {hb}   {}", if ha == hb { "equal" } else { "DIFFERENT" }));
    if !expect.is_null() {
        let mut bad = vec![];
        if expect["hash"].as_str() != Some(ha.as_str()) {
            bad.push(format!("hash: golden {}", expect["hash"]));
        }
        for k in ["rows", "gone", "plugs", "refused", "log_len"] {
            if canonical(&expect[k]) != canonical(&result[k]) {
                bad.push(format!("{k} differs from the golden file"));
            }
        }
        pass &= bad.is_empty();
        say(format!("  golden {} ({})  {}", expect["hash"].as_str().unwrap_or("?"), sc["conformance"].as_str().unwrap_or(""), if bad.is_empty() { "PASS".into() } else { format!("FAIL: {}", bad.join("; ")) }));
    }
    if !converge_ms.is_empty() {
        say(format!("  converged after plug-in: {} ms", converge_ms.iter().map(|m| m.to_string()).collect::<Vec<_>>().join(", ")));
    }
    let mut result = result;
    result["converge_ms"] = json!(converge_ms);
    Ok(Outcome { result, logs: vec![(na, la), (nb, lb)], pass })
}

fn load(dir: &str) -> Vec<(String, Value)> {
    let mut v: Vec<_> = std::fs::read_dir(dir)
        .unwrap_or_else(|e| panic!("{dir}: {e}"))
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().map_or(false, |x| x == "json"))
        .collect();
    v.sort();
    v.into_iter().map(|p| (p.display().to_string(), serde_json::from_str(&std::fs::read_to_string(&p).unwrap()).unwrap())).collect()
}

fn scenario_cmd(args: &[String]) -> i32 {
    let Some(which) = args.first().cloned() else {
        eprintln!("which scenario? partition-1 .. partition-5, or all");
        return 2;
    };
    let dir = opt(args, "--dir").unwrap_or_else(|| concat!(env!("CARGO_MANIFEST_DIR"), "/scenarios").into());
    let out = opt(args, "--out");
    let memory = flag(args, "--memory");
    let la = opt(args, "--laptop").unwrap_or("rs".into());
    let lb = opt(args, "--phone").unwrap_or("rs".into());
    let summary = opt(args, "--summary");
    let mut sum = vec![];
    let mut all_pass = true;
    let mut n = 0;
    for (_, sc) in load(&dir) {
        let id = sc["id"].as_str().unwrap().to_string();
        if which != "all" && which != id {
            continue;
        }
        n += 1;
        match run(&sc, (&la, &lb), memory, false) {
            Ok(o) => {
                all_pass &= o.pass;
                let names: Vec<&String> = o.logs.iter().map(|(n, _)| n).collect();
                sum.push(json!({ "id": id, "hash": o.result["hash"][names[0].as_str()], "pass": o.pass, "converge_ms": o.result["converge_ms"] }));
                if let Some(out) = &out {
                    let d = format!("{out}/{id}");
                    std::fs::create_dir_all(&d).unwrap();
                    for (name, log) in &o.logs {
                        let text: String = log.iter().map(|op| op.line() + "\n").collect();
                        std::fs::write(format!("{d}/{name}.ops.jsonl"), text).unwrap();
                    }
                    let mut r = o.result.clone();
                    r.as_object_mut().unwrap().remove("converge_ms");
                    std::fs::write(format!("{d}/result.json"), serde_json::to_string_pretty(&r).unwrap() + "\n").unwrap();
                }
            }
            Err(e) => {
                println!("  ERROR {e}");
                all_pass = false;
            }
        }
        println!();
    }
    if n == 0 {
        eprintln!("no scenario {which} in {dir}");
        return 2;
    }
    if let Some(p) = summary {
        std::fs::write(p, serde_json::to_string(&sum).unwrap()).unwrap();
    }
    println!("{n} scenario(s), {}", if all_pass { "all PASS" } else { "FAIL" });
    if all_pass {
        0
    } else {
        1
    }
}

fn golden_cmd(args: &[String]) -> i32 {
    let dir = opt(args, "--dir").unwrap_or_else(|| concat!(env!("CARGO_MANIFEST_DIR"), "/scenarios").into());
    for (path, mut sc) in load(&dir) {
        sc.as_object_mut().unwrap().remove("expect");
        let o = run(&sc, ("rs", "rs"), true, true).unwrap();
        let r = &o.result;
        let names: Vec<String> = sc["replicas"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
        sc["expect"] = json!({
            "hash": r["hash"][&names[0]],
            "rows": r["rows"], "gone": r["gone"], "plugs": r["plugs"], "refused": r["refused"], "log_len": r["log_len"],
        });
        std::fs::write(&path, serde_json::to_string_pretty(&sc).unwrap() + "\n").unwrap();
        println!("{path}: {}", r["hash"][&names[0]]);
    }
    0
}
