//! Whether the owner holds the dictation key: while they do, what they say is typed where the keyboard focus is;
//! otherwise it goes to Jarvis. The key is the modifiers the owner picked (`dictation_key` in the wrapper's
//! settings, `src/dictation-key.ts`), all held together; they are only read, never taken from the app in front.

use std::sync::Mutex;

use tauri::WebviewWindow;

use crate::PANEL;

/// The modifiers a dictation key may hold, by macOS key code, each with the bit of the event flags that is set while
/// that one key is down: Option, Command, Control and Shift on either side (IOLLEvent.h's `NX_DEVICE*KEYMASK`, which
/// tells the sides apart) and Fn (`kCGEventFlagMaskSecondaryFn`). Any other key would go on typing into the app in
/// front while held.
const MODIFIERS: &[(u16, u64)] = &[
    (61, 0x40),
    (58, 0x20),
    (54, 0x10),
    (55, 0x08),
    (62, 0x2000),
    (59, 0x01),
    (60, 0x04),
    (56, 0x02),
    (63, 0x80_0000),
];
const MAX_KEYS: usize = 3;

fn slot(code: u16) -> Option<usize> {
    MODIFIERS.iter().position(|&(modifier, _)| modifier == code)
}

static KEYS: Mutex<Vec<u16>> = Mutex::new(Vec::new());

pub(crate) fn allowed(keys: &[u16]) -> bool {
    (1..=MAX_KEYS).contains(&keys.len())
        && keys.iter().all(|&key| slot(key).is_some())
        && keys
            .iter()
            .enumerate()
            .all(|(at, key)| !keys[..at].contains(key))
}

/// The modifiers down now, one bit per entry of `MODIFIERS`, kept from the keyboard's own modifier changes (a
/// `flagsChanged` event names the key that changed). The state macOS keeps (`CGEventSourceFlagsState`,
/// `CGEventSourceKeyState`, in every state table) also takes the key events Jarvis posts to type what was dictated
/// (`dictation.rs`), whose flags are empty, so read from there the key let go after the first words while the owner
/// still held it. A key's own change is also the only thing that moves Fn: its flag goes up with the arrow keys, Page
/// Up and Down and the F keys too.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct Pressed(u16);

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
impl Pressed {
    pub(crate) fn changed(self, code: u16, flags: u64) -> Self {
        match slot(code) {
            Some(at) if flags & MODIFIERS[at].1 != 0 => Self(self.0 | 1 << at),
            Some(at) => Self(self.0 & !(1 << at)),
            None => self,
        }
    }

    pub(crate) fn holds(self, keys: &[u16]) -> bool {
        !keys.is_empty()
            && keys
                .iter()
                .all(|&key| slot(key).is_some_and(|at| self.0 & 1 << at != 0))
    }
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
static PRESSED: std::sync::atomic::AtomicU16 = std::sync::atomic::AtomicU16::new(0);

#[tauri::command]
pub fn dictation_key_set(window: WebviewWindow, keys: Vec<u16>) -> Result<(), String> {
    if window.label() != PANEL {
        return Err("only the panel sets the dictation key".into());
    }
    if !allowed(&keys) {
        return Err(format!(
            "a dictation key holds 1 to {MAX_KEYS} different modifier keys"
        ));
    }
    *KEYS.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = keys;
    Ok(())
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Default)]
pub(crate) struct Holding {
    now: bool,
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
impl Holding {
    pub(crate) fn step(&mut self, held: bool) -> Option<bool> {
        (held != self.now).then(|| {
            self.now = held;
            held
        })
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn look(app: &tauri::AppHandle) {
    use std::cell::RefCell;
    use std::sync::atomic::Ordering;

    use tauri::Emitter;

    use crate::shared::DICTATION_HELD;

    thread_local! {
        static SEEN: RefCell<Holding> = RefCell::new(Holding::default());
    }

    let keys = KEYS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    let held = Pressed(PRESSED.load(Ordering::Relaxed)).holds(&keys);
    if let Some(now) = SEEN.with_borrow_mut(|seen| seen.step(held)) {
        let _ = app.emit_to(PANEL, DICTATION_HELD, now);
    }
}

/// Follows the keyboard's modifier changes on a thread of its own, through an event tap that takes only
/// `flagsChanged` and passes each on as it came. The tap needs Accessibility, which dictation needs anyway; until it
/// is granted, it is tried again every few seconds.
#[cfg(target_os = "macos")]
pub(crate) fn listen() {
    use std::cell::OnceCell;
    use std::ffi::c_void;
    use std::ptr::NonNull;
    use std::sync::atomic::Ordering;

    use objc2_core_foundation::{CFMachPort, CFRetained, CFRunLoop, kCFRunLoopCommonModes};
    use objc2_core_graphics::{
        CGEvent, CGEventField, CGEventTapLocation, CGEventTapOptions, CGEventTapPlacement,
        CGEventTapProxy, CGEventType,
    };

    const RETRY: std::time::Duration = std::time::Duration::from_secs(3);

    thread_local! {
        static TAP: OnceCell<CFRetained<CFMachPort>> = const { OnceCell::new() };
    }

    unsafe extern "C-unwind" fn changed(
        _proxy: CGEventTapProxy,
        kind: CGEventType,
        event: NonNull<CGEvent>,
        _info: *mut c_void,
    ) -> *mut CGEvent {
        if kind == CGEventType::TapDisabledByTimeout || kind == CGEventType::TapDisabledByUserInput
        {
            TAP.with(|tap| {
                if let Some(tap) = tap.get() {
                    CGEvent::tap_enable(tap, true);
                }
            });
        } else if kind == CGEventType::FlagsChanged {
            let seen = unsafe { event.as_ref() };
            let code = CGEvent::integer_value_field(Some(seen), CGEventField::KeyboardEventKeycode);
            let flags = CGEvent::flags(Some(seen)).0;
            let now = Pressed(PRESSED.load(Ordering::Relaxed)).changed(code as u16, flags);
            PRESSED.store(now.0, Ordering::Relaxed);
        }
        event.as_ptr()
    }

    std::thread::spawn(|| {
        let tap = loop {
            let made = unsafe {
                CGEvent::tap_create(
                    CGEventTapLocation::SessionEventTap,
                    CGEventTapPlacement::HeadInsertEventTap,
                    CGEventTapOptions::Default,
                    1 << CGEventType::FlagsChanged.0,
                    Some(changed),
                    std::ptr::null_mut(),
                )
            };
            match made {
                Some(tap) => break tap,
                None => std::thread::sleep(RETRY),
            }
        };
        let Some(source) = CFMachPort::new_run_loop_source(None, Some(&tap), 0) else {
            eprintln!("[jarvis] dictation: cannot follow the modifier keys");
            return;
        };
        let Some(run_loop) = CFRunLoop::current() else {
            return;
        };
        run_loop.add_source(Some(&source), unsafe { kCFRunLoopCommonModes });
        TAP.with(|kept| {
            let _ = kept.set(tap);
        });
        CFRunLoop::run();
    });
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn listen() {}

#[cfg(test)]
mod tests {
    use super::{Holding, Pressed, allowed};

    #[test]
    fn tells_only_when_the_key_goes_down_or_up() {
        let mut holding = Holding::default();
        assert_eq!(holding.step(false), None);
        assert_eq!(holding.step(true), Some(true));
        assert_eq!(holding.step(true), None);
        assert_eq!(holding.step(false), Some(false));
    }

    #[test]
    fn a_dictation_key_is_one_to_three_different_modifiers() {
        assert!(allowed(&[61]));
        assert!(allowed(&[59, 58]));
        assert!(!allowed(&[]));
        assert!(!allowed(&[61, 61]));
        assert!(!allowed(&[61, 58, 59, 55]));
        assert!(!allowed(&[49]));
    }

    const COMMAND: u64 = 0x10_0000;
    const OPTION: u64 = 0x08_0000;
    const CONTROL: u64 = 0x04_0000;
    const FN: u64 = 0x80_0000;

    #[test]
    fn the_key_is_held_only_while_every_part_is_down() {
        let control = Pressed::default().changed(59, CONTROL | 0x01);
        let both = control.changed(58, CONTROL | 0x01 | OPTION | 0x20);
        assert!(both.holds(&[59, 58]));
        assert!(!control.holds(&[59, 58]));
        assert!(!both.changed(59, OPTION | 0x20).holds(&[59, 58]));
        assert!(!both.holds(&[]));
    }

    #[test]
    fn a_right_side_modifier_is_told_apart_from_the_left_one() {
        let right = Pressed::default().changed(54, COMMAND | 0x10);
        assert!(right.holds(&[54]));
        assert!(!right.holds(&[55]));
        let left = Pressed::default().changed(55, COMMAND | 0x08);
        assert!(!left.holds(&[54]));
        assert!(Pressed::default().changed(61, OPTION | 0x40).holds(&[61]));
        assert!(!Pressed::default().changed(61, OPTION | 0x20).holds(&[61]));
        assert!(
            Pressed::default()
                .changed(62, CONTROL | 0x2000)
                .holds(&[62])
        );
    }

    #[test]
    fn letting_go_of_one_side_keeps_the_other_held() {
        let both = Pressed::default()
            .changed(55, COMMAND | 0x08)
            .changed(54, COMMAND | 0x08 | 0x10);
        let right = both.changed(55, COMMAND | 0x10);
        assert!(right.holds(&[54]));
        assert!(!right.holds(&[55]));
        assert!(!right.changed(54, 0).holds(&[54]));
    }

    #[test]
    fn only_a_modifier_change_moves_the_held_keys() {
        let fn_down = Pressed::default().changed(63, FN);
        assert!(fn_down.holds(&[63]));
        assert!(!fn_down.changed(63, 0).holds(&[63]));
        assert_eq!(Pressed::default().changed(126, FN), Pressed::default());
        let right = Pressed::default().changed(54, COMMAND | 0x10);
        assert_eq!(right.changed(0, 0), right);
    }
}
