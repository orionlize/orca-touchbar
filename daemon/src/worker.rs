//! Renders client SVGs on a background thread so a slow or hostile SVG never
//! stalls keys and touches. Jobs are coalesced per slot (only the newest one
//! waits) and each slot is rendered at most `MAX_FPS` times a second.

use cairo::{Context, Format, ImageSurface};
use librsvg_rebind::{prelude::HandleExt, Handle, Rectangle};
use nix::sys::eventfd::{EfdFlags, EventFd};
use serde_json::Value;
use std::{
    collections::{BTreeMap, HashMap},
    os::fd::AsFd,
    sync::{Arc, Condvar, Mutex},
    thread,
    time::{Duration, Instant},
};

use crate::protocol::Region;

const MAX_FPS: u64 = 30;
const FRAME_INTERVAL: Duration = Duration::from_millis(1000 / MAX_FPS);

pub struct Job {
    pub slot: String,
    pub generation: u64,
    pub client: u64,
    pub request_id: Option<Value>,
    pub svg: String,
    pub width: i32,
    pub height: i32,
    pub regions: Vec<Region>,
    pub ttl: Option<Duration>,
}

pub struct Done {
    pub job: Job,
    /// Premultiplied ARGB32 pixels and their stride, or why rendering failed.
    pub result: Result<(Vec<u8>, i32), String>,
    pub elapsed: Duration,
}

#[derive(Default)]
struct Queue {
    pending: BTreeMap<String, Job>,
    last_start: HashMap<String, Instant>,
    done: Vec<Done>,
    shutdown: bool,
}

pub struct Renderer {
    shared: Arc<(Mutex<Queue>, Condvar)>,
    wake: Arc<EventFd>,
}

impl Renderer {
    pub fn start() -> std::io::Result<Renderer> {
        let wake = Arc::new(EventFd::from_flags(EfdFlags::EFD_NONBLOCK | EfdFlags::EFD_CLOEXEC)?);
        let shared = Arc::new((Mutex::new(Queue::default()), Condvar::new()));
        let (s, w) = (shared.clone(), wake.clone());
        thread::Builder::new()
            .name("svg-render".into())
            .spawn(move || run(s, w))?;
        Ok(Renderer { shared, wake })
    }

    /// The fd that becomes readable when finished jobs are waiting.
    pub fn fd(&self) -> impl AsFd + '_ {
        self.wake.as_fd()
    }

    /// Queues a job; returns the job it replaced, if one was still waiting.
    pub fn submit(&self, job: Job) -> Option<Job> {
        let (lock, cv) = &*self.shared;
        let old = lock.lock().unwrap().pending.insert(job.slot.clone(), job);
        cv.notify_one();
        old
    }

    /// Drops any waiting job for `slot` (for example after it was cleared).
    pub fn cancel(&self, slot: &str) -> Option<Job> {
        self.shared.0.lock().unwrap().pending.remove(slot)
    }

    pub fn take_done(&self) -> Vec<Done> {
        let _ = self.wake.read();
        std::mem::take(&mut self.shared.0.lock().unwrap().done)
    }
}

impl Drop for Renderer {
    fn drop(&mut self) {
        let (lock, cv) = &*self.shared;
        lock.lock().unwrap().shutdown = true;
        cv.notify_all();
    }
}

fn run(shared: Arc<(Mutex<Queue>, Condvar)>, wake: Arc<EventFd>) {
    let (lock, cv) = &*shared;
    loop {
        let job = {
            let mut q = lock.lock().unwrap();
            loop {
                if q.shutdown {
                    return;
                }
                let now = Instant::now();
                // The waiting slot that may render soonest.
                let next = q
                    .pending
                    .keys()
                    .map(|slot| {
                        let ready = q
                            .last_start
                            .get(slot)
                            .map_or(now, |t| (*t + FRAME_INTERVAL).max(now));
                        (ready, slot.clone())
                    })
                    .min();
                match next {
                    None => q = cv.wait(q).unwrap(),
                    Some((ready, _)) if ready > now => {
                        q = cv.wait_timeout(q, ready - now).unwrap().0;
                    }
                    Some((_, slot)) => {
                        q.last_start.insert(slot.clone(), now);
                        break q.pending.remove(&slot).unwrap();
                    }
                }
            }
        };
        let start = Instant::now();
        let result = render_svg(&job.svg, job.width, job.height);
        let done = Done { job, result, elapsed: start.elapsed() };
        lock.lock().unwrap().done.push(done);
        let _ = wake.write(1);
    }
}

/// Renders an SVG document scaled into a `width` x `height` surface. The
/// document is loaded from memory with no base location, so librsvg refuses
/// every external reference; only `data:` URLs work.
pub fn render_svg(svg: &str, width: i32, height: i32) -> Result<(Vec<u8>, i32), String> {
    let handle = Handle::from_data(svg.as_bytes()).map_err(|e| e.to_string())?;
    let mut surface =
        ImageSurface::create(Format::ARgb32, width, height).map_err(|e| e.to_string())?;
    {
        let c = Context::new(&surface).map_err(|e| e.to_string())?;
        let viewport = Rectangle::new(0.0, 0.0, width as f64, height as f64);
        handle
            .render_document(&c, &viewport)
            .map_err(|e| e.to_string())?;
    }
    surface.flush();
    let stride = surface.stride();
    let data = surface.data().map_err(|e| e.to_string())?.to_vec();
    Ok((data, stride))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_colours() {
        let svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="10" height="4">
            <rect width="5" height="4" fill="#ff0000"/><rect x="5" width="5" height="4" fill="#0000ff"/></svg>"##;
        let (data, stride) = render_svg(svg, 10, 4).unwrap();
        let px = |x: usize| {
            let o = x * 4;
            u32::from_ne_bytes([data[o], data[o + 1], data[o + 2], data[o + 3]])
        };
        assert_eq!(stride, 40);
        assert_eq!(px(1), 0xffff0000);
        assert_eq!(px(8), 0xff0000ff);
    }

    #[test]
    fn rejects_garbage_and_external_files() {
        assert!(render_svg("<not svg", 10, 10).is_err());
        // A file reference must not be loaded; rendering succeeds with nothing drawn.
        let svg = r#"<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="10" height="10">
            <image width="10" height="10" xlink:href="file:///usr/share/tiny-dfr/search.svg"/></svg>"#;
        let (data, _) = render_svg(svg, 10, 10).unwrap();
        assert!(data.iter().all(|b| *b == 0));
    }

    #[test]
    fn coalesces_and_reports() {
        let r = Renderer::start().unwrap();
        let job = |g: u64| Job {
            slot: "s".into(),
            generation: g,
            client: 1,
            request_id: None,
            svg: r#"<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>"#.into(),
            width: 4,
            height: 4,
            regions: vec![],
            ttl: None,
        };
        r.submit(job(1));
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut got = Vec::new();
        while got.is_empty() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(5));
            got = r.take_done();
        }
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].job.generation, 1);
        assert!(got[0].result.is_ok());
        // The second render of the slot waits for the frame interval, so a
        // third submission replaces the second while it waits.
        assert!(r.submit(job(2)).is_none());
        assert_eq!(r.submit(job(3)).map(|j| j.generation), Some(2));
    }
}
