//! The text the owner has selected in the window they pointed at, read through the Accessibility API for
//! `get_pointer`, with no key sent and the clipboard untouched. Never Navie's own text or a password field's.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use serde::Deserialize;
use tauri::WebviewWindow;

use crate::PANEL;

const SECURE: &str = "AXSecureTextField";
pub const MAX_SELECTED_CHARACTERS: usize = 12_000;
/// Accessibility and Cua Driver may round a window's frame apart by a point.
const SAME_WINDOW_POINTS: f64 = 1.0;

/// A window's frame in points, counted down from the top-left of the main display, as Accessibility and Cua Driver
/// both give it.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct WindowBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl WindowBounds {
    fn same(self, other: Self) -> bool {
        [
            (self.x, other.x),
            (self.y, other.y),
            (self.width, other.width),
            (self.height, other.height),
        ]
        .iter()
        .all(|(a, b)| (a - b).abs() <= SAME_WINDOW_POINTS)
    }
}

/// The selected text of an app's focused element and the frame of the window that holds it.
pub struct Selected {
    pub text: String,
    pub window: Option<WindowBounds>,
}

fn within_units(text: &str, max: usize) -> &str {
    let mut used = 0;
    for (at, character) in text.char_indices() {
        used += character.len_utf16();
        if used > max {
            return &text[..at];
        }
    }
    text
}

/// The selection only when it is in the window `window`: an app's focused element may sit in another of its windows.
fn selected_of(
    pid: i32,
    own: u32,
    window: WindowBounds,
    selected: impl FnOnce() -> Option<Selected>,
) -> Option<String> {
    if pid <= 0 || u32::try_from(pid).is_ok_and(|pid| pid == own) {
        return None;
    }
    selected()
        .filter(|selected| selected.window.is_some_and(|held| held.same(window)))
        .map(|selected| selected.text)
        .filter(|text| !text.trim().is_empty())
        .map(|text| within_units(&text, MAX_SELECTED_CHARACTERS).to_owned())
}

fn from_panel(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == PANEL {
        Ok(())
    } else {
        Err("only the panel reads the selection".into())
    }
}

/// The text selected in the element that has the focus in the app `pid`, when that element is in the window at
/// `bounds`, read through Accessibility with no key sent and the clipboard untouched. Never Navie's own text or a
/// password field's.
#[tauri::command]
pub async fn selected_text(
    window: WebviewWindow,
    pid: i32,
    bounds: WindowBounds,
) -> Result<Option<String>, String> {
    from_panel(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        selected_of(pid, std::process::id(), bounds, || mac::selected(pid))
    })
    .await
    .map_err(|error| error.to_string())
}

#[cfg(target_os = "macos")]
mod mac {
    use std::collections::HashSet;
    use std::ptr::NonNull;
    use std::sync::Mutex;

    use objc2_application_services::{
        AXError, AXIsProcessTrusted, AXUIElement, AXValue, AXValueType,
    };
    use objc2_core_foundation::{CFBoolean, CFRetained, CFString, CFType, CGPoint, CGSize};

    use super::{SECURE, Selected, WindowBounds};

    const TIMEOUT_SECONDS: f32 = 0.3;

    static OPENED: Mutex<Option<HashSet<i32>>> = Mutex::new(None);

    fn application(pid: i32) -> CFRetained<AXUIElement> {
        let element = unsafe { AXUIElement::new_application(pid) };
        unsafe { element.set_messaging_timeout(TIMEOUT_SECONDS) };
        element
    }

    fn attribute(element: &AXUIElement, name: &str) -> Option<CFRetained<CFType>> {
        let name = CFString::from_str(name);
        let mut value: *const CFType = std::ptr::null();
        let error = unsafe { element.copy_attribute_value(&name, NonNull::from(&mut value)) };
        let value = NonNull::new(value.cast_mut())?;
        let value = unsafe { CFRetained::from_raw(value) };
        (error == AXError::Success).then_some(value)
    }

    fn text(element: &AXUIElement, name: &str) -> Option<String> {
        attribute(element, name)?
            .downcast_ref::<CFString>()
            .map(|text| text.to_string())
    }

    fn focused_element(app: &AXUIElement) -> Option<CFRetained<AXUIElement>> {
        attribute(app, "AXFocusedUIElement")?
            .downcast::<AXUIElement>()
            .ok()
    }

    /// Chromium and Electron keep their page's accessibility off until asked, and until then report the page's view, not
    /// the field in it, as the focused element; this asks once per app, whatever the focus is.
    fn open_web_accessibility(pid: i32, app: &AXUIElement) {
        let mut opened = OPENED
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !opened.get_or_insert_with(HashSet::new).insert(pid) {
            return;
        }
        let name = CFString::from_str("AXManualAccessibility");
        unsafe { app.set_attribute_value(&name, CFBoolean::new(true)) };
    }

    pub fn selected(pid: i32) -> Option<Selected> {
        if !unsafe { AXIsProcessTrusted() } {
            return None;
        }
        let app = application(pid);
        open_web_accessibility(pid, &app);
        let element = focused_element(&app)?;
        if text(&element, "AXSubrole").as_deref() == Some(SECURE) {
            return None;
        }
        Some(Selected {
            text: text(&element, "AXSelectedText")?,
            window: attribute(&element, "AXWindow")
                .and_then(|window| window.downcast::<AXUIElement>().ok())
                .and_then(|window| frame_of(&window)),
        })
    }

    fn frame_of(window: &AXUIElement) -> Option<WindowBounds> {
        let position = attribute(window, "AXPosition")?
            .downcast::<AXValue>()
            .ok()?;
        let size = attribute(window, "AXSize")?.downcast::<AXValue>().ok()?;
        let mut point = CGPoint::ZERO;
        let mut extent = CGSize::ZERO;
        let read = unsafe {
            position.value(AXValueType::CGPoint, NonNull::from(&mut point).cast())
                && size.value(AXValueType::CGSize, NonNull::from(&mut extent).cast())
        };
        read.then_some(WindowBounds {
            x: point.x,
            y: point.y,
            width: extent.width,
            height: extent.height,
        })
    }
}

#[cfg(not(target_os = "macos"))]
mod mac {
    use super::Selected;

    pub fn selected(_pid: i32) -> Option<Selected> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHOWN: WindowBounds = WindowBounds {
        x: 100.0,
        y: 50.0,
        width: 800.0,
        height: 600.0,
    };

    fn units(text: &str) -> usize {
        text.encode_utf16().count()
    }

    fn picked(text: &str, window: Option<WindowBounds>) -> impl FnOnce() -> Option<Selected> {
        let text = text.to_owned();
        move || Some(Selected { text, window })
    }

    #[test]
    fn the_selection_is_read_only_in_another_app() {
        assert_eq!(
            selected_of(42, 42, SHOWN, picked("picked", Some(SHOWN))),
            None
        );
        assert_eq!(
            selected_of(0, 7, SHOWN, picked("picked", Some(SHOWN))),
            None
        );
        assert_eq!(
            selected_of(-1, 7, SHOWN, picked("picked", Some(SHOWN))),
            None
        );
        assert_eq!(
            selected_of(42, 7, SHOWN, picked("picked", Some(SHOWN))),
            Some("picked".into())
        );
    }

    #[test]
    fn the_selection_is_read_only_in_the_window_looked_at() {
        let rounded = WindowBounds {
            x: 100.5,
            y: 49.5,
            ..SHOWN
        };
        let other = WindowBounds { x: 400.0, ..SHOWN };
        assert_eq!(
            selected_of(42, 7, SHOWN, picked("picked", Some(rounded))),
            Some("picked".into())
        );
        assert_eq!(
            selected_of(42, 7, SHOWN, picked("picked", Some(other))),
            None
        );
        assert_eq!(selected_of(42, 7, SHOWN, picked("picked", None)), None);
    }

    #[test]
    fn an_empty_selection_is_none() {
        assert_eq!(selected_of(42, 7, SHOWN, picked("  \n", Some(SHOWN))), None);
        assert_eq!(selected_of(42, 7, SHOWN, || None), None);
    }

    #[test]
    fn a_long_selection_is_cut_at_whole_characters() {
        assert_eq!(within_units("a😀b", 2), "a");
        assert_eq!(within_units("a😀b", 3), "a😀");
        assert_eq!(within_units("short", 10), "short");
        let long = "x".repeat(MAX_SELECTED_CHARACTERS + 5);
        assert_eq!(
            selected_of(42, 7, SHOWN, picked(&long, Some(SHOWN))).map(|text| units(&text)),
            Some(MAX_SELECTED_CHARACTERS)
        );
    }
}
