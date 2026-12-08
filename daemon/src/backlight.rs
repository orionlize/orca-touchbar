//! Touch Bar brightness: on while in use, dimmed and then off when idle.

use std::{
    fs::{self, File, OpenOptions},
    io::{Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

use crate::config::DisplayConfig;

const SYS_BACKLIGHT: &str = "/sys/class/backlight";
/// Main display backlights, so the Touch Bar can follow their brightness.
const DISPLAY_NAMES: [&str; 4] = ["apple-panel-bl", "gmux_backlight", "intel_backlight", "acpi_video0"];
const DIMMED: u32 = 1;
const FOLLOW_POLL: Duration = Duration::from_secs(2);
const FAR: Duration = Duration::from_secs(3600);

pub struct Backlight {
    /// The brightness file, opened while the daemon is still root.
    out: Option<File>,
    max: u32,
    display: Option<(PathBuf, u32)>,
    cfg: DisplayConfig,
    last_activity: Instant,
    current: Option<u32>,
    enabled: bool,
}

fn read_u32(path: &Path) -> Option<u32> {
    fs::read_to_string(path).ok()?.trim().parse().ok()
}

/// The Touch Bar's own backlight: the T2 driver's, or the DSI panel's on Apple Silicon.
fn find_touch_bar() -> Option<PathBuf> {
    let mut names: Vec<String> = fs::read_dir(SYS_BACKLIGHT)
        .ok()?
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .collect();
    names.sort();
    names
        .iter()
        .find(|n| *n == "appletb_backlight" || n.contains(".dsi."))
        .map(|n| Path::new(SYS_BACKLIGHT).join(n))
}

impl Backlight {
    pub fn open(cfg: &DisplayConfig) -> Backlight {
        let dir = cfg.backlight.clone().or_else(find_touch_bar);
        let (out, max) = match &dir {
            Some(dir) => match OpenOptions::new().write(true).open(dir.join("brightness")) {
                Ok(f) => (Some(f), read_u32(&dir.join("max_brightness")).unwrap_or(255)),
                Err(e) => {
                    eprintln!("tb-slotsd: warning: cannot control {}: {e}", dir.display());
                    (None, 255)
                }
            },
            None => {
                eprintln!("tb-slotsd: warning: no Touch Bar backlight found");
                (None, 255)
            }
        };
        if let Some(dir) = &dir {
            eprintln!("tb-slotsd: backlight {}", dir.display());
        }
        let display = DISPLAY_NAMES
            .iter()
            .map(|n| Path::new(SYS_BACKLIGHT).join(n))
            .find(|p| p.exists())
            .and_then(|p| Some((p.join("brightness"), read_u32(&p.join("max_brightness"))?)));
        Backlight {
            out,
            max: max.max(1),
            display,
            cfg: cfg.clone(),
            last_activity: Instant::now(),
            current: None,
            enabled: true,
        }
    }

    /// Never dims or turns off (headless mode).
    pub fn disabled(cfg: &DisplayConfig) -> Backlight {
        Backlight {
            out: None,
            max: 255,
            display: None,
            cfg: cfg.clone(),
            last_activity: Instant::now(),
            current: None,
            enabled: false,
        }
    }

    pub fn set_config(&mut self, cfg: &DisplayConfig) {
        self.cfg = cfg.clone();
        self.current = None;
    }

    pub fn activity(&mut self) {
        self.last_activity = Instant::now();
    }

    pub fn is_off(&self) -> bool {
        self.current == Some(0)
    }

    fn active_level(&self) -> u32 {
        let base = self.cfg.brightness.min(self.max);
        if !self.cfg.follow_display {
            return base;
        }
        let Some((path, max)) = &self.display else { return base };
        let Some(now) = read_u32(path) else { return base };
        // Square root keeps the Touch Bar readable when the screen is dim.
        let ratio = (now as f64 / (*max).max(1) as f64).clamp(0.0, 1.0).sqrt();
        ((base as f64 * ratio).round() as u32).max(DIMMED + 1).min(self.max)
    }

    /// Applies the level that fits `now`; returns how soon to check again.
    pub fn update(&mut self, now: Instant) -> Duration {
        if !self.enabled {
            return FAR;
        }
        let idle = now.saturating_duration_since(self.last_activity);
        let dim = (self.cfg.dim_after_secs > 0).then(|| Duration::from_secs(self.cfg.dim_after_secs));
        let off = (self.cfg.off_after_secs > 0).then(|| Duration::from_secs(self.cfg.off_after_secs));
        let (level, next) = if off.is_some_and(|o| idle >= o) {
            (0, FAR)
        } else if dim.is_some_and(|d| idle >= d) {
            (DIMMED, off.map_or(FAR, |o| o - idle))
        } else {
            let mut next = dim.or(off).map_or(FAR, |t| t - idle);
            if self.cfg.follow_display && self.display.is_some() {
                next = next.min(FOLLOW_POLL);
            }
            (self.active_level(), next)
        };
        if self.current != Some(level) {
            if let Some(out) = &mut self.out {
                let written = out
                    .seek(SeekFrom::Start(0))
                    .and_then(|_| out.write_all(format!("{level}\n").as_bytes()));
                if let Err(e) = written {
                    eprintln!("tb-slotsd: setting backlight to {level}: {e}");
                }
            }
            self.current = Some(level);
        }
        next
    }
}
