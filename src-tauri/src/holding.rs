//! Whether the owner holds the dictation key: while they do, what they say is typed where the keyboard focus is;
//! otherwise it goes to Jarvis. The key is the modifiers the owner picked (`dictation_key` in the wrapper's
//! settings, `src/dictation-key.ts`), all held together; they are only read, never taken from the app in front.

use std::sync::Mutex;

use tauri::WebviewWindow;

use crate::PANEL;

/// How a modifier's state is read. Option, Command, Control and Shift by the bit of `CGEventSourceFlagsState` that
/// tells their side apart (IOLLEvent.h's `NX_DEVICE*KEYMASK`): `CGEventSourceKeyState` never reports the right-side
/// ones as held. Fn by its key code: its flag (`kCGEventFlagMaskSecondaryFn`) also goes up with the arrow keys, Page
/// Up and Down and the F keys.
#[derive(Clone, Copy)]
enum Read {
    Side(u64),
    Code,
}

/// The macOS key codes of the modifiers a dictation key may hold: Option, Command, Control and Shift on either side,
/// and Fn. Any other key would go on typing into the app in front while held.
const MODIFIERS: &[(u16, Read)] = &[
    (61, Read::Side(0x40)),
    (58, Read::Side(0x20)),
    (54, Read::Side(0x10)),
    (55, Read::Side(0x08)),
    (62, Read::Side(0x2000)),
    (59, Read::Side(0x01)),
    (60, Read::Side(0x04)),
    (56, Read::Side(0x02)),
    (63, Read::Code),
];
const MAX_KEYS: usize = 3;

fn read(code: u16) -> Option<Read> {
    MODIFIERS
        .iter()
        .find(|(modifier, _)| *modifier == code)
        .map(|&(_, read)| read)
}

static KEYS: Mutex<Vec<u16>> = Mutex::new(Vec::new());

pub(crate) fn allowed(keys: &[u16]) -> bool {
    (1..=MAX_KEYS).contains(&keys.len())
        && keys.iter().all(|&key| read(key).is_some())
        && keys
            .iter()
            .enumerate()
            .all(|(at, key)| !keys[..at].contains(key))
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn all_held(keys: &[u16], flags: u64, down: impl Fn(u16) -> bool) -> bool {
    !keys.is_empty()
        && keys.iter().all(|&key| match read(key) {
            Some(Read::Side(bit)) => flags & bit != 0,
            Some(Read::Code) => down(key),
            None => false,
        })
}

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

    use objc2_core_graphics::{CGEventSource, CGEventSourceStateID};
    use tauri::Emitter;

    use crate::shared::DICTATION_HELD;

    /// The keys as the keyboard itself holds them. The session's combined state also takes the events Jarvis posts
    /// to type what was dictated (`dictation.rs`), whose modifier flags are empty, so after the first words it read
    /// the key as let go while the owner still held it.
    const KEYBOARD: CGEventSourceStateID = CGEventSourceStateID::HIDSystemState;

    thread_local! {
        static SEEN: RefCell<Holding> = RefCell::new(Holding::default());
    }

    let keys = KEYS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    let flags = CGEventSource::flags_state(KEYBOARD);
    let held = all_held(&keys, flags.0, |key| {
        CGEventSource::key_state(KEYBOARD, key)
    });
    if let Some(now) = SEEN.with_borrow_mut(|seen| seen.step(held)) {
        let _ = app.emit_to(PANEL, DICTATION_HELD, now);
    }
}

#[cfg(test)]
mod tests {
    use super::{Holding, all_held, allowed};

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

    #[test]
    fn the_key_is_held_only_while_every_part_is_down() {
        assert!(all_held(&[59, 58], 0x01 | 0x20, |_| false));
        assert!(!all_held(&[59, 58], 0x01, |_| false));
        assert!(!all_held(&[], u64::MAX, |_| true));
    }

    #[test]
    fn a_right_side_modifier_is_told_apart_from_the_left_one() {
        assert!(all_held(&[54], COMMAND | 0x10, |_| false));
        assert!(!all_held(&[54], COMMAND | 0x08, |_| false));
        assert!(all_held(&[61], OPTION | 0x40, |_| false));
        assert!(!all_held(&[61], OPTION | 0x20, |_| false));
        assert!(all_held(&[62], 0x2000, |_| false));
    }

    #[test]
    fn fn_is_read_by_its_key_not_by_the_flag_the_arrow_keys_raise_too() {
        assert!(all_held(&[63], 0, |key| key == 63));
        assert!(!all_held(&[63], 0x80_0000, |_| false));
    }
}
