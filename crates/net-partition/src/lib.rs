//! net.partition: the virtual cable between two peers, for tests.
//!
//! Both peers connect to the cable and say who they are with a first line (`{"t":"hi","name":"laptop"}`). After that
//! every line one peer sends is a sync message: while the cable is plugged in it is passed to the other peer
//! whole, while it is pulled out it is dropped and counted. Nothing is queued, so a pulled cable behaves like a dead
//! network, not a slow one; the peers find out what they missed with their own sync protocol when it comes back.
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;

#[derive(Default)]
struct Shared {
    plugged: AtomicBool,
    forwarded: AtomicU64,
    dropped: AtomicU64,
    peers: Mutex<Vec<(String, TcpStream)>>,
}

/// A running cable. Dropping it does not stop the threads; the process ending does.
#[derive(Clone)]
pub struct Cable {
    pub addr: String,
    s: Arc<Shared>,
}

impl Cable {
    /// Listen on a free loopback port, plugged in.
    pub fn start() -> std::io::Result<Cable> {
        let l = TcpListener::bind("127.0.0.1:0")?;
        let addr = l.local_addr()?.to_string();
        let s = Arc::new(Shared::default());
        s.plugged.store(true, Ordering::SeqCst);
        let s2 = s.clone();
        thread::spawn(move || {
            for c in l.incoming().flatten() {
                let s = s2.clone();
                thread::spawn(move || peer(s, c));
            }
        });
        Ok(Cable { addr, s })
    }
    pub fn cut(&self) {
        self.s.plugged.store(false, Ordering::SeqCst);
    }
    pub fn plug(&self) {
        self.s.plugged.store(true, Ordering::SeqCst);
    }
    pub fn plugged(&self) -> bool {
        self.s.plugged.load(Ordering::SeqCst)
    }
    /// (forwarded, dropped) messages so far.
    pub fn counts(&self) -> (u64, u64) {
        (self.s.forwarded.load(Ordering::SeqCst), self.s.dropped.load(Ordering::SeqCst))
    }
    /// Names of the peers connected so far.
    pub fn peers(&self) -> Vec<String> {
        self.s.peers.lock().unwrap().iter().map(|(n, _)| n.clone()).collect()
    }
}

fn name_of(hello: &str) -> Option<String> {
    let i = hello.find("\"name\":\"")? + 8;
    let j = hello[i..].find('"')?;
    Some(hello[i..i + j].to_string())
}

fn peer(s: Arc<Shared>, c: TcpStream) {
    let _ = c.set_nodelay(true);
    let Ok(w) = c.try_clone() else { return };
    let mut r = BufReader::new(c);
    let mut hello = String::new();
    if r.read_line(&mut hello).unwrap_or(0) == 0 {
        return;
    }
    let Some(me) = name_of(&hello) else { return };
    s.peers.lock().unwrap().push((me.clone(), w));
    let mut line = String::new();
    loop {
        line.clear();
        match r.read_line(&mut line) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        if !s.plugged.load(Ordering::SeqCst) {
            s.dropped.fetch_add(1, Ordering::SeqCst);
            continue;
        }
        let mut peers = s.peers.lock().unwrap();
        let mut sent = false;
        for (n, w) in peers.iter_mut() {
            if *n != me && w.write_all(line.as_bytes()).is_ok() {
                sent = true;
            }
        }
        if sent {
            s.forwarded.fetch_add(1, Ordering::SeqCst);
        } else {
            s.dropped.fetch_add(1, Ordering::SeqCst);
        }
    }
    s.peers.lock().unwrap().retain(|(n, _)| *n != me);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn forwards_when_plugged_drops_when_cut() {
        let cable = Cable::start().unwrap();
        let mut a = TcpStream::connect(&cable.addr).unwrap();
        let b = TcpStream::connect(&cable.addr).unwrap();
        a.write_all(b"{\"t\":\"hi\",\"name\":\"a\"}\n").unwrap();
        (&b).write_all(b"{\"t\":\"hi\",\"name\":\"b\"}\n").unwrap();
        while cable.peers().len() < 2 {
            thread::sleep(Duration::from_millis(5));
        }
        let mut rb = BufReader::new(b.try_clone().unwrap());
        a.write_all(b"one\n").unwrap();
        let mut l = String::new();
        rb.read_line(&mut l).unwrap();
        assert_eq!(l, "one\n");
        cable.cut();
        a.write_all(b"two\n").unwrap();
        while cable.counts().1 < 1 {
            thread::sleep(Duration::from_millis(5));
        }
        cable.plug();
        a.write_all(b"three\n").unwrap();
        l.clear();
        rb.read_line(&mut l).unwrap();
        assert_eq!(l, "three\n");
        // the counter is bumped after the write the reader already saw
        let t0 = std::time::Instant::now();
        while cable.counts() != (2, 1) && t0.elapsed() < Duration::from_secs(2) {
            thread::sleep(Duration::from_millis(2));
        }
        assert_eq!(cable.counts(), (2, 1));
    }
}
