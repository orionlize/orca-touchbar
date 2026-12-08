//! Slot state: where each slot sits, who owns it and what it shows.

use cairo::ImageSurface;
use std::{
    collections::BTreeMap,
    time::{Duration, Instant},
};

use crate::{config::SlotConfig, layout::Rect, protocol::Region};

pub type ClientId = u64;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Placement {
    pub layer: usize,
    /// Landscape canvas rectangle, before pixel shift.
    pub rect: Rect,
}

pub struct Content {
    pub surface: ImageSurface,
    pub regions: Vec<Region>,
    pub expires: Option<Instant>,
}

pub struct Slot {
    pub cfg: SlotConfig,
    pub placement: Placement,
    pub owner: Option<ClientId>,
    /// Keep the content after the owner disconnects.
    pub persist: bool,
    pub content: Option<Content>,
    /// Generation of the newest render request and of the content shown.
    pub requested: u64,
    pub shown: u64,
    /// Slot-local rectangle highlighted while pressed.
    pub pressed: Option<Rect>,
    /// What the owner was last told: (width, height, visible).
    pub told: Option<(i32, i32, bool)>,
}

impl Slot {
    pub fn size(&self) -> (i32, i32) {
        (self.placement.rect.w, self.placement.rect.h)
    }

    /// The region under a slot-local point, if the content declares regions.
    pub fn region_at(&self, x: f64, y: f64) -> Option<&Region> {
        self.content.as_ref()?.regions.iter().find(|r| r.contains(x, y))
    }
}

#[derive(Default)]
pub struct Slots {
    pub map: BTreeMap<String, Slot>,
}

impl Slots {
    pub fn get(&self, name: &str) -> Option<&Slot> {
        self.map.get(name)
    }

    pub fn get_mut(&mut self, name: &str) -> Option<&mut Slot> {
        self.map.get_mut(name)
    }

    /// Replaces the set of slots with `placements`, keeping owners and content
    /// of slots that still exist with the same size. Owners of moved slots
    /// hear about it through `told`; returns the removed slots that had owners.
    pub fn relayout(
        &mut self,
        placements: Vec<(String, Placement, SlotConfig)>,
    ) -> Vec<(String, ClientId)> {
        let mut removed = Vec::new();
        let mut old = std::mem::take(&mut self.map);
        for (name, placement, cfg) in placements {
            let slot = match old.remove(&name) {
                Some(mut s) => {
                    if s.placement != placement {
                        if (s.placement.rect.w, s.placement.rect.h)
                            != (placement.rect.w, placement.rect.h)
                        {
                            s.content = None;
                            s.shown = s.requested;
                        }
                        s.placement = placement;
                    }
                    s.cfg = cfg;
                    s.pressed = None;
                    s
                }
                None => Slot {
                    cfg,
                    placement,
                    owner: None,
                    persist: false,
                    content: None,
                    requested: 0,
                    shown: 0,
                    pressed: None,
                    told: None,
                },
            };
            self.map.insert(name, slot);
        }
        for (name, slot) in old {
            if let Some(owner) = slot.owner {
                removed.push((name, owner));
            }
        }
        removed
    }

    /// Releases everything `client` owns. Returns the slots whose content was
    /// dropped (non-persistent ones), which need a redraw.
    pub fn release_all(&mut self, client: ClientId) -> Vec<String> {
        let mut cleared = Vec::new();
        for (name, slot) in self.map.iter_mut() {
            if slot.owner != Some(client) {
                continue;
            }
            slot.owner = None;
            slot.told = None;
            slot.pressed = None;
            if !slot.persist {
                slot.content = None;
                // Renders still in flight must not bring the content back.
                slot.shown = slot.requested;
                cleared.push(name.clone());
            }
        }
        cleared
    }

    /// Drops expired content; returns the affected slots and their owners.
    pub fn expire(&mut self, now: Instant) -> Vec<(String, Option<ClientId>)> {
        let mut out = Vec::new();
        for (name, slot) in self.map.iter_mut() {
            let expired = slot
                .content
                .as_ref()
                .and_then(|c| c.expires)
                .is_some_and(|t| t <= now);
            if expired {
                slot.content = None;
                out.push((name.clone(), slot.owner));
            }
        }
        out
    }

    pub fn next_expiry(&self) -> Option<Instant> {
        self.map
            .values()
            .filter_map(|s| s.content.as_ref()?.expires)
            .min()
    }
}

pub fn ttl(ms: Option<u64>) -> Option<Duration> {
    ms.map(Duration::from_millis)
}

#[cfg(test)]
mod tests {
    use super::*;
    use cairo::Format;

    fn place(x: i32, w: i32) -> Placement {
        Placement { layer: 0, rect: Rect::new(x, 0, w, 60) }
    }

    fn content() -> Content {
        Content {
            surface: ImageSurface::create(Format::ARgb32, 4, 4).unwrap(),
            regions: vec![Region { id: "r".into(), x: 0.0, y: 0.0, w: 10.0, h: 60.0 }],
            expires: None,
        }
    }

    #[test]
    fn relayout_keeps_owner_and_drops_content_on_resize() {
        let mut s = Slots::default();
        s.relayout(vec![("a".into(), place(0, 100), SlotConfig::default())]);
        let a = s.get_mut("a").unwrap();
        a.owner = Some(1);
        a.content = Some(content());

        // Moving without resizing keeps the content.
        assert!(s.relayout(vec![("a".into(), place(50, 100), SlotConfig::default())]).is_empty());
        assert!(s.get("a").unwrap().content.is_some());

        // Resizing drops it; the owner stays.
        s.relayout(vec![("a".into(), place(50, 120), SlotConfig::default())]);
        let a = s.get("a").unwrap();
        assert!(a.content.is_none());
        assert_eq!(a.owner, Some(1));

        // Removing reports the owner.
        assert_eq!(s.relayout(vec![]), vec![("a".to_string(), 1)]);
    }

    #[test]
    fn release_respects_persist_and_expiry() {
        let mut s = Slots::default();
        s.relayout(vec![
            ("a".into(), place(0, 100), SlotConfig::default()),
            ("b".into(), place(200, 100), SlotConfig::default()),
        ]);
        for (name, persist) in [("a", false), ("b", true)] {
            let slot = s.get_mut(name).unwrap();
            slot.owner = Some(7);
            slot.persist = persist;
            slot.content = Some(content());
        }
        assert_eq!(s.release_all(7), vec!["a".to_string()]);
        assert!(s.get("b").unwrap().content.is_some());
        assert!(s.get("b").unwrap().owner.is_none());

        let now = Instant::now();
        s.get_mut("b").unwrap().content.as_mut().unwrap().expires = Some(now);
        assert_eq!(s.next_expiry(), Some(now));
        assert_eq!(s.expire(now).len(), 1);
        assert!(s.get("b").unwrap().content.is_none());
    }

    #[test]
    fn finds_regions() {
        let mut s = Slots::default();
        s.relayout(vec![("a".into(), place(0, 100), SlotConfig::default())]);
        let a = s.get_mut("a").unwrap();
        assert!(a.region_at(1.0, 1.0).is_none());
        a.content = Some(content());
        assert_eq!(a.region_at(5.0, 30.0).map(|r| r.id.as_str()), Some("r"));
        assert!(a.region_at(50.0, 30.0).is_none());
    }
}
