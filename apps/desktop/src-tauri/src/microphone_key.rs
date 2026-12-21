use tauri::plugin::TauriPlugin;
use tauri::{AppHandle, Emitter, Wry};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

use crate::shared::{MICROPHONE_KEY, MICROPHONE_KEY_PRESSED, PANEL};

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn plugin() -> TauriPlugin<Wry> {
    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, _shortcut, event| {
            if event.state == ShortcutState::Pressed {
                let _ = app.emit_to(PANEL, MICROPHONE_KEY_PRESSED, ());
            }
        })
        .build()
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn hold(app: &AppHandle) {
    if let Err(error) = app.global_shortcut().register(MICROPHONE_KEY) {
        eprintln!("[navie] could not hold {MICROPHONE_KEY} for the microphone: {error}");
    }
}

#[cfg(test)]
mod tests {
    use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut};

    use crate::shared::MICROPHONE_KEY;

    #[test]
    fn the_microphone_key_is_control_option_m() {
        let shortcut: Shortcut = MICROPHONE_KEY.parse().expect("a shortcut");
        assert_eq!(
            shortcut,
            Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyM)
        );
    }
}
