//! The bar: each layer's buttons laid out and drawn on a landscape canvas.

use anyhow::{anyhow, Result};
use cairo::{Context, Format, ImageSurface};
use input_linux::Key;
use librsvg_rebind::{prelude::HandleExt, Handle, Rectangle};
use pango::FontDescription;
use std::{
    collections::HashMap,
    f64::consts::PI,
    fs::File,
    path::{Path, PathBuf},
};

use crate::{
    config::{Config, SlotConfig},
    layout::{self, Rect, GAP, MARGIN_Y},
    slots::{Placement, Slots},
};

/// Room kept free at the right edge for pixel shift.
pub const SHIFT_RANGE: i32 = 4;
const RADIUS: f64 = 8.0;
const GREY_IDLE: f64 = 0.2;
const GREY_PRESSED: f64 = 0.4;
const FALLBACK_TEXT_GREY: f64 = 0.55;

pub enum Face {
    Spacer,
    Text(String),
    Icon(ImageSurface),
    Slot(String),
}

pub struct Button {
    pub rect: Rect,
    pub face: Face,
    pub keys: Vec<Key>,
    pub pressed: bool,
}

pub struct Bar {
    width: i32,
    height: i32,
    frame: ImageSurface,
    layers: Vec<Vec<Button>>,
    fallbacks: HashMap<String, Face>,
    active: usize,
    font: FontDescription,
    outlines: bool,
    shift: (i32, i32),
    dirty: Rect,
}

impl Bar {
    pub fn new(width: i32, height: i32) -> Result<Bar> {
        Ok(Bar {
            width,
            height,
            frame: ImageSurface::create(Format::ARgb32, width, height)?,
            layers: Vec::new(),
            fallbacks: HashMap::new(),
            active: 0,
            font: FontDescription::new(),
            outlines: true,
            shift: (0, 0),
            dirty: Rect::default(),
        })
    }

    /// Rebuilds the layers from `cfg` and returns where each slot now sits.
    pub fn configure(&mut self, cfg: &Config) -> Vec<(String, Placement, SlotConfig)> {
        self.font = FontDescription::from_string(&cfg.style.font);
        self.outlines = cfg.style.outlines;
        let icon_size = cfg.style.icon_size as i32;
        let usable = if cfg.display.pixel_shift {
            self.width - SHIFT_RANGE
        } else {
            self.width
        };
        let height = self.height;
        let mut placements = Vec::new();
        let mut fallbacks = HashMap::new();
        let mut layers = Vec::new();
        for (li, layer) in cfg.layers.iter().enumerate() {
            let units: Vec<u32> = layer.buttons.iter().map(|b| b.width).collect();
            let mut buttons = Vec::new();
            for ((x, w), b) in layout::spans(&units, usable, GAP).into_iter().zip(&layer.buttons) {
                let rect = Rect::new(x, 0, w, height);
                let face = if let Some(text) = &b.text {
                    Face::Text(text.clone())
                } else if let Some(icon) = &b.icon {
                    icon_face(icon, &cfg.icon_dirs, icon_size)
                } else if let Some(slot) = &b.slot {
                    let slot_cfg = cfg.slot_config(slot);
                    let fallback = if let Some(icon) = &slot_cfg.fallback_icon {
                        icon_face(icon, &cfg.icon_dirs, icon_size)
                    } else if let Some(text) = &slot_cfg.fallback_text {
                        Face::Text(text.clone())
                    } else {
                        Face::Spacer
                    };
                    fallbacks.insert(slot.clone(), fallback);
                    placements.push((slot.clone(), Placement { layer: li, rect }, slot_cfg));
                    Face::Slot(slot.clone())
                } else {
                    Face::Spacer
                };
                buttons.push(Button { rect, face, keys: b.key.clone(), pressed: false });
            }
            layers.push(buttons);
        }
        self.layers = layers;
        self.fallbacks = fallbacks;
        if self.active >= self.layers.len() {
            self.active = 0;
        }
        self.invalidate_all();
        placements
    }

    pub fn size(&self) -> (i32, i32) {
        (self.width, self.height)
    }

    pub fn frame(&self) -> &ImageSurface {
        &self.frame
    }

    pub fn active_layer(&self) -> usize {
        self.active
    }

    pub fn layer_count(&self) -> usize {
        self.layers.len()
    }

    /// Switches layers; returns whether anything changed.
    pub fn set_active_layer(&mut self, layer: usize) -> bool {
        if layer >= self.layers.len() || layer == self.active {
            return false;
        }
        self.active = layer;
        self.invalidate_all();
        true
    }

    pub fn set_shift(&mut self, shift: (i32, i32)) {
        if shift != self.shift {
            self.shift = shift;
            self.invalidate_all();
        }
    }

    /// Converts a point on the panel to canvas coordinates before pixel shift.
    pub fn unshift(&self, x: f64, y: f64) -> (f64, f64) {
        (x - self.shift.0 as f64, y - self.shift.1 as f64)
    }

    pub fn button(&self, layer: usize, index: usize) -> Option<&Button> {
        self.layers.get(layer)?.get(index)
    }

    /// The button under an unshifted canvas point on the active layer.
    pub fn hit(&self, x: f64, y: f64) -> Option<usize> {
        self.layers
            .get(self.active)?
            .iter()
            .position(|b| !matches!(b.face, Face::Spacer) && b.rect.contains(x, y))
    }

    pub fn set_pressed(&mut self, layer: usize, index: usize, pressed: bool) {
        let Some(b) = self.layers.get_mut(layer).and_then(|l| l.get_mut(index)) else {
            return;
        };
        if b.pressed != pressed {
            b.pressed = pressed;
            let rect = b.rect;
            if layer == self.active {
                self.invalidate(rect);
            }
        }
    }

    pub fn invalidate_all(&mut self) {
        self.dirty = Rect::new(0, 0, self.width, self.height);
    }

    /// Marks an unshifted canvas rectangle for redrawing.
    pub fn invalidate(&mut self, rect: Rect) {
        self.dirty = self.dirty.union(&rect.offset(self.shift.0, self.shift.1));
    }

    pub fn invalidate_slot(&mut self, name: &str) {
        let rect = self.layers.get(self.active).and_then(|l| {
            l.iter()
                .find(|b| matches!(&b.face, Face::Slot(s) if s == name))
                .map(|b| b.rect)
        });
        if let Some(rect) = rect {
            self.invalidate(rect);
        }
    }

    /// Redraws what changed; returns the canvas rectangle to show.
    pub fn render(&mut self, slots: &Slots) -> Option<Rect> {
        let dirty = self.dirty.intersect(&Rect::new(0, 0, self.width, self.height));
        self.dirty = Rect::default();
        if dirty.is_empty() {
            return None;
        }
        let c = Context::new(&self.frame).ok()?;
        c.rectangle(dirty.x as f64, dirty.y as f64, dirty.w as f64, dirty.h as f64);
        c.clip();
        c.set_source_rgb(0.0, 0.0, 0.0);
        let _ = c.paint();
        c.translate(self.shift.0 as f64, self.shift.1 as f64);
        for b in &self.layers[self.active] {
            if !b.rect.offset(self.shift.0, self.shift.1).intersect(&dirty).is_empty() {
                self.draw_button(&c, b, slots);
            }
        }
        drop(c);
        self.frame.flush();
        Some(dirty)
    }

    fn draw_button(&self, c: &Context, b: &Button, slots: &Slots) {
        let r = b.rect;
        match &b.face {
            Face::Spacer => {}
            Face::Text(_) | Face::Icon(_) => {
                if self.outlines || b.pressed {
                    let grey = if b.pressed { GREY_PRESSED } else { GREY_IDLE };
                    c.set_source_rgb(grey, grey, grey);
                    background(c, r);
                }
                self.draw_face(c, &b.face, r, 1.0);
            }
            Face::Slot(name) => {
                let Some(slot) = slots.get(name) else { return };
                if slot.cfg.outline {
                    c.set_source_rgb(GREY_IDLE, GREY_IDLE, GREY_IDLE);
                    background(c, r);
                }
                match &slot.content {
                    Some(content) => {
                        c.save().ok();
                        c.rectangle(r.x as f64, r.y as f64, r.w as f64, r.h as f64);
                        c.clip();
                        if c.set_source_surface(&content.surface, r.x as f64, r.y as f64).is_ok() {
                            let _ = c.paint();
                        }
                        c.restore().ok();
                    }
                    None => {
                        if let Some(face) = self.fallbacks.get(name) {
                            self.draw_face(c, face, r, FALLBACK_TEXT_GREY);
                        }
                    }
                }
                if let Some(p) = slot.pressed {
                    c.set_source_rgba(1.0, 1.0, 1.0, 0.25);
                    rounded(c, (r.x + p.x) as f64, p.y as f64, p.w as f64, p.h as f64, RADIUS);
                    let _ = c.fill();
                }
            }
        }
    }

    fn draw_face(&self, c: &Context, face: &Face, r: Rect, grey: f64) {
        match face {
            Face::Text(text) => {
                let layout = pangocairo::functions::create_layout(c);
                layout.set_font_description(Some(&self.font));
                layout.set_text(text);
                let (w, h) = layout.pixel_size();
                c.set_source_rgb(grey, grey, grey);
                c.move_to(
                    r.x as f64 + ((r.w - w) as f64 / 2.0).round(),
                    ((r.h - h) as f64 / 2.0).round(),
                );
                pangocairo::functions::show_layout(c, &layout);
            }
            Face::Icon(icon) => {
                let x = r.x as f64 + ((r.w - icon.width()) as f64 / 2.0).round();
                let y = ((r.h - icon.height()) as f64 / 2.0).round();
                if c.set_source_surface(icon, x, y).is_ok() {
                    let _ = c.paint();
                }
            }
            Face::Spacer | Face::Slot(_) => {}
        }
    }
}

/// The standard rounded button background.
fn background(c: &Context, r: Rect) {
    rounded(
        c,
        r.x as f64,
        MARGIN_Y as f64,
        r.w as f64,
        (r.h - 2 * MARGIN_Y) as f64,
        RADIUS,
    );
    let _ = c.fill();
}

fn rounded(c: &Context, x: f64, y: f64, w: f64, h: f64, r: f64) {
    let r = r.min(w / 2.0).min(h / 2.0);
    c.new_sub_path();
    c.arc(x + w - r, y + r, r, -PI / 2.0, 0.0);
    c.arc(x + w - r, y + h - r, r, 0.0, PI / 2.0);
    c.arc(x + r, y + h - r, r, PI / 2.0, PI);
    c.arc(x + r, y + r, r, PI, 1.5 * PI);
    c.close_path();
}

fn icon_face(name: &str, dirs: &[PathBuf], size: i32) -> Face {
    match load_icon(name, dirs, size) {
        Ok(surface) => Face::Icon(surface),
        Err(e) => {
            eprintln!("tb-slotsd: {e:#}; showing its name instead");
            Face::Text(name.to_string())
        }
    }
}

fn find_icon(name: &str, dirs: &[PathBuf]) -> Option<PathBuf> {
    if name.contains('/') {
        return Some(PathBuf::from(name));
    }
    dirs.iter()
        .flat_map(|d| ["svg", "png"].map(|ext| d.join(format!("{name}.{ext}"))))
        .find(|p| p.is_file())
}

fn load_icon(name: &str, dirs: &[PathBuf], size: i32) -> Result<ImageSurface> {
    let path = find_icon(name, dirs).ok_or_else(|| anyhow!("icon \"{name}\" not found"))?;
    let surface = ImageSurface::create(Format::ARgb32, size, size)?;
    {
        let c = Context::new(&surface)?;
        if path.extension().and_then(|e| e.to_str()) == Some("png") {
            let png = ImageSurface::create_from_png(&mut File::open(&path)?)?;
            c.scale(
                size as f64 / png.width().max(1) as f64,
                size as f64 / png.height().max(1) as f64,
            );
            c.set_source_surface(&png, 0.0, 0.0)?;
            c.paint()?;
        } else {
            let handle = Handle::from_file(path_str(&path)?)
                .map_err(|e| anyhow!("icon {}: {e}", path.display()))?;
            handle
                .render_document(&c, &Rectangle::new(0.0, 0.0, size as f64, size as f64))
                .map_err(|e| anyhow!("icon {}: {e}", path.display()))?;
        }
    }
    Ok(surface)
}

fn path_str(path: &Path) -> Result<&str> {
    path.to_str().ok_or_else(|| anyhow!("icon path {} is not UTF-8", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::DEFAULT_CONFIG;

    fn bar(cfg: &str) -> (Bar, Vec<(String, Placement, SlotConfig)>) {
        let cfg = Config::parse(cfg).unwrap();
        let mut bar = Bar::new(2008, 60).unwrap();
        let placements = bar.configure(&cfg);
        (bar, placements)
    }

    #[test]
    fn lays_out_and_hits_buttons() {
        let (bar, placements) = bar(
            r#"[[layer]]
               buttons = [{ text = "esc", key = "Esc" }, { slot = "agents", width = 6 }, {}, { text = "x" }]"#,
        );
        assert_eq!(placements.len(), 1);
        let (name, place, _) = &placements[0];
        assert_eq!(name, "agents");
        assert_eq!(place.rect.h, 60);
        assert_eq!(bar.hit(5.0, 30.0), Some(0));
        assert_eq!(bar.hit(place.rect.x as f64 + 1.0, 30.0), Some(1));
        // The spacer is not a target.
        let spacer = bar.button(0, 2).unwrap().rect;
        assert_eq!(bar.hit(spacer.x as f64 + 1.0, 30.0), None);
    }

    #[test]
    fn renders_default_config() {
        let (mut bar, _) = bar(DEFAULT_CONFIG);
        let dirty = bar.render(&Slots::default()).unwrap();
        assert_eq!(dirty, Rect::new(0, 0, 2008, 60));
        assert!(bar.render(&Slots::default()).is_none());
        assert!(bar.set_active_layer(1));
        assert!(bar.render(&Slots::default()).is_some());
    }
}
