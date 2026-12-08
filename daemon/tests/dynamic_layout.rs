use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    fs,
    io::{BufRead, BufReader, Write},
    os::unix::net::UnixStream,
    path::PathBuf,
    process::{Child, Command},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

struct HeadlessDaemon {
    child: Child,
    dir: PathBuf,
    sock: PathBuf,
}

impl HeadlessDaemon {
    fn start() -> Self {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("tb-slots-test-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let cfg_path = dir.join("config.toml");
        fs::write(
            &cfg_path,
            r#"
[socket]
allow_dynamic_layout = true

[[layer]]
buttons = [
    { text = "esc", key = "Esc" },
    { slot = "agents", width = 6 },
    { text = "vol", key = "VolumeUp" },
]

[[layer]]
buttons = [
    { text = "F1", key = "F1" },
]
"#,
        )
        .unwrap();
        let sock = dir.join("slots.sock");
        let bin = env!("CARGO_BIN_EXE_tb-slotsd");
        let child = Command::new(bin)
            .arg("--headless")
            .arg(&dir)
            .arg("--config")
            .arg(&cfg_path)
            .arg("--socket")
            .arg(&sock)
            .spawn()
            .expect("spawn tb-slotsd");

        let deadline = Instant::now() + Duration::from_secs(5);
        while !sock.exists() {
            assert!(Instant::now() < deadline, "tb-slotsd did not create socket in time");
            thread::sleep(Duration::from_millis(20));
        }
        Self { child, dir, sock }
    }
}

impl Drop for HeadlessDaemon {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = fs::remove_dir_all(&self.dir);
    }
}

struct TestClient {
    writer: UnixStream,
    reader: BufReader<UnixStream>,
    next_id: u64,
    events: VecDeque<Value>,
}

impl TestClient {
    fn connect(sock: &PathBuf, name: &str) -> (Self, Value) {
        let writer = UnixStream::connect(sock).unwrap();
        writer.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
        let reader = BufReader::new(writer.try_clone().unwrap());
        let mut c = Self { writer, reader, next_id: 1, events: VecDeque::new() };
        let hello = c.req(json!({ "op": "hello", "version": 1, "client": name }));
        (c, hello)
    }

    fn req(&mut self, mut msg: Value) -> Value {
        let id = self.next_id;
        self.next_id += 1;
        msg["id"] = json!(id);
        self.writer.write_all(format!("{msg}\n").as_bytes()).unwrap();
        loop {
            let v = self.read();
            if v.get("event").is_some() {
                self.events.push_back(v);
                continue;
            }
            if v.get("id") == Some(&json!(id)) {
                return v;
            }
        }
    }

    fn read(&mut self) -> Value {
        let mut line = String::new();
        let n = self.reader.read_line(&mut line).unwrap();
        assert!(n > 0, "unexpected EOF from daemon");
        serde_json::from_str(&line).unwrap()
    }

    fn read_until_event(&mut self, event: &str) -> Value {
        while let Some(v) = self.events.pop_front() {
            if v.get("event") == Some(&json!(event)) {
                return v;
            }
        }
        for _ in 0..16 {
            let v = self.read();
            if v.get("event") == Some(&json!(event)) {
                return v;
            }
        }
        panic!("did not receive event {event}");
    }
}

#[test]
fn dynamic_layout_end_to_end() {
    let daemon = HeadlessDaemon::start();
    let (mut c1, hello) = TestClient::connect(&daemon.sock, "custom-app");
    assert_eq!(hello["ok"], json!(true));
    assert_eq!(hello["width"], json!(2008));
    assert_eq!(hello["height"], json!(60));
    assert!(hello["capabilities"].as_array().unwrap().contains(&json!("dynamic_layout")));

    // 1. Set a full-bar custom layout with a single slot.
    let res = c1.req(json!({
        "op": "set_layout",
        "buttons": [{ "slot": "canvas", "width": 1 }]
    }));
    assert_eq!(res["ok"], json!(true));
    let slots = res["slots"].as_array().unwrap();
    assert_eq!(slots.len(), 1);
    assert_eq!(slots[0]["name"], json!("canvas"));
    assert_eq!(slots[0]["width"], json!(2008));
    assert_eq!(slots[0]["height"], json!(60));

    // 2. Render SVG with a hit region directly (no separate claim needed).
    let render = c1.req(json!({
        "op": "render",
        "slot": "canvas",
        "svg": "<svg xmlns='http://www.w3.org/2000/svg' width='2008' height='60'><rect x='0' y='0' width='400' height='60' fill='#00aa55'/></svg>",
        "regions": [{ "id": "btn1", "x": 0, "y": 0, "w": 400, "h": 60 }]
    }));
    assert_eq!(render["ok"], json!(true));
    assert_eq!(render["rendered"], json!(true));

    // 3. Simulate a tap on btn1.
    assert_eq!(c1.req(json!({ "op": "debug_touch", "phase": "down", "x": 100.0, "y": 30.0 }))["ok"], json!(true));
    assert_eq!(c1.req(json!({ "op": "debug_touch", "phase": "up", "x": 100.0, "y": 30.0 }))["ok"], json!(true));
    let tap = c1.read_until_event("tap");
    assert_eq!(tap["slot"], json!("canvas"));
    assert_eq!(tap["region"], json!("btn1"));

    // 4. A second client cannot steal the dynamic layout.
    let (mut c2, _) = TestClient::connect(&daemon.sock, "other-app");
    let conflict = c2.req(json!({
        "op": "set_layout",
        "buttons": [{ "slot": "other", "width": 1 }]
    }));
    assert_eq!(conflict["ok"], json!(false));
    assert_eq!(conflict["error"], json!("layout_taken"));

    // 5. Clearing the layout restores the base config's "agents" slot.
    assert_eq!(c1.req(json!({ "op": "clear_layout" }))["ok"], json!(true));
    let list = c2.req(json!({ "op": "list" }));
    let names: Vec<&str> = list["slots"].as_array().unwrap().iter().map(|s| s["name"].as_str().unwrap()).collect();
    assert_eq!(names, vec!["agents"]);

    // 6. Setting a dynamic layout and disconnecting automatically restores base config.
    assert_eq!(
        c1.req(json!({
            "op": "set_layout",
            "buttons": [
                { "text": "esc", "key": "Esc" },
                { "slot": "temp", "width": 8 }
            ]
        }))["ok"],
        json!(true)
    );
    drop(c1);
    thread::sleep(Duration::from_millis(50));
    let list_after = c2.req(json!({ "op": "list" }));
    let names_after: Vec<&str> = list_after["slots"].as_array().unwrap().iter().map(|s| s["name"].as_str().unwrap()).collect();
    assert_eq!(names_after, vec!["agents"]);
    assert!(list_after["dynamic_layers"].as_array().unwrap().is_empty());
}
