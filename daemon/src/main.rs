//! tb-slotsd: a Touch Bar daemon for Apple Silicon Macs on Linux. Besides
//! ordinary key buttons it has slots: areas that other programs draw into
//! (SVG over a Unix socket) and receive touches from.

mod backlight;
mod bar;
mod config;
mod display;
mod hid;
mod layout;
mod protocol;
mod server;
mod slots;
mod worker;

use anyhow::{anyhow, bail, Context, Result};
use cairo::{Format, ImageSurface};
use ::input::Libinput;
use input_linux::Key;
use nix::{
    errno::Errno,
    sys::{
        epoll::{Epoll, EpollCreateFlags, EpollEvent, EpollFlags, EpollTimeout},
        inotify::{AddWatchFlags, InitFlags, Inotify},
    },
    unistd::{geteuid, setgid, setgroups, setuid, Group, User},
};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap},
    ffi::OsString,
    os::{fd::AsFd, unix::net::UnixListener},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

use ::input::{
    event::{
        device::DeviceEvent,
        keyboard::{KeyState, KeyboardEvent, KeyboardEventTrait},
        touch::{TouchEvent, TouchEventPosition, TouchEventSlot},
        Event, EventTrait,
    },
    DeviceCapability, SendEventsMode,
};

use crate::{
    backlight::Backlight,
    bar::{Bar, Face},
    config::{ButtonConfig, Config, LayerConfig, SlotConfig, DEFAULT_CONFIG, DEFAULT_CONFIG_PATH, MAX_LAYERS},
    display::{Display, DrmDisplay, HeadlessDisplay},
    hid::{Keys, KEY_FN},
    layout::{Rect, MARGIN_Y},
    protocol::{Request, TouchPhase, MAX_CLIENTS, MAX_ID_LEN, MAX_SVG_BYTES, MAX_TTL_MS, VERSION},
    server::{Conn, ReadOutcome},
    slots::{ClientId, Content, Slots},
    worker::{Job, Renderer},
};

const TOKEN_TOUCH: u64 = 1;
const TOKEN_KEYBOARD: u64 = 2;
const TOKEN_CONFIG: u64 = 3;
const TOKEN_LISTENER: u64 = 4;
const TOKEN_RENDER: u64 = 5;
const TOKEN_CLIENT: u64 = 1000;

const HEADLESS_SIZE: (i32, i32) = (2008, 60);
const WAKE_INTERVAL: Duration = Duration::from_secs(5);
const MOVE_INTERVAL: Duration = Duration::from_millis(33);
const SLOW_RENDER: Duration = Duration::from_millis(100);
const SHIFT_INTERVAL: Duration = Duration::from_secs(120);
const SHIFT_PATTERN: [(i32, i32); 8] =
    [(0, 0), (1, 0), (2, 1), (3, 0), (4, -1), (3, 1), (2, 0), (1, -1)];
/// Touch slot used by `debug_touch` in headless mode.
const DEBUG_TOUCH: u32 = u32::MAX;

const USAGE: &str = "\
usage: tb-slotsd [--config FILE] [--socket PATH] [--socket-group GROUP] [--headless DIR]

  --config FILE        configuration (default /etc/tb-slots/config.toml; built-in
                       defaults when it does not exist)
  --socket PATH        override socket.path
  --socket-group NAME  override socket.group
  --headless DIR       no hardware: write frames to DIR/frame.png, print keys,
                       accept debug_touch requests (for testing)";

struct Args {
    config: PathBuf,
    socket: Option<PathBuf>,
    socket_group: Option<String>,
    headless: Option<PathBuf>,
}

fn parse_args() -> Result<Args> {
    let mut args = Args {
        config: DEFAULT_CONFIG_PATH.into(),
        socket: None,
        socket_group: None,
        headless: None,
    };
    let mut it = std::env::args().skip(1);
    while let Some(a) = it.next() {
        let mut value = || it.next().ok_or_else(|| anyhow!("{a} needs a value\n\n{USAGE}"));
        match a.as_str() {
            "--config" => args.config = value()?.into(),
            "--socket" => args.socket = Some(value()?.into()),
            "--socket-group" => args.socket_group = Some(value()?),
            "--headless" => args.headless = Some(value()?.into()),
            "--version" => {
                println!("tb-slotsd {}", env!("CARGO_PKG_VERSION"));
                std::process::exit(0);
            }
            "-h" | "--help" => {
                println!("{USAGE}");
                std::process::exit(0);
            }
            other => bail!("unknown argument {other}\n\n{USAGE}"),
        }
    }
    Ok(args)
}

fn main() {
    if let Err(e) = real_main() {
        eprintln!("tb-slotsd: {e:#}");
        std::process::exit(1);
    }
}

fn real_main() -> Result<()> {
    let args = parse_args()?;
    let mut cfg = load_config(&args).unwrap_or_else(|e| {
        eprintln!("tb-slotsd: {e:#}; using the built-in configuration");
        let mut cfg = Config::parse(DEFAULT_CONFIG).expect("built-in configuration");
        apply_overrides(&mut cfg, &args);
        cfg
    });
    apply_overrides(&mut cfg, &args);
    let headless = args.headless.is_some();

    // Everything that needs root happens before privileges are dropped.
    let display: Box<dyn Display> = match &args.headless {
        Some(dir) => Box::new(HeadlessDisplay::new(dir, HEADLESS_SIZE.0, HEADLESS_SIZE.1)?),
        None => Box::new(DrmDisplay::open()?),
    };
    let keys = if headless { Keys::Log } else { Keys::uinput()? };
    let backlight = if headless {
        Backlight::disabled(&cfg.display)
    } else {
        Backlight::open(&cfg.display)
    };
    let (touch, keyboard) = if headless {
        (None, None)
    } else {
        (Some(hid::seat("seat-touchbar")?), Some(hid::seat("seat0")?))
    };
    let listener = server::bind(&cfg.socket)?;
    if !headless && geteuid().is_root() {
        drop_privileges()?;
    }

    let renderer = Renderer::start()?;
    let epoll = Epoll::new(EpollCreateFlags::EPOLL_CLOEXEC)?;
    let watch = ConfigWatch::new(&args.config);
    let readable = EpollFlags::EPOLLIN;
    if let Some(li) = &touch {
        epoll.add(li.as_fd(), EpollEvent::new(readable, TOKEN_TOUCH))?;
    }
    if let Some(li) = &keyboard {
        epoll.add(li.as_fd(), EpollEvent::new(readable, TOKEN_KEYBOARD))?;
    }
    if let Some(w) = &watch {
        epoll.add(w.inotify.as_fd(), EpollEvent::new(readable, TOKEN_CONFIG))?;
    }
    epoll.add(listener.as_fd(), EpollEvent::new(readable, TOKEN_LISTENER))?;
    epoll.add(renderer.fd(), EpollEvent::new(readable, TOKEN_RENDER))?;

    let (w, h) = display.size();
    let mut bar = Bar::new(w, h)?;
    let mut slots = Slots::default();
    slots.relayout(bar.configure(&cfg));

    let mut app = App {
        args,
        cfg,
        dynamic_layers: std::array::from_fn(|_| None),
        bar,
        slots,
        display,
        keys,
        backlight,
        renderer,
        epoll,
        listener,
        watch,
        touch,
        keyboard,
        conns: BTreeMap::new(),
        next_client: 1,
        doomed: Vec::new(),
        touches: HashMap::new(),
        headless,
        shift_step: 0,
        next_shift: Instant::now() + SHIFT_INTERVAL,
    };
    app.run()
}

fn load_config(args: &Args) -> Result<Config> {
    let mut cfg = Config::load(&args.config)?;
    apply_overrides(&mut cfg, args);
    Ok(cfg)
}

fn apply_overrides(cfg: &mut Config, args: &Args) {
    if let Some(p) = &args.socket {
        cfg.socket.path = p.clone();
    }
    if let Some(g) = &args.socket_group {
        cfg.socket.group = Some(g.clone());
    }
}

/// Runs as "nobody" with only the input and video groups from here on.
fn drop_privileges() -> Result<()> {
    let user = User::from_name("nobody")?.ok_or_else(|| anyhow!("no user \"nobody\""))?;
    let groups: Vec<_> = ["input", "video"]
        .iter()
        .filter_map(|g| Group::from_name(g).ok().flatten())
        .map(|g| g.gid)
        .collect();
    setgroups(&groups).context("setgroups")?;
    setgid(user.gid).context("setgid")?;
    setuid(user.uid).context("setuid")?;
    Ok(())
}

/// Watches the configuration's directory, so replacing the file also counts.
struct ConfigWatch {
    inotify: Inotify,
    name: OsString,
}

impl ConfigWatch {
    fn new(path: &Path) -> Option<ConfigWatch> {
        let dir = path.parent().filter(|d| !d.as_os_str().is_empty()).unwrap_or(Path::new("."));
        let name = path.file_name()?.to_os_string();
        let inotify = Inotify::init(InitFlags::IN_NONBLOCK | InitFlags::IN_CLOEXEC).ok()?;
        match inotify.add_watch(dir, AddWatchFlags::IN_CLOSE_WRITE | AddWatchFlags::IN_MOVED_TO) {
            Ok(_) => Some(ConfigWatch { inotify, name }),
            Err(e) => {
                eprintln!("tb-slotsd: not watching {} for changes: {e}", dir.display());
                None
            }
        }
    }

    fn changed(&self) -> bool {
        let mut changed = false;
        while let Ok(events) = self.inotify.read_events() {
            if events.is_empty() {
                break;
            }
            changed |= events.iter().any(|e| e.name.as_deref() == Some(self.name.as_os_str()));
        }
        changed
    }
}

struct Touch {
    layer: usize,
    button: usize,
    rect: Rect,
    kind: TouchKind,
    last_move: Instant,
}

enum TouchKind {
    Keys { keys: Vec<Key>, cancelled: bool },
    Slot { name: String, region: Option<String>, inside: bool, x: f64, y: f64 },
}

/// How a request is answered: now, or once its render finishes.
enum Reply {
    Now(Value),
    Later,
}

type Handled = Result<Reply, (&'static str, String)>;

struct DynamicLayer {
    owner: ClientId,
    buttons: Vec<ButtonConfig>,
    slot_configs: BTreeMap<String, SlotConfig>,
}

struct App {
    args: Args,
    cfg: Config,
    dynamic_layers: [Option<DynamicLayer>; MAX_LAYERS],
    bar: Bar,
    slots: Slots,
    display: Box<dyn Display>,
    keys: Keys,
    backlight: Backlight,
    renderer: Renderer,
    epoll: Epoll,
    listener: UnixListener,
    watch: Option<ConfigWatch>,
    touch: Option<Libinput>,
    keyboard: Option<Libinput>,
    conns: BTreeMap<ClientId, Conn>,
    next_client: ClientId,
    doomed: Vec<ClientId>,
    touches: HashMap<u32, Touch>,
    headless: bool,
    shift_step: usize,
    next_shift: Instant,
}

impl App {
    fn run(&mut self) -> Result<()> {
        let mut events = vec![EpollEvent::empty(); 64];
        loop {
            let now = Instant::now();
            for (name, owner) in self.slots.expire(now) {
                self.bar.invalidate_slot(&name);
                if let Some(owner) = owner {
                    self.send(owner, json!({ "event": "expired", "slot": name }));
                }
            }
            self.update_pixel_shift(now);
            let mut timeout = self.backlight.update(now);
            self.notify_slot_owners();
            if let Some(dirty) = self.bar.render(&self.slots) {
                if let Err(e) = self.display.present(self.bar.frame(), dirty) {
                    eprintln!("tb-slotsd: drawing: {e:#}");
                }
            }
            self.drop_doomed();

            if let Some(t) = self.slots.next_expiry() {
                timeout = timeout.min(t.saturating_duration_since(now));
            }
            if self.cfg.display.pixel_shift {
                timeout = timeout.min(self.next_shift.saturating_duration_since(now));
            }
            let ms = timeout.as_micros().div_ceil(1000).min(60_000) as u16;
            let n = match self.epoll.wait(&mut events, EpollTimeout::from(ms)) {
                Ok(n) => n,
                Err(Errno::EINTR) => 0,
                Err(e) => return Err(e).context("epoll_wait"),
            };
            for ev in &events[..n] {
                self.dispatch(ev.data(), ev.events());
            }
        }
    }

    fn dispatch(&mut self, token: u64, flags: EpollFlags) {
        match token {
            TOKEN_TOUCH => {
                for event in drain(&mut self.touch) {
                    self.on_touch_event(event);
                }
            }
            TOKEN_KEYBOARD => {
                for event in drain(&mut self.keyboard) {
                    self.on_keyboard_event(event);
                }
            }
            TOKEN_CONFIG => {
                if self.watch.as_ref().is_some_and(|w| w.changed()) {
                    self.reload_config();
                }
            }
            TOKEN_LISTENER => self.accept(),
            TOKEN_RENDER => self.collect_renders(),
            t if t >= TOKEN_CLIENT => self.on_client(t - TOKEN_CLIENT, flags),
            _ => {}
        }
    }

    // ---- configuration ----

    fn reload_config(&mut self) {
        match load_config(&self.args) {
            Ok(cfg) => {
                if cfg.socket.path != self.cfg.socket.path
                    || cfg.socket.group != self.cfg.socket.group
                    || cfg.socket.mode != self.cfg.socket.mode
                {
                    eprintln!("tb-slotsd: socket settings change on the next restart");
                }
                self.backlight.set_config(&cfg.display);
                self.cfg = cfg;
                if !self.cfg.socket.allow_dynamic_layout {
                    for dl in &mut self.dynamic_layers {
                        *dl = None;
                    }
                } else {
                    // Drop any dynamic layer whose slot names now collide with another base layer.
                    for (li, dl_opt) in self.dynamic_layers.iter_mut().enumerate() {
                        let Some(dl) = dl_opt else { continue };
                        let collides = self.cfg.layers.iter().enumerate().any(|(other_li, layer)| {
                            other_li != li
                                && layer.buttons.iter().any(|b| {
                                    b.slot.as_ref().is_some_and(|s| dl.slot_configs.contains_key(s))
                                })
                        });
                        if collides {
                            *dl_opt = None;
                        }
                    }
                }
                self.apply_layout();
                eprintln!("tb-slotsd: configuration reloaded");
            }
            Err(e) => eprintln!("tb-slotsd: keeping the old configuration: {e:#}"),
        }
    }

    /// Combines the base configuration with any active client dynamic layers.
    fn effective_config(&self) -> Config {
        let mut cfg = self.cfg.clone();
        for (li, dyn_layer) in self.dynamic_layers.iter().enumerate() {
            let Some(dl) = dyn_layer else { continue };
            while cfg.layers.len() <= li {
                cfg.layers.push(LayerConfig { buttons: Vec::new() });
            }
            cfg.layers[li].buttons = dl.buttons.clone();
            for (name, sc) in &dl.slot_configs {
                cfg.slots.insert(name.clone(), sc.clone());
            }
        }
        cfg
    }

    /// Rebuilds bar geometry and slots from the effective configuration.
    fn apply_layout(&mut self) {
        self.cancel_touches();
        let eff = self.effective_config();
        let placements = self.bar.configure(&eff);
        for (slot, owner) in self.slots.relayout(placements) {
            self.renderer.cancel(&slot);
            self.send(owner, json!({ "event": "revoked", "slot": slot }));
        }
        // Slots introduced by a dynamic layer belong to that layer's owner.
        let mut revoked = Vec::new();
        for dyn_layer in self.dynamic_layers.iter().flatten() {
            for name in dyn_layer.slot_configs.keys() {
                if let Some(slot) = self.slots.get_mut(name) {
                    if slot.owner != Some(dyn_layer.owner) {
                        if let Some(old_owner) = slot.owner {
                            revoked.push((name.clone(), old_owner));
                            slot.content = None;
                            slot.shown = slot.requested;
                            self.renderer.cancel(name);
                        }
                        slot.owner = Some(dyn_layer.owner);
                        slot.persist = false;
                        slot.told = None;
                    }
                }
            }
        }
        for (slot, old_owner) in revoked {
            self.send(old_owner, json!({ "event": "revoked", "slot": slot }));
        }
    }

    fn update_pixel_shift(&mut self, now: Instant) {
        if !self.cfg.display.pixel_shift {
            self.bar.set_shift((0, 0));
            return;
        }
        if now >= self.next_shift {
            self.shift_step = (self.shift_step + 1) % SHIFT_PATTERN.len();
            self.next_shift = now + SHIFT_INTERVAL;
        }
        self.bar.set_shift(SHIFT_PATTERN[self.shift_step]);
    }

    /// Tells each owner its slot's size and whether it can be seen, when that changed.
    fn notify_slot_owners(&mut self) {
        let active = self.bar.active_layer();
        let lit = !self.backlight.is_off();
        let mut out = Vec::new();
        for (name, slot) in self.slots.map.iter_mut() {
            let Some(owner) = slot.owner else { continue };
            let (w, h) = slot.size();
            let visible = lit && slot.placement.layer == active;
            if slot.told != Some((w, h, visible)) {
                slot.told = Some((w, h, visible));
                out.push((owner, json!({
                    "event": "slot", "slot": name, "width": w, "height": h,
                    "layer": slot.placement.layer, "visible": visible,
                })));
            }
        }
        for (owner, msg) in out {
            self.send(owner, msg);
        }
    }

    // ---- touches and keys ----

    fn on_keyboard_event(&mut self, event: Event) {
        match event {
            Event::Device(DeviceEvent::Added(added)) => {
                // Only keyboards matter here; stop the rest (trackpad) waking us.
                let dev = added.device();
                if !dev.has_capability(DeviceCapability::Keyboard) {
                    let _ = dev.config_send_events_set_mode(SendEventsMode::DISABLED);
                }
            }
            Event::Keyboard(KeyboardEvent::Key(key)) => {
                self.backlight.activity();
                if key.key() == KEY_FN {
                    let layer = usize::from(key.key_state() == KeyState::Pressed);
                    if layer < self.bar.layer_count() && layer != self.bar.active_layer() {
                        self.cancel_touches();
                        self.bar.set_active_layer(layer);
                    }
                }
            }
            _ => {}
        }
    }

    fn on_touch_event(&mut self, event: Event) {
        let Event::Touch(te) = event else { return };
        let (w, h) = self.bar.size();
        match te {
            TouchEvent::Down(e) => {
                self.touch_down(e.seat_slot(), e.x_transformed(w as u32), e.y_transformed(h as u32))
            }
            TouchEvent::Motion(e) => {
                self.touch_move(e.seat_slot(), e.x_transformed(w as u32), e.y_transformed(h as u32))
            }
            TouchEvent::Up(e) => self.touch_end(e.seat_slot(), true),
            TouchEvent::Cancel(e) => self.touch_end(e.seat_slot(), false),
            _ => {}
        }
    }

    fn touch_down(&mut self, id: u32, x: f64, y: f64) {
        let was_off = self.backlight.is_off();
        self.backlight.activity();
        if was_off {
            // The first touch on a dark bar only wakes it.
            return;
        }
        let (x, y) = self.bar.unshift(x, y);
        let layer = self.bar.active_layer();
        let Some(index) = self.bar.hit(x, y) else { return };
        let Some(button) = self.bar.button(layer, index) else { return };
        let rect = button.rect;
        let kind = match &button.face {
            Face::Slot(name) => {
                let name = name.clone();
                let (lx, ly) = (x - rect.x as f64, y - rect.y as f64);
                let region = self.region_at(&name, lx, ly);
                self.set_slot_feedback(&name, region.as_deref(), true);
                self.send_to_owner(&name, touch_msg(&name, "down", lx, ly, region.as_deref(), true));
                TouchKind::Slot { name, region, inside: true, x: lx, y: ly }
            }
            _ => {
                let keys = button.keys.clone();
                self.keys.send(&keys, true);
                self.bar.set_pressed(layer, index, true);
                TouchKind::Keys { keys, cancelled: false }
            }
        };
        let touch = Touch { layer, button: index, rect, kind, last_move: Instant::now() };
        if let Some(old) = self.touches.insert(id, touch) {
            self.finish_touch(old, false);
        }
    }

    fn touch_move(&mut self, id: u32, x: f64, y: f64) {
        let (x, y) = self.bar.unshift(x, y);
        let Some(t) = self.touches.get_mut(&id) else { return };
        let inside = t.rect.contains(x, y);
        let (layer, button) = (t.layer, t.button);
        match &mut t.kind {
            TouchKind::Keys { keys, cancelled } => {
                // Sliding off a key cancels it, like on a real Touch Bar.
                if !inside && !*cancelled {
                    *cancelled = true;
                    let keys = keys.clone();
                    self.keys.send(&keys, false);
                    self.bar.set_pressed(layer, button, false);
                }
            }
            TouchKind::Slot { name, inside: was_inside, x: lx, y: ly, .. } => {
                *lx = x - t.rect.x as f64;
                *ly = y - t.rect.y as f64;
                let crossed = inside != *was_inside;
                *was_inside = inside;
                if !crossed && t.last_move.elapsed() < MOVE_INTERVAL {
                    return;
                }
                t.last_move = Instant::now();
                let (name, lx, ly) = (name.clone(), *lx, *ly);
                let region = if inside { self.region_at(&name, lx, ly) } else { None };
                if crossed {
                    let down_region = match &self.touches[&id].kind {
                        TouchKind::Slot { region, .. } => region.clone(),
                        _ => None,
                    };
                    self.set_slot_feedback(&name, down_region.as_deref(), inside);
                }
                self.send_to_owner(&name, touch_msg(&name, "move", lx, ly, region.as_deref(), inside));
            }
        }
    }

    fn touch_end(&mut self, id: u32, lifted: bool) {
        if let Some(t) = self.touches.remove(&id) {
            self.finish_touch(t, lifted);
        }
    }

    fn finish_touch(&mut self, t: Touch, lifted: bool) {
        match t.kind {
            TouchKind::Keys { keys, cancelled } => {
                if !cancelled {
                    self.keys.send(&keys, false);
                }
                self.bar.set_pressed(t.layer, t.button, false);
            }
            TouchKind::Slot { name, region, inside, x, y } => {
                self.set_slot_feedback(&name, None, false);
                let up_region = if inside { self.region_at(&name, x, y) } else { None };
                let phase = if lifted { "up" } else { "cancel" };
                self.send_to_owner(&name, touch_msg(&name, phase, x, y, up_region.as_deref(), inside));
                if lifted && inside && up_region == region {
                    let mut tap = json!({ "event": "tap", "slot": name, "x": x, "y": y });
                    tap["region"] = region.map_or(Value::Null, Value::String);
                    self.send_to_owner(&name, tap);
                }
            }
        }
    }

    fn cancel_touches(&mut self) {
        let touches: Vec<_> = self.touches.drain().map(|(_, t)| t).collect();
        for t in touches {
            self.finish_touch(t, false);
        }
    }

    fn region_at(&self, slot: &str, x: f64, y: f64) -> Option<String> {
        self.slots.get(slot)?.region_at(x, y).map(|r| r.id.clone())
    }

    /// Highlights the pressed region (or the whole slot) while a finger is on it.
    fn set_slot_feedback(&mut self, name: &str, region: Option<&str>, on: bool) {
        let Some(slot) = self.slots.get_mut(name) else { return };
        // Nobody hears touches on an unowned slot, so do not pretend it reacts.
        if on && (!slot.cfg.press_feedback || slot.owner.is_none()) {
            return;
        }
        let (w, h) = slot.size();
        let rect = on.then(|| {
            region
                .and_then(|id| slot.content.as_ref()?.regions.iter().find(|r| r.id == id))
                .map(|r| Rect::new(r.x.round() as i32, r.y.round() as i32, r.w.round() as i32, r.h.round() as i32))
                .unwrap_or(Rect::new(0, MARGIN_Y, w, h - 2 * MARGIN_Y))
        });
        if slot.pressed != rect {
            slot.pressed = rect;
            self.bar.invalidate_slot(name);
        }
    }

    // ---- clients ----

    fn accept(&mut self) {
        loop {
            let stream = match self.listener.accept() {
                Ok((s, _)) => s,
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => return,
                Err(e) => {
                    eprintln!("tb-slotsd: accept: {e}");
                    return;
                }
            };
            let mut conn = match Conn::new(stream) {
                Ok(c) => c,
                Err(e) => {
                    eprintln!("tb-slotsd: new client: {e}");
                    continue;
                }
            };
            if self.conns.len() >= MAX_CLIENTS {
                conn.queue(&protocol::error(None, "too_many_clients", "too many clients"));
                let _ = conn.flush();
                continue;
            }
            let id = self.next_client;
            self.next_client += 1;
            let flags = EpollFlags::EPOLLIN | EpollFlags::EPOLLRDHUP;
            if let Err(e) = self.epoll.add(&conn.stream, EpollEvent::new(flags, TOKEN_CLIENT + id)) {
                eprintln!("tb-slotsd: watching client: {e}");
                continue;
            }
            eprintln!("tb-slotsd: client {id} connected ({})", conn.label());
            self.conns.insert(id, conn);
        }
    }

    fn on_client(&mut self, id: ClientId, flags: EpollFlags) {
        let Some(conn) = self.conns.get_mut(&id) else { return };
        if flags.contains(EpollFlags::EPOLLOUT) {
            match conn.flush() {
                Ok(true) => {
                    conn.want_write = false;
                    let mut ev = EpollEvent::new(EpollFlags::EPOLLIN | EpollFlags::EPOLLRDHUP, TOKEN_CLIENT + id);
                    let _ = self.epoll.modify(&conn.stream, &mut ev);
                }
                Ok(false) => {}
                Err(_) => self.doomed.push(id),
            }
        }
        let readable = EpollFlags::EPOLLIN | EpollFlags::EPOLLHUP | EpollFlags::EPOLLRDHUP | EpollFlags::EPOLLERR;
        if !flags.intersects(readable) {
            return;
        }
        let ReadOutcome::Lines { lines, open } = conn.read_lines();
        for line in lines {
            self.handle_line(id, &line);
        }
        if !open {
            self.doomed.push(id);
        }
    }

    fn send(&mut self, id: ClientId, msg: Value) {
        let Some(conn) = self.conns.get_mut(&id) else { return };
        if !conn.queue(&msg) {
            eprintln!("tb-slotsd: client {id} is not reading its replies; dropping it");
            self.doomed.push(id);
            return;
        }
        let drained = match conn.flush() {
            Ok(d) => d,
            Err(_) => {
                self.doomed.push(id);
                return;
            }
        };
        if drained == conn.want_write {
            conn.want_write = !drained;
            let mut flags = EpollFlags::EPOLLIN | EpollFlags::EPOLLRDHUP;
            if !drained {
                flags |= EpollFlags::EPOLLOUT;
            }
            let _ = self.epoll.modify(&conn.stream, &mut EpollEvent::new(flags, TOKEN_CLIENT + id));
        }
    }

    fn send_to_owner(&mut self, slot: &str, msg: Value) {
        if let Some(owner) = self.slots.get(slot).and_then(|s| s.owner) {
            self.send(owner, msg);
        }
    }

    fn drop_doomed(&mut self) {
        while let Some(id) = self.doomed.pop() {
            let Some(conn) = self.conns.remove(&id) else { continue };
            let _ = self.epoll.delete(&conn.stream);
            let mut layout_changed = false;
            for dl in &mut self.dynamic_layers {
                if dl.as_ref().is_some_and(|l| l.owner == id) {
                    *dl = None;
                    layout_changed = true;
                }
            }
            if layout_changed {
                self.apply_layout();
            }
            for name in self.slots.release_all(id) {
                self.renderer.cancel(&name);
                self.bar.invalidate_slot(&name);
            }
            eprintln!("tb-slotsd: client {id} disconnected ({})", conn.label());
        }
    }

    fn handle_line(&mut self, client: ClientId, line: &[u8]) {
        let (rid, req) = protocol::parse(line);
        let req = match req {
            Ok(r) => r,
            Err(e) => return self.send(client, e),
        };
        let greeted = self.conns.get(&client).is_some_and(|c| c.greeted);
        let result = if !greeted && !matches!(req, Request::Hello { .. }) {
            Err(("hello_required", "send hello first".to_string()))
        } else {
            self.handle(client, req, rid.clone())
        };
        match result {
            Ok(Reply::Now(extra)) => {
                if let Some(rid) = rid {
                    self.send(client, protocol::ok(&rid, extra));
                }
            }
            Ok(Reply::Later) => {}
            Err((code, msg)) => self.send(client, protocol::error(rid.as_ref(), code, msg)),
        }
    }

    fn handle(&mut self, client: ClientId, req: Request, rid: Option<Value>) -> Handled {
        match req {
            Request::Hello { version, client: name } => {
                if version != VERSION {
                    return Err(("unsupported_version", format!("this daemon speaks version {VERSION}")));
                }
                let conn = self.conns.get_mut(&client).expect("connected");
                conn.greeted = true;
                conn.name = name.map(|n| n.chars().filter(|c| !c.is_control()).take(MAX_ID_LEN).collect());
                eprintln!("tb-slotsd: client {client} is {}", conn.label());
                let (w, h) = self.bar.size();
                let mut caps = vec!["slots"];
                if self.cfg.socket.allow_dynamic_layout {
                    caps.push("dynamic_layout");
                }
                Ok(Reply::Now(json!({
                    "version": VERSION,
                    "server": concat!("tb-slotsd ", env!("CARGO_PKG_VERSION")),
                    "width": w,
                    "height": h,
                    "capabilities": caps,
                })))
            }
            Request::List {} => {
                let (w, h) = self.bar.size();
                let active = self.bar.active_layer();
                let lit = !self.backlight.is_off();
                let list: Vec<Value> = self
                    .slots
                    .map
                    .iter()
                    .map(|(name, s)| {
                        let owner = s.owner.and_then(|o| self.conns.get(&o)).map(|c| c.name.clone().unwrap_or_default());
                        json!({
                            "name": name,
                            "width": s.placement.rect.w,
                            "height": s.placement.rect.h,
                            "layer": s.placement.layer,
                            "visible": lit && s.placement.layer == active,
                            "claimed": s.owner.is_some(),
                            "mine": s.owner == Some(client),
                            "owner": owner,
                        })
                    })
                    .collect();
                let dynamic_layers: Vec<Value> = self
                    .dynamic_layers
                    .iter()
                    .enumerate()
                    .filter_map(|(li, dl)| {
                        let dl = dl.as_ref()?;
                        let owner = self.conns.get(&dl.owner).map(|c| c.name.clone().unwrap_or_default());
                        Some(json!({
                            "layer": li,
                            "mine": dl.owner == client,
                            "owner": owner,
                        }))
                    })
                    .collect();
                Ok(Reply::Now(json!({
                    "width": w,
                    "height": h,
                    "active_layer": active,
                    "layers": self.bar.layer_count(),
                    "dynamic_layers": dynamic_layers,
                    "slots": list,
                })))
            }
            Request::Claim { slot, persist } => {
                let conns = &self.conns;
                let s = self.slots.get_mut(&slot).ok_or_else(|| no_such_slot(&slot))?;
                match s.owner {
                    Some(owner) if owner != client => {
                        let who = conns.get(&owner).map_or("another client".into(), |c| c.label());
                        return Err(("slot_taken", format!("slot \"{slot}\" belongs to {who}")));
                    }
                    _ => {}
                }
                s.owner = Some(client);
                s.persist = persist;
                s.told = None;
                Ok(Reply::Now(json!({ "slot": slot, "width": s.placement.rect.w, "height": s.placement.rect.h })))
            }
            Request::Release { slot } => {
                let s = self.owned(client, &slot)?;
                s.owner = None;
                s.told = None;
                s.pressed = None;
                if !s.persist {
                    s.content = None;
                    s.shown = s.requested;
                    self.renderer.cancel(&slot);
                    self.bar.invalidate_slot(&slot);
                }
                Ok(Reply::Now(json!({})))
            }
            Request::Render { slot, svg, regions, ttl_ms } => {
                if svg.len() > MAX_SVG_BYTES {
                    return Err(("too_large", format!("svg is over {MAX_SVG_BYTES} bytes")));
                }
                if ttl_ms.is_some_and(|t| t == 0 || t > MAX_TTL_MS) {
                    return Err(("bad_request", format!("ttl_ms must be 1-{MAX_TTL_MS}")));
                }
                let s = self.owned(client, &slot)?;
                let (width, height) = s.size();
                protocol::check_regions(&regions, width, height).map_err(|m| ("bad_regions", m))?;
                s.requested += 1;
                let job = Job {
                    slot,
                    generation: s.requested,
                    client,
                    request_id: rid,
                    svg,
                    width,
                    height,
                    regions,
                    ttl: slots::ttl(ttl_ms),
                };
                if let Some(old) = self.renderer.submit(job) {
                    if let Some(old_id) = old.request_id {
                        self.send(old.client, protocol::ok(&old_id, json!({ "rendered": false, "superseded": true })));
                    }
                }
                Ok(Reply::Later)
            }
            Request::Clear { slot } => {
                let s = self.owned(client, &slot)?;
                s.content = None;
                s.requested += 1;
                s.shown = s.requested;
                self.renderer.cancel(&slot);
                self.bar.invalidate_slot(&slot);
                Ok(Reply::Now(json!({})))
            }
            Request::SetLayout { layer, buttons } => {
                if !self.cfg.socket.allow_dynamic_layout {
                    return Err(("not_allowed", "dynamic layouts are disabled in configuration".into()));
                }
                if layer >= MAX_LAYERS {
                    return Err(("bad_request", format!("layer must be 0-{}", MAX_LAYERS - 1)));
                }
                if let Some(dl) = &self.dynamic_layers[layer] {
                    if dl.owner != client {
                        let who = self
                            .conns
                            .get(&dl.owner)
                            .map_or("another client".into(), |c| c.label());
                        return Err(("layout_taken", format!("layer {layer} layout belongs to {who}")));
                    }
                }
                let (buttons, slot_configs) =
                    protocol::parse_layout_buttons(buttons).map_err(|m| ("bad_request", m))?;
                // Ensure new slot names do not collide with slots on other layers.
                for (name, existing) in &self.slots.map {
                    if existing.placement.layer != layer && slot_configs.contains_key(name) {
                        return Err((
                            "bad_request",
                            format!("slot \"{name}\" is already placed on layer {}", existing.placement.layer),
                        ));
                    }
                }
                self.dynamic_layers[layer] = Some(DynamicLayer {
                    owner: client,
                    buttons,
                    slot_configs,
                });
                self.apply_layout();
                let active = self.bar.active_layer();
                let lit = !self.backlight.is_off();
                let slots: Vec<Value> = self
                    .slots
                    .map
                    .iter()
                    .filter(|(_, s)| s.placement.layer == layer)
                    .map(|(name, s)| {
                        json!({
                            "name": name,
                            "x": s.placement.rect.x,
                            "y": s.placement.rect.y,
                            "width": s.placement.rect.w,
                            "height": s.placement.rect.h,
                            "layer": layer,
                            "visible": lit && layer == active,
                        })
                    })
                    .collect();
                Ok(Reply::Now(json!({ "layer": layer, "slots": slots })))
            }
            Request::ClearLayout { layer } => {
                let mut changed = false;
                match layer {
                    Some(l) => {
                        if l >= MAX_LAYERS {
                            return Err(("bad_request", format!("layer must be 0-{}", MAX_LAYERS - 1)));
                        }
                        if let Some(dl) = &self.dynamic_layers[l] {
                            if dl.owner != client {
                                return Err(("not_owner", format!("layer {l} layout belongs to another client")));
                            }
                            self.dynamic_layers[l] = None;
                            changed = true;
                        }
                    }
                    None => {
                        for dl in &mut self.dynamic_layers {
                            if dl.as_ref().is_some_and(|d| d.owner == client) {
                                *dl = None;
                                changed = true;
                            }
                        }
                    }
                }
                if changed {
                    self.apply_layout();
                }
                Ok(Reply::Now(json!({})))
            }
            Request::Wake {} => {
                let allowed = self.slots.map.values().any(|s| s.owner == Some(client) && s.cfg.wake);
                if !allowed {
                    return Err(("not_allowed", "wake needs a claimed slot that allows it".into()));
                }
                let conn = self.conns.get_mut(&client).expect("connected");
                let now = Instant::now();
                let woke = conn.last_wake.is_none_or(|t| now - t >= WAKE_INTERVAL);
                if woke {
                    conn.last_wake = Some(now);
                    self.backlight.activity();
                }
                Ok(Reply::Now(json!({ "woke": woke })))
            }
            Request::DebugTouch { phase, x, y } => {
                if !self.headless {
                    return Err(("not_allowed", "debug_touch only works with --headless".into()));
                }
                match phase {
                    TouchPhase::Down => self.touch_down(DEBUG_TOUCH, x, y),
                    TouchPhase::Move => self.touch_move(DEBUG_TOUCH, x, y),
                    TouchPhase::Up => self.touch_end(DEBUG_TOUCH, true),
                }
                Ok(Reply::Now(json!({})))
            }
        }
    }

    fn owned(&mut self, client: ClientId, slot: &str) -> Result<&mut slots::Slot, (&'static str, String)> {
        let s = self.slots.get_mut(slot).ok_or_else(|| no_such_slot(slot))?;
        if s.owner != Some(client) {
            return Err(("not_owner", format!("claim slot \"{slot}\" first")));
        }
        Ok(s)
    }

    fn collect_renders(&mut self) {
        for done in self.renderer.take_done() {
            let job = done.job;
            if done.elapsed > SLOW_RENDER {
                eprintln!(
                    "tb-slotsd: rendering slot \"{}\" took {} ms",
                    job.slot,
                    done.elapsed.as_millis()
                );
            }
            let (data, stride) = match done.result {
                Ok(r) => r,
                Err(msg) => {
                    self.send(job.client, protocol::error(job.request_id.as_ref(), "render_failed", msg));
                    continue;
                }
            };
            let mut applied = false;
            if let Some(slot) = self.slots.get_mut(&job.slot) {
                let current = slot.owner == Some(job.client) || slot.persist;
                if current && job.generation > slot.shown && slot.size() == (job.width, job.height) {
                    if let Ok(surface) =
                        ImageSurface::create_for_data(data, Format::ARgb32, job.width, job.height, stride)
                    {
                        slot.content = Some(Content {
                            surface,
                            regions: job.regions,
                            expires: job.ttl.map(|t| Instant::now() + t),
                        });
                        slot.shown = job.generation;
                        applied = true;
                    }
                }
            }
            if applied {
                self.bar.invalidate_slot(&job.slot);
            }
            if let Some(rid) = job.request_id {
                let reply = json!({ "rendered": applied, "render_ms": done.elapsed.as_millis() as u64 });
                self.send(job.client, protocol::ok(&rid, reply));
            }
        }
    }
}

fn no_such_slot(slot: &str) -> (&'static str, String) {
    ("no_such_slot", format!("no slot \"{slot}\" in the configuration"))
}

fn touch_msg(slot: &str, phase: &str, x: f64, y: f64, region: Option<&str>, inside: bool) -> Value {
    json!({
        "event": "touch", "slot": slot, "phase": phase,
        "x": (x * 10.0).round() / 10.0, "y": (y * 10.0).round() / 10.0,
        "region": region, "inside": inside,
    })
}

/// Reads whatever libinput has queued.
fn drain(li: &mut Option<Libinput>) -> Vec<Event> {
    let Some(li) = li else { return Vec::new() };
    if let Err(e) = li.dispatch() {
        eprintln!("tb-slotsd: libinput: {e}");
    }
    li.by_ref().collect()
}
