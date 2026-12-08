//! tb-slots: command-line client for tb-slotsd.

use serde_json::{json, Value};
use std::{
    env, fs,
    io::{self, BufRead, BufReader, Read, Write},
    net::Shutdown,
    os::unix::net::UnixStream,
    process::exit,
    thread,
};

const DEFAULT_SOCKET: &str = "/run/tb-slots/slots.sock";
const USAGE: &str = "\
usage: tb-slots [--socket PATH] COMMAND

commands:
  list                       show the bar size, dynamic layouts, slots and owners
  push SLOT [options]        draw into SLOT
      --text TEXT            centred text
      --fg COLOR             text colour (any SVG colour, default white)
      --bg COLOR             rounded background colour (default none)
      --svg FILE             draw an SVG file instead ('-' reads stdin)
      --ttl SECONDS          go back to the slot's fallback after this long
      --follow               keep the slot only while running, printing its
                             touches; without it the content stays after exit
  layout [--layer N] FILE    apply a JSON buttons array ('-' reads stdin) and
                             hold it while printing events until exit
  clear SLOT                 go back to the slot's fallback
  listen SLOT                claim SLOT and print its touches as JSON lines
  wake SLOT                  claim SLOT and wake the Touch Bar
  raw                        send JSON lines from stdin, print all replies

The socket is --socket, else $TB_SLOTS_SOCKET, else /run/tb-slots/slots.sock.";

fn main() {
    let mut args: Vec<String> = env::args().skip(1).collect();
    let mut socket = env::var("TB_SLOTS_SOCKET").unwrap_or_else(|_| DEFAULT_SOCKET.into());
    if args.first().map(String::as_str) == Some("--socket") {
        if args.len() < 2 {
            usage();
        }
        socket = args[1].clone();
        args.drain(..2);
    }
    let Some(command) = args.first().cloned() else { usage() };
    let rest = &args[1..];
    let result = match command.as_str() {
        "list" => list(&socket),
        "push" => push(&socket, rest),
        "layout" => layout(&socket, rest),
        "clear" => clear(&socket, rest),
        "listen" => listen(&socket, rest),
        "wake" => wake(&socket, rest),
        "raw" => raw(&socket),
        "-h" | "--help" | "help" => {
            println!("{USAGE}");
            return;
        }
        _ => usage(),
    };
    if let Err(e) = result {
        eprintln!("tb-slots: {e}");
        exit(1);
    }
}

fn usage() -> ! {
    eprintln!("{USAGE}");
    exit(2)
}

type Res<T> = Result<T, String>;

struct Client {
    writer: UnixStream,
    reader: BufReader<UnixStream>,
    next_id: u64,
    print_events: bool,
}

impl Client {
    fn connect(path: &str) -> Res<Client> {
        let writer = UnixStream::connect(path).map_err(|e| format!("connecting to {path}: {e}"))?;
        let reader = BufReader::new(writer.try_clone().map_err(|e| e.to_string())?);
        let mut c = Client { writer, reader, next_id: 1, print_events: false };
        c.request(json!({ "op": "hello", "version": 1, "client": "tb-slots" }))?;
        Ok(c)
    }

    fn read(&mut self) -> Res<Option<Value>> {
        let mut line = String::new();
        match self.reader.read_line(&mut line) {
            Ok(0) => Ok(None),
            Ok(_) => serde_json::from_str(&line).map(Some).map_err(|e| e.to_string()),
            Err(e) => Err(e.to_string()),
        }
    }

    fn request(&mut self, mut msg: Value) -> Res<Value> {
        let id = self.next_id;
        self.next_id += 1;
        msg["id"] = json!(id);
        let mut line = msg.to_string();
        line.push('\n');
        self.writer.write_all(line.as_bytes()).map_err(|e| e.to_string())?;
        loop {
            let reply = self.read()?.ok_or("the daemon closed the connection")?;
            if reply.get("event").is_some() {
                if self.print_events {
                    println!("{reply}");
                }
                continue;
            }
            if reply["ok"] == json!(false) {
                return Err(format!(
                    "{}: {}",
                    reply["error"].as_str().unwrap_or("error"),
                    reply["message"].as_str().unwrap_or("")
                ));
            }
            if reply.get("id") == Some(&json!(id)) {
                return Ok(reply);
            }
        }
    }

    /// Prints events until the daemon goes away.
    fn follow(&mut self) -> Res<()> {
        while let Some(msg) = self.read()? {
            println!("{msg}");
            let _ = io::stdout().flush();
        }
        Ok(())
    }

    fn claim(&mut self, slot: &str, persist: bool) -> Res<(i64, i64)> {
        let r = self.request(json!({ "op": "claim", "slot": slot, "persist": persist }))?;
        Ok((r["width"].as_i64().unwrap_or(0), r["height"].as_i64().unwrap_or(0)))
    }
}

fn list(socket: &str) -> Res<()> {
    let mut c = Client::connect(socket)?;
    let r = c.request(json!({ "op": "list" }))?;
    if let (Some(w), Some(h)) = (r["width"].as_i64(), r["height"].as_i64()) {
        let active = r["active_layer"].as_u64().unwrap_or(0) + 1;
        let layers = r["layers"].as_u64().unwrap_or(1);
        println!("bar: {w}x{h} (layer {active}/{layers})");
    }
    if let Some(dyn_layers) = r["dynamic_layers"].as_array() {
        for dl in dyn_layers {
            let layer = dl["layer"].as_u64().unwrap_or(0) + 1;
            let owner = dl["owner"].as_str().filter(|s| !s.is_empty()).unwrap_or("client");
            println!("dynamic layer {layer}: owned by {owner}");
        }
    }
    let slots = r["slots"].as_array().cloned().unwrap_or_default();
    if slots.is_empty() {
        println!("no slots configured");
    }
    for s in slots {
        let owner = match s["owner"].as_str() {
            Some("") | None if s["claimed"] == json!(true) => "claimed".to_string(),
            Some(o) => format!("claimed by {o}"),
            None => "free".to_string(),
        };
        println!(
            "{}\t{}x{}\tlayer {}\t{}\t{}",
            s["name"].as_str().unwrap_or("?"),
            s["width"],
            s["height"],
            s["layer"].as_u64().unwrap_or(0) + 1,
            if s["visible"] == json!(true) { "visible" } else { "hidden" },
            owner
        );
    }
    Ok(())
}

fn layout(socket: &str, rest: &[String]) -> Res<()> {
    let mut layer: u64 = 0;
    let mut file: Option<String> = None;
    let mut it = rest.iter();
    while let Some(a) = it.next() {
        match a.as_str() {
            "--layer" => {
                let v = it.next().ok_or("--layer needs a value")?;
                layer = v.parse().map_err(|_| "--layer needs a non-negative integer")?;
            }
            s if !s.starts_with("--") || s == "-" => {
                if file.is_some() {
                    return Err(format!("unexpected argument {s}"));
                }
                file = Some(s.to_string());
            }
            other => return Err(format!("unknown option {other}")),
        }
    }
    let file = file.ok_or("missing JSON FILE (or '-' for stdin)")?;
    let raw = if file == "-" {
        let mut s = String::new();
        io::stdin().read_to_string(&mut s).map_err(|e| e.to_string())?;
        s
    } else {
        fs::read_to_string(&file).map_err(|e| format!("{file}: {e}"))?
    };
    let buttons: Value = serde_json::from_str(&raw).map_err(|e| format!("invalid JSON: {e}"))?;
    let mut c = Client::connect(socket)?;
    c.print_events = true;
    let reply = c.request(json!({ "op": "set_layout", "layer": layer, "buttons": buttons }))?;
    println!("{reply}");
    c.follow()
}

fn slot_arg(rest: &[String]) -> Res<&str> {
    match rest.first() {
        Some(s) if !s.starts_with("--") => Ok(s),
        _ => Err("missing SLOT".into()),
    }
}

fn push(socket: &str, rest: &[String]) -> Res<()> {
    let slot = slot_arg(rest)?;
    let (mut text, mut svg_file, mut fg, mut bg, mut ttl, mut follow) =
        (None, None, "white".to_string(), None, None, false);
    let mut it = rest[1..].iter();
    while let Some(a) = it.next() {
        let mut val = || it.next().cloned().ok_or(format!("{a} needs a value"));
        match a.as_str() {
            "--text" => text = Some(val()?),
            "--svg" => svg_file = Some(val()?),
            "--fg" => fg = val()?,
            "--bg" => bg = Some(val()?),
            "--ttl" => {
                let secs: f64 = val()?.parse().map_err(|_| "--ttl needs a number of seconds")?;
                ttl = Some((secs * 1000.0).round().max(1.0) as u64);
            }
            "--follow" => follow = true,
            other => return Err(format!("unknown option {other}")),
        }
    }
    let mut c = Client::connect(socket)?;
    c.print_events = follow;
    let (w, h) = c.claim(slot, !follow)?;
    let svg = match (text, svg_file) {
        (Some(t), None) => text_svg(w, h, &t, &fg, bg.as_deref()),
        (None, Some(f)) if f == "-" => {
            let mut s = String::new();
            io::stdin().read_to_string(&mut s).map_err(|e| e.to_string())?;
            s
        }
        (None, Some(f)) => fs::read_to_string(&f).map_err(|e| format!("{f}: {e}"))?,
        _ => return Err("give exactly one of --text and --svg".into()),
    };
    let mut req = json!({ "op": "render", "slot": slot, "svg": svg });
    if let Some(ms) = ttl {
        req["ttl_ms"] = json!(ms);
    }
    c.request(req)?;
    if follow {
        c.follow()?;
    }
    Ok(())
}

fn clear(socket: &str, rest: &[String]) -> Res<()> {
    let slot = slot_arg(rest)?;
    let mut c = Client::connect(socket)?;
    c.claim(slot, false)?;
    c.request(json!({ "op": "clear", "slot": slot }))?;
    Ok(())
}

fn listen(socket: &str, rest: &[String]) -> Res<()> {
    let slot = slot_arg(rest)?;
    let mut c = Client::connect(socket)?;
    c.print_events = true;
    c.claim(slot, true)?;
    c.follow()
}

fn wake(socket: &str, rest: &[String]) -> Res<()> {
    let slot = slot_arg(rest)?;
    let mut c = Client::connect(socket)?;
    c.claim(slot, true)?;
    let r = c.request(json!({ "op": "wake" }))?;
    if r["woke"] != json!(true) {
        println!("not woken: woken too recently");
    }
    Ok(())
}

fn raw(socket: &str) -> Res<()> {
    let mut writer = UnixStream::connect(socket).map_err(|e| format!("connecting to {socket}: {e}"))?;
    let reader = BufReader::new(writer.try_clone().map_err(|e| e.to_string())?);
    let printer = thread::spawn(move || {
        for line in reader.lines().map_while(Result::ok) {
            println!("{line}");
        }
    });
    for line in io::stdin().lock().lines().map_while(Result::ok) {
        writer
            .write_all(format!("{line}\n").as_bytes())
            .map_err(|e| e.to_string())?;
    }
    let _ = writer.shutdown(Shutdown::Write);
    let _ = printer.join();
    Ok(())
}

fn escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

/// Centred bold text, optionally on a rounded background, filling the slot.
fn text_svg(w: i64, h: i64, text: &str, fg: &str, bg: Option<&str>) -> String {
    let size = (h as f64 * 0.42).round();
    let baseline = (h as f64 / 2.0 + size * 0.36).round();
    let background = bg
        .map(|c| {
            format!(
                r#"<rect x="0" y="6" width="{w}" height="{}" rx="8" fill="{}"/>"#,
                (h - 12).max(0),
                escape(c)
            )
        })
        .unwrap_or_default();
    format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">{background}<text x="{}" y="{baseline}" text-anchor="middle" font-family="sans-serif" font-weight="bold" font-size="{size}" fill="{}">{}</text></svg>"#,
        w / 2,
        escape(fg),
        escape(text)
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_svg_escapes() {
        let svg = text_svg(300, 60, "a<b & \"c\"", "#fff\" onload=\"x", Some("red"));
        assert!(svg.contains("a&lt;b &amp; &quot;c&quot;"));
        assert!(svg.contains("fill=\"#fff&quot; onload=&quot;x\""));
        assert!(svg.contains("<rect"));
    }
}
