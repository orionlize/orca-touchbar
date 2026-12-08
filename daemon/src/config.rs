//! The TOML configuration: layers of buttons, slots, display and socket settings.

use anyhow::{bail, Context, Result};
use input_linux::Key;
use serde::{Deserialize, Deserializer};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};

pub const DEFAULT_CONFIG: &str = include_str!("../dist/config.toml");
pub const DEFAULT_CONFIG_PATH: &str = "/etc/tb-slots/config.toml";
pub const MAX_LAYERS: usize = 2;
pub const MAX_BUTTON_WIDTH: u32 = 64;

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    #[serde(default)]
    pub icon_dirs: Vec<PathBuf>,
    #[serde(default)]
    pub display: DisplayConfig,
    #[serde(default)]
    pub style: StyleConfig,
    #[serde(default)]
    pub socket: SocketConfig,
    #[serde(rename = "layer")]
    pub layers: Vec<LayerConfig>,
    #[serde(default)]
    pub slots: BTreeMap<String, SlotConfig>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct DisplayConfig {
    pub brightness: u32,
    pub follow_display: bool,
    pub dim_after_secs: u64,
    pub off_after_secs: u64,
    pub pixel_shift: bool,
    /// Overrides the Touch Bar backlight, e.g. "/sys/class/backlight/228600000.dsi.0".
    pub backlight: Option<PathBuf>,
}

impl Default for DisplayConfig {
    fn default() -> Self {
        DisplayConfig {
            brightness: 128,
            follow_display: true,
            dim_after_secs: 30,
            off_after_secs: 60,
            pixel_shift: false,
            backlight: None,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct StyleConfig {
    pub font: String,
    pub outlines: bool,
    pub icon_size: u32,
}

impl Default for StyleConfig {
    fn default() -> Self {
        StyleConfig {
            font: "Sans Bold 24px".into(),
            outlines: true,
            icon_size: 40,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct SocketConfig {
    pub path: PathBuf,
    pub group: Option<String>,
    pub mode: u32,
    /// Allow connected clients to temporarily replace a layer's layout at runtime.
    pub allow_dynamic_layout: bool,
}

impl Default for SocketConfig {
    fn default() -> Self {
        SocketConfig {
            path: "/run/tb-slots/slots.sock".into(),
            group: Some("tb-slots".into()),
            mode: 0o660,
            allow_dynamic_layout: true,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LayerConfig {
    pub buttons: Vec<ButtonConfig>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ButtonConfig {
    pub text: Option<String>,
    pub icon: Option<String>,
    pub slot: Option<String>,
    #[serde(default, deserialize_with = "one_or_many_keys")]
    pub key: Vec<Key>,
    #[serde(default = "one")]
    pub width: u32,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct SlotConfig {
    /// Shown while no client has drawn anything.
    pub fallback_text: Option<String>,
    pub fallback_icon: Option<String>,
    /// Draw the standard button background behind the client's content.
    pub outline: bool,
    /// Let the slot's owner wake the Touch Bar from dimmed or off.
    pub wake: bool,
    /// Highlight the touched region (or the whole slot) while pressed.
    pub press_feedback: bool,
}

impl Default for SlotConfig {
    fn default() -> Self {
        SlotConfig {
            fallback_text: None,
            fallback_icon: None,
            outline: false,
            wake: true,
            press_feedback: true,
        }
    }
}

fn one() -> u32 {
    1
}

pub(crate) fn one_or_many_keys<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<Key>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum OneOrMany {
        One(Key),
        Many(Vec<Key>),
    }
    Ok(match OneOrMany::deserialize(d)? {
        OneOrMany::One(k) => vec![k],
        OneOrMany::Many(v) => v,
    })
}

pub fn valid_slot_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 32
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Safe icon name for untrusted clients (no path separators or traversal).
pub fn valid_icon_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

impl Config {
    pub fn parse(text: &str) -> Result<Config> {
        let cfg: Config = toml::from_str(text)?;
        cfg.validate()?;
        Ok(cfg)
    }

    /// Reads `path`, or the built-in default when it does not exist.
    pub fn load(path: &Path) -> Result<Config> {
        match fs::read_to_string(path) {
            Ok(text) => Config::parse(&text).with_context(|| format!("in {}", path.display())),
            Err(e) if e.kind() == ErrorKind::NotFound => Config::parse(DEFAULT_CONFIG),
            Err(e) => Err(e).with_context(|| format!("reading {}", path.display())),
        }
    }

    pub fn slot_config(&self, name: &str) -> SlotConfig {
        self.slots.get(name).cloned().unwrap_or_default()
    }

    fn validate(&self) -> Result<()> {
        if self.layers.is_empty() || self.layers.len() > MAX_LAYERS {
            bail!("need 1 or {MAX_LAYERS} [[layer]] tables, found {}", self.layers.len());
        }
        let mut slots_seen = BTreeSet::new();
        for (li, layer) in self.layers.iter().enumerate() {
            if layer.buttons.is_empty() {
                bail!("layer {} has no buttons", li + 1);
            }
            for (bi, b) in layer.buttons.iter().enumerate() {
                let at = || format!("layer {} button {}", li + 1, bi + 1);
                let kinds = [b.text.is_some(), b.icon.is_some(), b.slot.is_some()]
                    .iter()
                    .filter(|k| **k)
                    .count();
                if kinds > 1 {
                    bail!("{}: use only one of text, icon and slot", at());
                }
                if b.width == 0 || b.width > MAX_BUTTON_WIDTH {
                    bail!("{}: width must be 1-{MAX_BUTTON_WIDTH}", at());
                }
                if let Some(k) = b.key.iter().find(|k| k.is_button()) {
                    bail!("{}: {k:?} is a mouse or gamepad button, not a key", at());
                }
                if let Some(slot) = &b.slot {
                    if !valid_slot_name(slot) {
                        bail!("{}: slot names are 1-32 letters, digits, - or _", at());
                    }
                    if !b.key.is_empty() {
                        bail!("{}: a slot cannot send keys", at());
                    }
                    if !slots_seen.insert(slot.clone()) {
                        bail!("{}: slot \"{slot}\" is placed more than once", at());
                    }
                }
            }
        }
        for name in self.slots.keys() {
            if !slots_seen.contains(name) {
                eprintln!("tb-slotsd: warning: [slots.{name}] is not placed on any layer");
            }
        }
        if self.socket.mode > 0o777 {
            bail!("socket.mode must be a permission mode such as 0o660");
        }
        let d = &self.display;
        if d.dim_after_secs > 0 && d.off_after_secs > 0 && d.off_after_secs < d.dim_after_secs {
            bail!("display.off_after_secs must not be shorter than dim_after_secs");
        }
        if self.style.icon_size == 0 || self.style.icon_size > 60 {
            bail!("style.icon_size must be 1-60");
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_config_is_valid() {
        let cfg = Config::parse(DEFAULT_CONFIG).unwrap();
        assert_eq!(cfg.layers.len(), 2);
        assert_eq!(cfg.layers[0].buttons[0].key, vec![Key::BrightnessDown]);
        assert_eq!(cfg.layers[1].buttons[0].key, vec![Key::F1]);
        for layer in &cfg.layers {
            assert!(
                layer.buttons.iter().all(|b| !b.key.contains(&Key::Esc)),
                "default touchbar layers should not include Esc"
            );
        }
    }

    #[test]
    fn parses_slots_and_key_combos() {
        let cfg = Config::parse(
            r#"
            [[layer]]
            buttons = [
                { text = "tty", key = ["LeftCtrl", "LeftAlt", "F1"] },
                { slot = "agents", width = 6 },
                {},
            ]
            [slots.agents]
            fallback_text = "no agents"
            wake = false
            "#,
        )
        .unwrap();
        let b = &cfg.layers[0].buttons;
        assert_eq!(b[0].key, vec![Key::LeftCtrl, Key::LeftAlt, Key::F1]);
        assert_eq!(b[1].slot.as_deref(), Some("agents"));
        assert_eq!(b[1].width, 6);
        assert!(!cfg.slot_config("agents").wake);
        assert!(cfg.slot_config("other").wake);
    }

    #[test]
    fn rejects_bad_configs() {
        let cases = [
            r#"[[layer]]
               buttons = [{ text = "a", icon = "b" }]"#,
            r#"[[layer]]
               buttons = [{ slot = "x", key = "F1" }]"#,
            r#"[[layer]]
               buttons = [{ slot = "x" }, { slot = "x" }]"#,
            r#"[[layer]]
               buttons = [{ slot = "bad name" }]"#,
            r#"[[layer]]
               buttons = [{ text = "a", width = 0 }]"#,
            r#"[[layer]]
               buttons = []"#,
            r#"[[layer]]
               buttons = [{ text = "a", colour = "red" }]"#,
            r#"[[layer]]
               buttons = [{ text = "a", key = "ButtonLeft" }]"#,
        ];
        for case in cases {
            assert!(Config::parse(case).is_err(), "accepted: {case}");
        }
    }
}
