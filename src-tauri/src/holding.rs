//! Whether the owner holds the dictation key: while they do, what they say is typed where the keyboard focus is;
//! otherwise it goes to Jarvis. The key is the modifiers the owner picked (`dictation_key` in the wrapper's
//! settings, `src/dictation-key.ts`), all held together; they are only read, never taken from the app in front.

use std::sync::Mutex;

use tauri::WebviewWindow;

use crate::PANEL;

/// How a modifier's state is read: the bit of `CGEventSourceFlagsState` that tells its side apart (IOLLEvent.h's
/// `NX_DEVICE*KEYMASK`), or for Fn its own flag. `CGEventSourceKeyState` never reports the right-side modifiers as
/// held, so no modifier is read by its key code.
#[derive(Clone, Copy)]
struct Modifier {
    code: u16,
    flag: u64,
}

/// The macOS key codes of the modifiers a dictation key may hold: Option, Command, Control and Shift on either side,
/// and Fn. Any other key would go on typing into the app in front while held.
const MODIFIERS: &[Modifier] = &[
    Modifier {
        code: 61,
        flag: 0x40,
    },
    Modifier {
        code: 58,
        flag: 0x20,
    },
    Modifier {
        code: 54,
        flag: 0x10,
    },
    Modifier {
        code: 55,
        flag: 0x08,
    },
    Modifier {
        code: 62,
        flag: 0x2000,
    },
    Modifier {
        code: 59,
        flag: 0x01,
    },
    Modifier {
        code: 60,
        flag: 0x04,
    },
    Modifier {
        code: 56,
        flag: 0x02,
    },
    Modifier {
        code: 63,
        flag: 0x80_0000,
    },
];
const MAX_KEYS: usize = 3;

fn modifier(code: u16) -> Option<Modifier> {
    MODIFIERS
        .iter()
        .copied()
        .find(|modifier| modifier.code == code)
}

static KEYS: Mutex<Vec<u16>> = Mutex::new(Vec::new());

pub(crate) fn allowed(keys: &[u16]) -> bool {
    (1..=MAX_KEYS).contains(&keys.len())
        && keys.iter().all(|&key| modifier(key).is_some())
        && keys
            .iter()
            .enumerate()
            .all(|(at, key)| !keys[..at].contains(key))
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn all_held(keys: &[u16], flags: u64) -> bool {
    !keys.is_empty()
        && keys
            .iter()
            .all(|&key| modifier(key).is_some_and(|modifier| flags & modifier.flag != 0))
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

    thread_local! {
        static SEEN: RefCell<Holding> = RefCell::new(Holding::default());
    }

    let keys = KEYS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    let flags = CGEventSource::flags_state(CGEventSourceStateID::CombinedSessionState);
    let held = all_held(&keys, flags.0);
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
        assert!(all_held(&[59, 58], 0x01 | 0x20));
        assert!(!all_held(&[59, 58], 0x01));
        assert!(!all_held(&[], u64::MAX));
    }

    #[test]
    fn a_right_side_modifier_is_told_apart_from_the_left_one() {
        assert!(all_held(&[54], COMMAND | 0x10));
        assert!(!all_held(&[54], COMMAND | 0x08));
        assert!(all_held(&[61], OPTION | 0x40));
        assert!(!all_held(&[61], OPTION | 0x20));
        assert!(all_held(&[62], 0x2000));
        assert!(all_held(&[63], 0x80_0000));
    }
}
