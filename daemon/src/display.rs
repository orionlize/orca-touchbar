//! Getting the landscape canvas onto the screen: the real panel through DRM,
//! or PNG files for headless testing.

use anyhow::{anyhow, bail, Context as _, Result};
use cairo::{Context, Format, ImageSurface, Operator};
use drm::{
    buffer::{Buffer, DrmFourcc},
    control::{
        atomic::AtomicModeReq, connector, dumbbuffer::DumbBuffer, framebuffer, property,
        AtomicCommitFlags, ClipRect, Device as ControlDevice, ResourceHandle,
    },
    ClientCapability, Device,
};
use std::{
    f64::consts::FRAC_PI_2,
    fs::{self, File, OpenOptions},
    os::fd::{AsFd, BorrowedFd},
    path::{Path, PathBuf},
};

use crate::layout::Rect;

pub trait Display {
    /// Size of the landscape canvas: (along the bar, across it).
    fn size(&self) -> (i32, i32);
    /// Shows the `dirty` part of `frame`.
    fn present(&mut self, frame: &ImageSurface, dirty: Rect) -> Result<()>;
}

struct Card(File);

impl AsFd for Card {
    fn as_fd(&self) -> BorrowedFd<'_> {
        self.0.as_fd()
    }
}
impl Device for Card {}
impl ControlDevice for Card {}

/// The Touch Bar panel. It is portrait (60 wide, 2008 tall), so the canvas is
/// rotated a quarter turn on the way in: canvas x becomes the panel row and
/// canvas y becomes column `panel_w - y`.
pub struct DrmDisplay {
    card: Card,
    db: DumbBuffer,
    fb: framebuffer::Handle,
    panel_w: i32,
    panel_h: i32,
    staging: ImageSurface,
}

impl DrmDisplay {
    pub fn open() -> Result<DrmDisplay> {
        let mut errors = Vec::new();
        let mut cards: Vec<PathBuf> = fs::read_dir("/dev/dri")?
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("card")))
            .collect();
        cards.sort();
        for path in cards {
            match DrmDisplay::open_card(&path) {
                Ok(d) => {
                    eprintln!(
                        "tb-slotsd: Touch Bar on {} ({}x{})",
                        path.display(),
                        d.panel_w,
                        d.panel_h
                    );
                    return Ok(d);
                }
                Err(e) => errors.push(format!("{}: {e:#}", path.display())),
            }
        }
        bail!("no Touch Bar display found: {}", errors.join("; "))
    }

    fn open_card(path: &Path) -> Result<DrmDisplay> {
        let card = Card(OpenOptions::new().read(true).write(true).open(path)?);
        card.set_client_capability(ClientCapability::UniversalPlanes, true)?;
        card.set_client_capability(ClientCapability::Atomic, true)?;
        let res = card.resource_handles()?;
        // The Touch Bar is the only connected panel that is far taller than wide.
        let (conn, mode) = res
            .connectors()
            .iter()
            .filter_map(|h| card.get_connector(*h, true).ok())
            .filter(|c| c.state() == connector::State::Connected)
            .find_map(|c| {
                let mode = *c.modes().first()?;
                let (w, h) = mode.size();
                (w > 0 && h / w >= 20).then_some((c.handle(), mode))
            })
            .ok_or_else(|| anyhow!("no tall, thin panel connected"))?;
        card.acquire_master_lock()
            .context("taking control of the panel (is another Touch Bar daemon running?)")?;
        let crtc = *res.crtcs().first().ok_or_else(|| anyhow!("no CRTC"))?;
        let plane = *card.plane_handles()?.first().ok_or_else(|| anyhow!("no plane"))?;

        let (pw, ph) = mode.size();
        let buf_w = (pw as u32 + 15) & !15;
        let db = card.create_dumb_buffer((buf_w, ph as u32), DrmFourcc::Xrgb8888, 32)?;
        let fb = card.add_framebuffer(&db, 24, 32)?;

        let blob = card.create_property_blob(&mode)?;
        let mut req = AtomicModeReq::new();
        add(&card, &mut req, conn, "CRTC_ID", property::Value::CRTC(Some(crtc)))?;
        add(&card, &mut req, crtc, "MODE_ID", blob)?;
        add(&card, &mut req, crtc, "ACTIVE", property::Value::Boolean(true))?;
        add(&card, &mut req, plane, "FB_ID", property::Value::Framebuffer(Some(fb)))?;
        add(&card, &mut req, plane, "CRTC_ID", property::Value::CRTC(Some(crtc)))?;
        add(&card, &mut req, plane, "SRC_X", property::Value::UnsignedRange(0))?;
        add(&card, &mut req, plane, "SRC_Y", property::Value::UnsignedRange(0))?;
        add(&card, &mut req, plane, "SRC_W", property::Value::UnsignedRange((pw as u64) << 16))?;
        add(&card, &mut req, plane, "SRC_H", property::Value::UnsignedRange((ph as u64) << 16))?;
        add(&card, &mut req, plane, "CRTC_X", property::Value::SignedRange(0))?;
        add(&card, &mut req, plane, "CRTC_Y", property::Value::SignedRange(0))?;
        add(&card, &mut req, plane, "CRTC_W", property::Value::UnsignedRange(pw as u64))?;
        add(&card, &mut req, plane, "CRTC_H", property::Value::UnsignedRange(ph as u64))?;
        card.atomic_commit(AtomicCommitFlags::ALLOW_MODESET, req)?;

        let staging = ImageSurface::create(Format::ARgb32, buf_w as i32, ph as i32)?;
        let mut d = DrmDisplay {
            card,
            db,
            fb,
            panel_w: pw as i32,
            panel_h: ph as i32,
            staging,
        };
        // Start from black rather than whatever the buffer held.
        let black = ImageSurface::create(Format::ARgb32, ph as i32, pw as i32)?;
        d.present(&black, Rect::new(0, 0, ph as i32, pw as i32))?;
        Ok(d)
    }
}

fn add<T: ResourceHandle>(
    card: &Card,
    req: &mut AtomicModeReq,
    obj: T,
    name: &str,
    value: property::Value,
) -> Result<()> {
    let props = card.get_properties(obj)?;
    let (ids, _) = props.as_props_and_values();
    for id in ids {
        if card.get_property(*id)?.name().to_str() == Ok(name) {
            req.add_property(obj, *id, value);
            return Ok(());
        }
    }
    bail!("DRM property {name} not found")
}

impl Display for DrmDisplay {
    fn size(&self) -> (i32, i32) {
        (self.panel_h, self.panel_w)
    }

    fn present(&mut self, frame: &ImageSurface, dirty: Rect) -> Result<()> {
        let d = dirty.intersect(&Rect::new(0, 0, self.panel_h, self.panel_w));
        if d.is_empty() {
            return Ok(());
        }
        {
            let c = Context::new(&self.staging)?;
            c.translate(self.panel_w as f64, 0.0);
            c.rotate(FRAC_PI_2);
            c.rectangle(d.x as f64, d.y as f64, d.w as f64, d.h as f64);
            c.clip();
            c.set_operator(Operator::Source);
            c.set_source_surface(frame, 0.0, 0.0)?;
            c.paint()?;
        }
        self.staging.flush();
        let stride = self.staging.stride() as usize;
        let pitch = self.db.pitch() as usize;
        let row_bytes = stride.min(pitch);
        let data = self.staging.data()?;
        let mut map = self.card.map_dumb_buffer(&mut self.db)?;
        let out = map.as_mut();
        // Canvas columns x..x+w are panel rows x..x+w.
        for row in d.x as usize..(d.x + d.w) as usize {
            out[row * pitch..row * pitch + row_bytes]
                .copy_from_slice(&data[row * stride..row * stride + row_bytes]);
        }
        drop(map);
        let clip = ClipRect::new(
            (self.panel_w - (d.y + d.h)) as u16,
            d.x as u16,
            (self.panel_w - d.y) as u16,
            (d.x + d.w) as u16,
        );
        // Not every driver needs (or implements) dirty rectangles.
        let _ = self.card.dirty_framebuffer(self.fb, &[clip]);
        Ok(())
    }
}

/// Writes every frame to `<dir>/frame.png` so tests can look at it.
pub struct HeadlessDisplay {
    width: i32,
    height: i32,
    dir: PathBuf,
    pub frames: u64,
}

impl HeadlessDisplay {
    pub fn new(dir: &Path, width: i32, height: i32) -> Result<HeadlessDisplay> {
        fs::create_dir_all(dir)?;
        Ok(HeadlessDisplay { width, height, dir: dir.to_path_buf(), frames: 0 })
    }
}

impl Display for HeadlessDisplay {
    fn size(&self) -> (i32, i32) {
        (self.width, self.height)
    }

    fn present(&mut self, frame: &ImageSurface, _dirty: Rect) -> Result<()> {
        let tmp = self.dir.join("frame.png.tmp");
        frame.write_to_png(&mut File::create(&tmp)?)?;
        fs::rename(&tmp, self.dir.join("frame.png"))?;
        self.frames += 1;
        Ok(())
    }
}
