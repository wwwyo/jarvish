//! Whether the owner holds the dictation key: while they do, what they say is typed where the keyboard focus is;
//! otherwise it goes to Jarvis. The key is the modifiers the owner picked (`dictation_key` in the wrapper's
//! settings, `src/dictation-key.ts`), all held together; they are only read, never taken from the app in front.

use std::sync::Mutex;

use tauri::WebviewWindow;

use crate::PANEL;

/// The macOS key codes of the modifiers a dictation key may hold: Option, Command, Control and Shift on either side,
/// and Fn. Any other key would go on typing into the app in front while held.
const MODIFIERS: &[u16] = &[61, 58, 54, 55, 62, 59, 60, 56, 63];
const MAX_KEYS: usize = 3;

static KEYS: Mutex<Vec<u16>> = Mutex::new(Vec::new());

pub(crate) fn allowed(keys: &[u16]) -> bool {
    (1..=MAX_KEYS).contains(&keys.len())
        && keys.iter().all(|key| MODIFIERS.contains(key))
        && keys
            .iter()
            .enumerate()
            .all(|(at, key)| !keys[..at].contains(key))
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn all_held(keys: &[u16], held: impl Fn(u16) -> bool) -> bool {
    !keys.is_empty() && keys.iter().all(|&key| held(key))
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
    let held = all_held(&keys, |key| {
        CGEventSource::key_state(CGEventSourceStateID::CombinedSessionState, key)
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

    #[test]
    fn the_key_is_held_only_while_every_part_is_down() {
        assert!(all_held(&[59, 58], |key| key == 59 || key == 58));
        assert!(!all_held(&[59, 58], |key| key == 59));
        assert!(!all_held(&[], |_| true));
    }
}
