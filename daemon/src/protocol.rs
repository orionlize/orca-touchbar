//! Wire protocol: one JSON object per line in each direction. See docs/protocol.md.

use input_linux::Key;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet};

use crate::config::{ButtonConfig, SlotConfig, MAX_BUTTON_WIDTH, valid_icon_name, valid_slot_name};

pub const VERSION: u32 = 1;
pub const MAX_SVG_BYTES: usize = 1024 * 1024;
/// A line holds at most one SVG plus its JSON envelope.
pub const MAX_LINE_BYTES: usize = MAX_SVG_BYTES + 64 * 1024;
/// A client that does not read its replies is dropped past this much backlog.
pub const MAX_OUTBUF_BYTES: usize = 1024 * 1024;
pub const MAX_CLIENTS: usize = 32;
pub const MAX_REGIONS: usize = 64;
pub const MAX_LAYOUT_BUTTONS: usize = 32;
pub const MAX_ID_LEN: usize = 64;
pub const MAX_TTL_MS: u64 = 24 * 60 * 60 * 1000;

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Request {
    Hello {
        version: u32,
        #[serde(default)]
        client: Option<String>,
    },
    List {},
    Claim {
        slot: String,
        #[serde(default)]
        persist: bool,
    },
    Release {
        slot: String,
    },
    Render {
        slot: String,
        svg: String,
        #[serde(default)]
        regions: Vec<Region>,
        #[serde(default)]
        ttl_ms: Option<u64>,
    },
    Clear {
        slot: String,
    },
    SetLayout {
        #[serde(default)]
        layer: usize,
        buttons: Vec<LayoutButton>,
    },
    ClearLayout {
        #[serde(default)]
        layer: Option<usize>,
    },
    Wake {},
    /// Only accepted by a daemon started with --headless, for tests.
    DebugTouch {
        phase: TouchPhase,
        x: f64,
        y: f64,
    },
}

/// A button inside a client-supplied dynamic layout (`set_layout`).
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LayoutButton {
    pub text: Option<String>,
    pub icon: Option<String>,
    pub slot: Option<String>,
    #[serde(default, deserialize_with = "crate::config::one_or_many_keys")]
    pub key: Vec<Key>,
    #[serde(default = "default_width")]
    pub width: u32,
    pub fallback_text: Option<String>,
    pub fallback_icon: Option<String>,
    #[serde(default)]
    pub outline: bool,
    #[serde(default = "default_true")]
    pub wake: bool,
    #[serde(default = "default_true")]
    pub press_feedback: bool,
}

fn default_width() -> u32 {
    1
}

fn default_true() -> bool {
    true
}

/// Validates a dynamic layout's buttons and converts them into config structs.
pub fn parse_layout_buttons(
    buttons: Vec<LayoutButton>,
) -> Result<(Vec<ButtonConfig>, BTreeMap<String, SlotConfig>), String> {
    if buttons.is_empty() || buttons.len() > MAX_LAYOUT_BUTTONS {
        return Err(format!("layout must have 1-{MAX_LAYOUT_BUTTONS} buttons"));
    }
    let mut seen_slots = BTreeSet::new();
    let mut out_buttons = Vec::with_capacity(buttons.len());
    let mut slot_configs = BTreeMap::new();
    for (i, b) in buttons.into_iter().enumerate() {
        let at = i + 1;
        let kinds = [b.text.is_some(), b.icon.is_some(), b.slot.is_some()]
            .iter()
            .filter(|k| **k)
            .count();
        if kinds > 1 {
            return Err(format!("button {at}: use only one of text, icon and slot"));
        }
        if b.width == 0 || b.width > MAX_BUTTON_WIDTH {
            return Err(format!("button {at}: width must be 1-{MAX_BUTTON_WIDTH}"));
        }
        if let Some(k) = b.key.iter().find(|k| k.is_button()) {
            return Err(format!("button {at}: {k:?} is a mouse or gamepad button, not a key"));
        }
        if let Some(icon) = &b.icon {
            if !valid_icon_name(icon) {
                return Err(format!("button {at}: icon names are 1-64 letters, digits, - or _"));
            }
        }
        if let Some(slot) = &b.slot {
            if !valid_slot_name(slot) {
                return Err(format!("button {at}: slot names are 1-32 letters, digits, - or _"));
            }
            if !b.key.is_empty() {
                return Err(format!("button {at}: a slot cannot send keys"));
            }
            if !seen_slots.insert(slot.clone()) {
                return Err(format!("button {at}: slot \"{slot}\" is placed more than once"));
            }
            if let Some(icon) = &b.fallback_icon {
                if !valid_icon_name(icon) {
                    return Err(format!(
                        "button {at}: fallback_icon names are 1-64 letters, digits, - or _"
                    ));
                }
            }
            slot_configs.insert(
                slot.clone(),
                SlotConfig {
                    fallback_text: b.fallback_text,
                    fallback_icon: b.fallback_icon,
                    outline: b.outline,
                    wake: b.wake,
                    press_feedback: b.press_feedback,
                },
            );
        } else if b.fallback_text.is_some() || b.fallback_icon.is_some() {
            return Err(format!("button {at}: fallback_text/fallback_icon require a slot"));
        }
        out_buttons.push(ButtonConfig {
            text: b.text,
            icon: b.icon,
            slot: b.slot,
            key: b.key,
            width: b.width,
        });
    }
    Ok((out_buttons, slot_configs))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TouchPhase {
    Down,
    Move,
    Up,
}

/// A tappable area inside a slot, in slot pixels.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Region {
    pub id: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Region {
    pub fn contains(&self, x: f64, y: f64) -> bool {
        x >= self.x && x < self.x + self.w && y >= self.y && y < self.y + self.h
    }
}

/// Splits a line into its optional `id` and the request.
pub fn parse(line: &[u8]) -> (Option<Value>, Result<Request, Value>) {
    let mut obj: Map<String, Value> = match serde_json::from_slice(line) {
        Ok(Value::Object(obj)) => obj,
        Ok(_) => return (None, Err(error(None, "bad_request", "expected a JSON object"))),
        Err(e) => return (None, Err(error(None, "bad_json", e))),
    };
    let id = obj.remove("id");
    if let Some(id) = &id {
        let fine = match id {
            Value::String(s) => s.len() <= MAX_ID_LEN,
            Value::Number(_) => true,
            _ => false,
        };
        if !fine {
            return (None, Err(error(None, "bad_request", "id must be a number or a short string")));
        }
    }
    let req = serde_json::from_value::<Request>(Value::Object(obj))
        .map_err(|e| error(id.as_ref(), "bad_request", e));
    (id, req)
}

pub fn check_regions(regions: &[Region], width: i32, height: i32) -> Result<(), String> {
    if regions.len() > MAX_REGIONS {
        return Err(format!("at most {MAX_REGIONS} regions"));
    }
    for r in regions {
        if r.id.is_empty() || r.id.len() > MAX_ID_LEN {
            return Err(format!("region ids are 1-{MAX_ID_LEN} bytes"));
        }
        let finite = [r.x, r.y, r.w, r.h].iter().all(|v| v.is_finite());
        if !finite || r.w <= 0.0 || r.h <= 0.0 {
            return Err(format!("region \"{}\" needs finite x, y and a positive w, h", r.id));
        }
        if r.x >= width as f64 || r.y >= height as f64 || r.x + r.w <= 0.0 || r.y + r.h <= 0.0 {
            return Err(format!("region \"{}\" lies outside the {width}x{height} slot", r.id));
        }
    }
    Ok(())
}

pub fn error(id: Option<&Value>, code: &str, message: impl std::fmt::Display) -> Value {
    let mut v = json!({ "ok": false, "error": code, "message": message.to_string() });
    if let Some(id) = id {
        v["id"] = id.clone();
    }
    v
}

/// A success reply: `extra`'s fields plus `ok` and `id`.
pub fn ok(id: &Value, extra: Value) -> Value {
    let mut v = match extra {
        Value::Object(map) => Value::Object(map),
        _ => json!({}),
    };
    v["ok"] = Value::Bool(true);
    v["id"] = id.clone();
    v
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_requests_with_and_without_id() {
        let (id, req) = parse(br#"{"op":"hello","version":1,"client":"t","id":7}"#);
        assert_eq!(id, Some(json!(7)));
        assert!(matches!(req, Ok(Request::Hello { version: 1, .. })));

        let (id, req) = parse(br#"{"op":"list"}"#);
        assert_eq!(id, None);
        assert!(matches!(req, Ok(Request::List {})));

        let (_, req) = parse(br#"{"op":"wake","id":"w"}"#);
        assert!(matches!(req, Ok(Request::Wake {})));

        let (_, req) = parse(
            br#"{"op":"render","slot":"a","svg":"<svg/>","regions":[{"id":"r","x":0,"y":0,"w":5,"h":5}],"ttl_ms":100}"#,
        );
        match req {
            Ok(Request::Render { regions, ttl_ms, .. }) => {
                assert_eq!(regions.len(), 1);
                assert_eq!(ttl_ms, Some(100));
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn reports_errors_with_codes() {
        let (_, req) = parse(b"not json");
        assert_eq!(req.unwrap_err()["error"], "bad_json");
        let (_, req) = parse(br#"[1,2]"#);
        assert_eq!(req.unwrap_err()["error"], "bad_request");
        let (_, req) = parse(br#"{"op":"fly","id":3}"#);
        let err = req.unwrap_err();
        assert_eq!(err["error"], "bad_request");
        assert_eq!(err["id"], 3);
        let (_, req) = parse(br#"{"op":"list","id":{"a":1}}"#);
        assert_eq!(req.unwrap_err()["error"], "bad_request");
    }

    #[test]
    fn checks_regions() {
        let r = |id: &str, x, w| Region { id: id.into(), x, y: 0.0, w, h: 60.0 };
        assert!(check_regions(&[r("a", 0.0, 100.0)], 500, 60).is_ok());
        assert!(check_regions(&[r("", 0.0, 100.0)], 500, 60).is_err());
        assert!(check_regions(&[r("a", 0.0, -1.0)], 500, 60).is_err());
        assert!(check_regions(&[r("a", 600.0, 10.0)], 500, 60).is_err());
        assert!(check_regions(&[r("a", f64::NAN, 10.0)], 500, 60).is_err());
    }

    #[test]
    fn parses_and_validates_dynamic_layouts() {
        let (_, req) = parse(
            br#"{"op":"set_layout","id":9,"buttons":[{"text":"esc","key":"Esc"},{"slot":"canvas","width":10,"fallback_text":"hi","wake":false},{"icon":"volume_up","key":"VolumeUp"}]}"#,
        );
        match req {
            Ok(Request::SetLayout { layer, buttons }) => {
                assert_eq!(layer, 0);
                let (btns, sc) = parse_layout_buttons(buttons).unwrap();
                assert_eq!(btns.len(), 3);
                assert_eq!(btns[0].key, vec![Key::Esc]);
                assert_eq!(btns[1].slot.as_deref(), Some("canvas"));
                assert_eq!(btns[1].width, 10);
                assert!(!sc["canvas"].wake);
                assert_eq!(sc["canvas"].fallback_text.as_deref(), Some("hi"));
            }
            other => panic!("{other:?}"),
        }

        // Rejects path traversal in icon names.
        let (_, req) = parse(br#"{"op":"set_layout","buttons":[{"icon":"../etc/passwd"}]}"#);
        let Ok(Request::SetLayout { buttons, .. }) = req else { panic!() };
        assert!(parse_layout_buttons(buttons).is_err());

        // Rejects empty buttons, duplicate slots, and slot with key.
        for bad in [
            br#"{"op":"set_layout","buttons":[]}"#.as_slice(),
            br#"{"op":"set_layout","buttons":[{"slot":"a"},{"slot":"a"}]}"#,
            br#"{"op":"set_layout","buttons":[{"slot":"a","key":"Esc"}]}"#,
            br#"{"op":"set_layout","buttons":[{"text":"x","fallback_text":"y"}]}"#,
        ] {
            let Ok(Request::SetLayout { buttons, .. }) = parse(bad).1 else { panic!() };
            assert!(parse_layout_buttons(buttons).is_err());
        }

        let (_, req) = parse(br#"{"op":"clear_layout","id":10}"#);
        assert!(matches!(req, Ok(Request::ClearLayout { layer: None })));
    }
}
