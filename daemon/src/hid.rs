//! Touches and the Fn key come in through libinput; key presses go out through uinput.

use anyhow::{anyhow, Context, Result};
use input::{Libinput, LibinputInterface};
use input_linux::{
    sys::{input_event, BUS_VIRTUAL},
    uinput::UInputHandle,
    EventKind, EventTime, InputId, Key, KeyEvent, KeyState, SynchronizeEvent,
};
use libc::{O_ACCMODE, O_RDONLY, O_RDWR, O_WRONLY};
use std::{
    fs::{File, OpenOptions},
    os::{fd::OwnedFd, unix::fs::OpenOptionsExt},
    path::Path,
};

/// Linux key code of the Fn key.
pub const KEY_FN: u32 = 0x1d0;

struct Opener;

impl LibinputInterface for Opener {
    fn open_restricted(&mut self, path: &Path, flags: i32) -> Result<OwnedFd, i32> {
        let mode = flags & O_ACCMODE;
        OpenOptions::new()
            .custom_flags(flags)
            .read(mode == O_RDONLY || mode == O_RDWR)
            .write(mode == O_WRONLY || mode == O_RDWR)
            .open(path)
            .map(Into::into)
            .map_err(|e| e.raw_os_error().unwrap_or(libc::EIO))
    }

    fn close_restricted(&mut self, fd: OwnedFd) {
        drop(File::from(fd));
    }
}

/// A libinput context for one udev seat. The Touch Bar's digitizer sits on
/// "seat-touchbar" (assigned by udev rules); keyboards are on "seat0".
pub fn seat(name: &str) -> Result<Libinput> {
    let mut li = Libinput::new_with_udev(Opener);
    li.udev_assign_seat(name)
        .map_err(|_| anyhow!("cannot attach libinput to {name}"))?;
    Ok(li)
}

/// Where the keys of tapped buttons go.
pub enum Keys {
    Uinput(UInputHandle<File>),
    /// Headless mode: print instead of typing.
    Log,
}

impl Keys {
    pub fn uinput() -> Result<Keys> {
        let file = OpenOptions::new()
            .write(true)
            .custom_flags(libc::O_NONBLOCK)
            .open("/dev/uinput")
            .context("opening /dev/uinput")?;
        let handle = UInputHandle::new(file);
        handle.set_evbit(EventKind::Key)?;
        // Keyboard keys only: mouse or gamepad buttons would make udev and
        // games treat the device as a mouse or joystick.
        for key in Key::iter().filter(|k| k.is_key() && *k != Key::Reserved) {
            handle.set_keybit(key)?;
        }
        let id = InputId { bustype: BUS_VIRTUAL, vendor: 0, product: 0, version: 1 };
        handle.create(&id, b"tb-slots virtual keyboard", 0, &[])?;
        Ok(Keys::Uinput(handle))
    }

    /// Presses keys in order, or releases them in reverse order.
    pub fn send(&self, keys: &[Key], pressed: bool) {
        if keys.is_empty() {
            return;
        }
        match self {
            Keys::Log => {
                eprintln!("tb-slotsd: keys {keys:?} {}", if pressed { "down" } else { "up" });
            }
            Keys::Uinput(handle) => {
                let t = EventTime::new(0, 0);
                let state = if pressed { KeyState::PRESSED } else { KeyState::RELEASED };
                let mut events: Vec<input_event> = Vec::with_capacity(keys.len() + 1);
                let mut push = |k: &Key| events.push(*KeyEvent::new(t, *k, state).as_event().as_raw());
                if pressed {
                    keys.iter().for_each(&mut push);
                } else {
                    keys.iter().rev().for_each(&mut push);
                }
                events.push(*SynchronizeEvent::report(t).as_event().as_raw());
                if let Err(e) = handle.write(&events) {
                    eprintln!("tb-slotsd: sending keys {keys:?}: {e}");
                }
            }
        }
    }
}
