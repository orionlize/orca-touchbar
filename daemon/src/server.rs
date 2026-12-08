//! The Unix socket and the buffered, non-blocking client connections on it.

use anyhow::{bail, Context, Result};
use nix::{
    sys::socket::{getsockopt, sockopt::PeerCredentials},
    unistd::{chown, Group},
};
use serde_json::Value;
use std::{
    fs,
    io::{self, ErrorKind, Read, Write},
    os::unix::{
        fs::{FileTypeExt, PermissionsExt},
        net::{UnixListener, UnixStream},
    },
    time::Instant,
};

use crate::{config::SocketConfig, protocol::{MAX_LINE_BYTES, MAX_OUTBUF_BYTES}};

/// Binds the socket, replacing a stale one, and sets its group and mode.
pub fn bind(cfg: &SocketConfig) -> Result<UnixListener> {
    let path = &cfg.path;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).with_context(|| format!("creating {}", dir.display()))?;
    }
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_socket() => fs::remove_file(path)?,
        Ok(_) => bail!("{} exists and is not a socket", path.display()),
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        Err(e) => return Err(e.into()),
    }
    let listener =
        UnixListener::bind(path).with_context(|| format!("binding {}", path.display()))?;
    listener.set_nonblocking(true)?;
    if let Some(name) = &cfg.group {
        match Group::from_name(name)? {
            Some(group) => chown(path, None, Some(group.gid))
                .with_context(|| format!("giving {} to group {name}", path.display()))?,
            None => eprintln!(
                "tb-slotsd: warning: group \"{name}\" does not exist; only root and the daemon can use the socket"
            ),
        }
    }
    fs::set_permissions(path, fs::Permissions::from_mode(cfg.mode))?;
    eprintln!("tb-slotsd: listening on {}", path.display());
    Ok(listener)
}

pub struct Conn {
    pub stream: UnixStream,
    inbuf: Vec<u8>,
    outbuf: Vec<u8>,
    pub greeted: bool,
    pub name: Option<String>,
    pub uid: u32,
    pub pid: i32,
    pub last_wake: Option<Instant>,
    /// Registered for writability because replies are backed up.
    pub want_write: bool,
}

pub enum ReadOutcome {
    /// Complete lines read so far; `open` is false once the peer is gone or
    /// broke the rules (an over-long line).
    Lines { lines: Vec<Vec<u8>>, open: bool },
}

impl Conn {
    pub fn new(stream: UnixStream) -> io::Result<Conn> {
        stream.set_nonblocking(true)?;
        let (uid, pid) = getsockopt(&stream, PeerCredentials)
            .map(|c| (c.uid(), c.pid()))
            .unwrap_or((u32::MAX, -1));
        Ok(Conn {
            stream,
            inbuf: Vec::new(),
            outbuf: Vec::new(),
            greeted: false,
            name: None,
            uid,
            pid,
            last_wake: None,
            want_write: false,
        })
    }

    pub fn label(&self) -> String {
        match &self.name {
            Some(n) => format!("{n} (uid {}, pid {})", self.uid, self.pid),
            None => format!("uid {}, pid {}", self.uid, self.pid),
        }
    }

    pub fn read_lines(&mut self) -> ReadOutcome {
        let mut buf = [0u8; 64 * 1024];
        let mut open = true;
        loop {
            match self.stream.read(&mut buf) {
                Ok(0) => {
                    open = false;
                    break;
                }
                Ok(n) => self.inbuf.extend_from_slice(&buf[..n]),
                Err(e) if e.kind() == ErrorKind::WouldBlock => break,
                Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                Err(_) => {
                    open = false;
                    break;
                }
            }
            if self.inbuf.len() > MAX_LINE_BYTES && !self.inbuf.contains(&b'\n') {
                break;
            }
        }
        let mut lines = Vec::new();
        while let Some(pos) = self.inbuf.iter().position(|b| *b == b'\n') {
            let mut line: Vec<u8> = self.inbuf.drain(..=pos).collect();
            line.pop();
            if line.last() == Some(&b'\r') {
                line.pop();
            }
            if !line.iter().all(|b| b.is_ascii_whitespace()) {
                lines.push(line);
            }
        }
        if self.inbuf.len() > MAX_LINE_BYTES {
            open = false;
        }
        ReadOutcome::Lines { lines, open }
    }

    /// Queues one message; false when the backlog is too large.
    pub fn queue(&mut self, msg: &Value) -> bool {
        if serde_json::to_writer(&mut self.outbuf, msg).is_err() {
            return false;
        }
        self.outbuf.push(b'\n');
        self.outbuf.len() <= MAX_OUTBUF_BYTES
    }

    /// Writes as much as the socket takes; Ok(true) once everything is out.
    pub fn flush(&mut self) -> io::Result<bool> {
        while !self.outbuf.is_empty() {
            match self.stream.write(&self.outbuf) {
                Ok(0) => return Err(ErrorKind::WriteZero.into()),
                Ok(n) => {
                    self.outbuf.drain(..n);
                }
                Err(e) if e.kind() == ErrorKind::WouldBlock => return Ok(false),
                Err(e) if e.kind() == ErrorKind::Interrupted => {}
                Err(e) => return Err(e),
            }
        }
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn splits_lines_and_queues_replies() {
        let (a, mut b) = UnixStream::pair().unwrap();
        let mut conn = Conn::new(a).unwrap();
        b.write_all(b"{\"op\":\"list\"}\r\n\n{\"op\":").unwrap();
        let ReadOutcome::Lines { lines, open } = conn.read_lines();
        assert!(open);
        assert_eq!(lines, vec![b"{\"op\":\"list\"}".to_vec()]);
        b.write_all(b"\"wake\"}\n").unwrap();
        let ReadOutcome::Lines { lines, .. } = conn.read_lines();
        assert_eq!(lines, vec![b"{\"op\":\"wake\"}".to_vec()]);

        assert!(conn.queue(&json!({"ok": true})));
        assert!(conn.flush().unwrap());
        let mut got = [0u8; 12];
        b.read_exact(&mut got).unwrap();
        assert_eq!(&got, b"{\"ok\":true}\n");

        drop(b);
        let ReadOutcome::Lines { open, .. } = conn.read_lines();
        assert!(!open);
    }

    #[test]
    fn rejects_overlong_lines() {
        let (a, mut b) = UnixStream::pair().unwrap();
        let mut conn = Conn::new(a).unwrap();
        let junk = vec![b'x'; 32 * 1024]; // fits the socket buffer
        let mut open = true;
        // Feed more than the limit without a newline.
        for _ in 0..(MAX_LINE_BYTES / junk.len() + 2) {
            b.write_all(&junk).unwrap();
            let ReadOutcome::Lines { open: o, .. } = conn.read_lines();
            open = o;
            if !open {
                break;
            }
        }
        assert!(!open);
    }
}
