//! Where the owner's voice goes while they hold the dictation key (`crate::holding`): into whatever app has the
//! keyboard focus, as typed keys, never with Return, a line break or another control character, and never into a
//! password field. What the focus is otherwise does not matter: without the key, the voice goes to Jarvis.
//! Jarvis may also read a text field's whole text through the Accessibility API and set it anew, as a value, never
//! as keys.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use serde::{Deserialize, Serialize};
use tauri::WebviewWindow;

use crate::PANEL;

/// Terminals look like a read-only text area to Accessibility, so they are known by their app.
const TERMINALS: &[&str] = &[
    "com.apple.Terminal",
    "com.mitchellh.ghostty",
    "com.googlecode.iterm2",
    "dev.warp.Warp-Stable",
    "net.kovidgoyal.kitty",
    "org.alacritty",
    "com.github.wez.wezterm",
];
const TEXT_ROLES: &[&str] = &["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"];
const SECURE: &str = "AXSecureTextField";
const PIECE_UNITS: usize = 16;
pub const MAX_FIELD_CHARACTERS: usize = 200_000;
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Destination {
    Jarvis,
    Secure {
        app: String,
    },
    Field {
        app: String,
        pid: i32,
        terminal: bool,
    },
}

#[derive(Debug, Default, Clone)]
pub struct Focused {
    pub role: String,
    pub subrole: Option<String>,
    pub settable: bool,
    pub editable: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Elsewhere,
    Secure,
    Field,
    Terminal,
}

/// The key a dictation command presses to send the field: Return, or Return with ⌘ held.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SendKey {
    Return,
    CommandReturn,
}

impl SendKey {
    pub fn with_command(self) -> bool {
        self == SendKey::CommandReturn
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FieldText {
    pub app: String,
    pub pid: i32,
    pub text: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Rewrite {
    Replaced,
    Changed,
    Gone,
    Unsupported,
}

pub fn kind_of(bundle: &str, focused: &Focused) -> Kind {
    if focused.subrole.as_deref() == Some(SECURE) {
        return Kind::Secure;
    }
    if !TEXT_ROLES.contains(&focused.role.as_str()) {
        return Kind::Elsewhere;
    }
    if TERMINALS.contains(&bundle) {
        return Kind::Terminal;
    }
    if focused.settable || focused.editable {
        Kind::Field
    } else {
        Kind::Elsewhere
    }
}

pub fn seen(bundle: &str, focused: &Focused, kind: Kind) -> String {
    let role = match &focused.subrole {
        Some(subrole) => format!("{}/{subrole}", focused.role),
        None => focused.role.clone(),
    };
    format!(
        "dictation: {bundle} {role} settable={} editable={} -> {kind:?}",
        focused.settable, focused.editable
    )
}

/// Where dictated words go in the app with the keyboard focus: whatever is focused there, but never a password field.
pub fn destination(app: &str, pid: i32, bundle: &str, secure: bool) -> Destination {
    if secure {
        return Destination::Secure { app: app.into() };
    }
    Destination::Field {
        app: app.into(),
        pid,
        terminal: TERMINALS.contains(&bundle),
    }
}

/// What may be typed: line breaks and tabs become spaces, every other control character goes, runs of spaces close up.
pub fn typeable(text: &str) -> String {
    text.chars()
        .map(|c| {
            if matches!(c, '\n' | '\r' | '\t' | '\u{85}' | '\u{2028}' | '\u{2029}') {
                ' '
            } else {
                c
            }
        })
        .filter(|c| !c.is_control())
        .collect::<String>()
        .split(' ')
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// Whether a field this long may be read whole, counted in UTF-16 units as Accessibility counts characters.
pub fn too_long(characters: usize) -> bool {
    characters > MAX_FIELD_CHARACTERS
}

pub fn units(text: &str) -> usize {
    text.encode_utf16().count()
}

pub fn within_units(text: &str, max: usize) -> &str {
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

/// Fields store line breaks their own way (`\r\n`, `\r`), so text is compared with every break as `\n`.
pub fn same_text(a: &str, b: &str) -> bool {
    a.replace("\r\n", "\n").replace('\r', "\n") == b.replace("\r\n", "\n").replace('\r', "\n")
}

/// The new whole text of a field: line breaks and tabs stay, as `\n`; every other control character goes.
pub fn settable(text: &str) -> String {
    text.replace("\r\n", "\n")
        .replace('\r', "\n")
        .chars()
        .filter(|c| matches!(c, '\n' | '\t') || !c.is_control())
        .collect()
}

/// Whether the field may be rewritten: it is still a field and still holds the text that was read.
pub fn before_write(kind: Kind, now: Option<&str>, expected: &str) -> Option<Rewrite> {
    match (kind, now) {
        (Kind::Field, Some(now)) if same_text(now, expected) => None,
        (Kind::Field, Some(_)) => Some(Rewrite::Changed),
        _ => Some(Rewrite::Gone),
    }
}

pub fn took(read_back: Option<&str>, text: &str) -> bool {
    read_back.is_some_and(|now| same_text(now, text))
}

/// The text in pieces of at most `PIECE_UNITS` UTF-16 units, one key event each, never splitting a surrogate pair.
pub fn pieces(text: &str) -> Vec<Vec<u16>> {
    let mut all = Vec::new();
    let mut piece: Vec<u16> = Vec::new();
    for c in text.chars() {
        let mut buffer = [0u16; 2];
        let units = c.encode_utf16(&mut buffer);
        if piece.len() + units.len() > PIECE_UNITS {
            all.push(std::mem::take(&mut piece));
        }
        piece.extend_from_slice(units);
    }
    if !piece.is_empty() {
        all.push(piece);
    }
    all
}

/// Chromium, Electron and other fields insert a key event's text on the key up as well, so only the key down carries it.
pub fn carried(down: bool, piece: Option<&[u16]>) -> Option<&[u16]> {
    piece.filter(|_| down)
}

fn from_panel(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == PANEL {
        Ok(())
    } else {
        Err("only the panel dictates".into())
    }
}

#[tauri::command]
pub async fn dictation_destination(window: WebviewWindow) -> Result<Destination, String> {
    from_panel(&window)?;
    tauri::async_runtime::spawn_blocking(mac::current)
        .await
        .map_err(|error| error.to_string())
}

/// Types `text` into the field of the app `pid`, only while that app is still in front with a field focused.
#[tauri::command]
pub async fn dictation_type(window: WebviewWindow, pid: i32, text: String) -> Result<bool, String> {
    from_panel(&window)?;
    let text = typeable(&text);
    if text.is_empty() {
        return Ok(false);
    }
    tauri::async_runtime::spawn_blocking(move || mac::type_into(pid, &text))
        .await
        .map_err(|error| error.to_string())
}

/// Presses Return or ⌘Return in the field of the app `pid`: the owner said their send command. The one way Jarvis
/// presses it.
#[tauri::command]
pub async fn dictation_press_key(
    window: WebviewWindow,
    pid: i32,
    key: SendKey,
) -> Result<bool, String> {
    from_panel(&window)?;
    tauri::async_runtime::spawn_blocking(move || mac::press_key(pid, key))
        .await
        .map_err(|error| error.to_string())
}

/// The whole text of the field another app has focused. Never a terminal or a password field.
#[tauri::command]
pub async fn dictation_field_read(window: WebviewWindow) -> Result<Option<FieldText>, String> {
    from_panel(&window)?;
    tauri::async_runtime::spawn_blocking(mac::read_field)
        .await
        .map_err(|error| error.to_string())?
}

/// The text selected in the element that has the focus in the app `pid`, when that element is in the window at
/// `bounds`, read through Accessibility with no key sent and the clipboard untouched. Never Jarvis's own text or a
/// password field's.
#[tauri::command]
pub async fn dictation_field_selected(
    window: WebviewWindow,
    pid: i32,
    bounds: WindowBounds,
) -> Result<Option<String>, String> {
    from_panel(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        selected_of(pid, std::process::id(), bounds, || mac::selected_text(pid))
    })
    .await
    .map_err(|error| error.to_string())
}

/// Sets the whole text of the field of the app `pid` to `text`, only while it still holds `expected`. It sets the
/// value and sends no key, so a line break in `text` submits nothing.
#[tauri::command]
pub async fn dictation_field_replace(
    window: WebviewWindow,
    pid: i32,
    expected: String,
    text: String,
) -> Result<Rewrite, String> {
    from_panel(&window)?;
    let text = settable(&text);
    tauri::async_runtime::spawn_blocking(move || mac::replace_field(pid, &expected, &text))
        .await
        .map_err(|error| error.to_string())
}

#[cfg(target_os = "macos")]
mod mac {
    use std::collections::HashSet;
    use std::ptr::NonNull;
    use std::sync::Mutex;

    use std::ffi::c_void;

    use objc2_app_kit::{NSRunningApplication, NSWorkspace};
    use objc2_application_services::{
        AXError, AXIsProcessTrusted, AXUIElement, AXValue, AXValueType,
    };
    use objc2_core_foundation::{
        CFBoolean, CFIndex, CFNumber, CFRange, CFRetained, CFString, CFType, CGPoint, CGSize,
    };
    use objc2_core_graphics::{CGEvent, CGEventFlags, CGEventTapLocation};

    use super::{
        Destination, FieldText, Focused, Kind, MAX_FIELD_CHARACTERS, Rewrite, SECURE, Selected,
        SendKey, WindowBounds, before_write, carried, kind_of, pieces, seen, too_long, took, units,
    };
    use crate::line_log::LineLog;

    const TIMEOUT_SECONDS: f32 = 0.3;
    const NOT_TRUSTED: &str = "Reading the field needs accessibility permission, which the user has not given Jarvis yet: they turn Jarvis on in System Settings > Privacy & Security > Accessibility.";
    const TYPED_KEY: u16 = 0;
    const RETURN_KEY: u16 = 0x24;

    static OPENED: Mutex<Option<HashSet<i32>>> = Mutex::new(None);
    static LAST_SEEN: Mutex<String> = Mutex::new(String::new());

    struct Front {
        pid: i32,
        app: String,
        bundle: String,
    }

    /// The app with the keyboard focus, which is not the active app while a panel that does not activate its app
    /// (a launcher, an assistant's input bar) holds it; the active app when Accessibility cannot tell.
    fn front() -> Option<Front> {
        let pid = focused_pid().or_else(|| {
            NSWorkspace::sharedWorkspace()
                .frontmostApplication()
                .map(|app| app.processIdentifier())
        })?;
        if pid == NSRunningApplication::currentApplication().processIdentifier() {
            return None;
        }
        let app = NSRunningApplication::runningApplicationWithProcessIdentifier(pid)?;
        Some(Front {
            pid,
            app: app
                .localizedName()
                .map(|name| name.to_string())
                .unwrap_or_default(),
            bundle: app
                .bundleIdentifier()
                .map(|id| id.to_string())
                .unwrap_or_default(),
        })
    }

    fn focused_pid() -> Option<i32> {
        let system = unsafe { AXUIElement::new_system_wide() };
        unsafe { system.set_messaging_timeout(TIMEOUT_SECONDS) };
        let focused = attribute(&system, "AXFocusedApplication")?
            .downcast::<AXUIElement>()
            .ok()?;
        let mut pid = 0;
        (unsafe { focused.pid(NonNull::from(&mut pid)) } == AXError::Success).then_some(pid)
    }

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

    fn settable(element: &AXUIElement, name: &str) -> bool {
        let name = CFString::from_str(name);
        let mut settable = 0u8;
        let error = unsafe { element.is_attribute_settable(&name, NonNull::from(&mut settable)) };
        error == AXError::Success && settable != 0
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

    fn focused_in(front: &Front) -> Option<(CFRetained<AXUIElement>, Kind)> {
        if !unsafe { AXIsProcessTrusted() } {
            return None;
        }
        let app = application(front.pid);
        open_web_accessibility(front.pid, &app);
        let Some(element) = focused_element(&app) else {
            note(format!("dictation: {} no focused element", front.bundle));
            return None;
        };
        let focused = Focused {
            role: text(&element, "AXRole").unwrap_or_default(),
            subrole: text(&element, "AXSubrole"),
            settable: settable(&element, "AXValue"),
            editable: attribute(&element, "AXEditableAncestor").is_some(),
        };
        let kind = kind_of(&front.bundle, &focused);
        note(seen(&front.bundle, &focused, kind));
        Some((element, kind))
    }

    fn note(line: String) {
        let mut last = LAST_SEEN
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if *last != line {
            LineLog::at(&crate::data_dir(), "voice.log").line(&line);
            *last = line;
        }
    }

    /// Whether a password field has the focus in the app `pid`. An app whose focus cannot be read (some Electron
    /// apps) counts as having none, so dictation still reaches it; the native password field reports its subrole.
    fn secure_focused(pid: i32) -> bool {
        let app = application(pid);
        open_web_accessibility(pid, &app);
        focused_element(&app)
            .is_some_and(|element| text(&element, "AXSubrole").as_deref() == Some(SECURE))
    }

    pub fn current() -> Destination {
        if !unsafe { AXIsProcessTrusted() } {
            note("dictation: no accessibility permission".into());
            return Destination::Jarvis;
        }
        let Some(front) = front() else {
            note("dictation: no other app has the keyboard focus".into());
            return Destination::Jarvis;
        };
        let into = super::destination(
            &front.app,
            front.pid,
            &front.bundle,
            secure_focused(front.pid),
        );
        note(format!("dictation: held in {} -> {into:?}", front.bundle));
        into
    }

    fn still_in_front(pid: i32) -> bool {
        front()
            .filter(|front| front.pid == pid)
            .is_some_and(|front| !secure_focused(front.pid))
    }

    fn key(code: u16, piece: Option<&[u16]>, command: bool) -> bool {
        let flags = if command {
            CGEventFlags::MaskCommand
        } else {
            CGEventFlags::empty()
        };
        for down in [true, false] {
            let Some(event) = CGEvent::new_keyboard_event(None, code, down) else {
                return false;
            };
            CGEvent::set_flags(Some(&event), flags);
            if let Some(piece) = carried(down, piece) {
                unsafe {
                    CGEvent::keyboard_set_unicode_string(
                        Some(&event),
                        piece.len() as _,
                        piece.as_ptr(),
                    )
                };
            }
            CGEvent::post(CGEventTapLocation::HIDEventTap, Some(&event));
        }
        true
    }

    pub fn type_into(pid: i32, text: &str) -> bool {
        still_in_front(pid)
            && pieces(text)
                .iter()
                .all(|piece| key(TYPED_KEY, Some(piece), false))
    }

    pub fn press_key(pid: i32, pressed: SendKey) -> bool {
        still_in_front(pid) && key(RETURN_KEY, None, pressed.with_command())
    }

    fn characters(element: &AXUIElement) -> Option<usize> {
        attribute(element, "AXNumberOfCharacters")?
            .downcast_ref::<CFNumber>()?
            .as_i64()
            .and_then(|count| usize::try_from(count).ok())
    }

    fn set(element: &AXUIElement, name: &str, value: &CFType) -> bool {
        let name = CFString::from_str(name);
        unsafe { element.set_attribute_value(&name, value) == AXError::Success }
    }

    fn select_all(element: &AXUIElement, length: usize) -> bool {
        let Ok(length) = CFIndex::try_from(length) else {
            return false;
        };
        let mut range = CFRange {
            location: 0,
            length,
        };
        let pointer = NonNull::from(&mut range).cast::<c_void>();
        match unsafe { AXValue::new(AXValueType::CFRange, pointer) } {
            Some(value) => set(element, "AXSelectedTextRange", &value),
            None => false,
        }
    }

    pub fn read_field() -> Result<Option<FieldText>, String> {
        if !unsafe { AXIsProcessTrusted() } {
            return Err(NOT_TRUSTED.into());
        }
        let Some(front) = front() else {
            return Ok(None);
        };
        let Some((element, Kind::Field)) = focused_in(&front) else {
            return Ok(None);
        };
        let too_long_now = || {
            Err(format!(
                "The field holds more than {MAX_FIELD_CHARACTERS} characters."
            ))
        };
        if characters(&element).is_some_and(too_long) {
            return too_long_now();
        }
        let Some(value) = text(&element, "AXValue") else {
            return Err(format!(
                "The field in {} does not give its text to Accessibility. Read it again in a moment.",
                front.app
            ));
        };
        if too_long(units(&value)) {
            return too_long_now();
        }
        Ok(Some(FieldText {
            app: front.app,
            pid: front.pid,
            text: value,
        }))
    }

    pub fn selected_text(pid: i32) -> Option<Selected> {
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

    pub fn replace_field(pid: i32, expected: &str, new: &str) -> Rewrite {
        let Some(front) = front().filter(|front| front.pid == pid) else {
            return Rewrite::Gone;
        };
        let Some((element, kind)) = focused_in(&front) else {
            return Rewrite::Gone;
        };
        let now = if kind == Kind::Field {
            text(&element, "AXValue")
        } else {
            None
        };
        if let Some(stop) = before_write(kind, now.as_deref(), expected) {
            return stop;
        }
        let selected = attribute(&element, "AXSelectedTextRange");
        let value = CFString::from_str(new);
        if set(&element, "AXValue", &value) && took(text(&element, "AXValue").as_deref(), new) {
            return Rewrite::Replaced;
        }
        let length = text(&element, "AXValue").map_or(0, |now| units(&now));
        if select_all(&element, length)
            && set(&element, "AXSelectedText", &value)
            && took(text(&element, "AXValue").as_deref(), new)
        {
            return Rewrite::Replaced;
        }
        if let Some(selected) = selected {
            set(&element, "AXSelectedTextRange", &selected);
        }
        Rewrite::Unsupported
    }
}

#[cfg(not(target_os = "macos"))]
mod mac {
    use super::{Destination, FieldText, Rewrite, Selected, SendKey};

    pub fn current() -> Destination {
        Destination::Jarvis
    }

    pub fn type_into(_pid: i32, _text: &str) -> bool {
        false
    }

    pub fn press_key(_pid: i32, _key: SendKey) -> bool {
        false
    }

    pub fn read_field() -> Result<Option<FieldText>, String> {
        Ok(None)
    }

    pub fn selected_text(_pid: i32) -> Option<Selected> {
        None
    }

    pub fn replace_field(_pid: i32, _expected: &str, _new: &str) -> Rewrite {
        Rewrite::Gone
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn focused(role: &str, subrole: Option<&str>, settable: bool) -> Focused {
        Focused {
            role: role.into(),
            subrole: subrole.map(Into::into),
            settable,
            editable: false,
        }
    }

    const SHOWN: WindowBounds = WindowBounds {
        x: 100.0,
        y: 50.0,
        width: 800.0,
        height: 600.0,
    };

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

    #[test]
    fn a_password_field_is_never_a_field() {
        let password = focused("AXTextField", Some("AXSecureTextField"), true);
        assert_eq!(kind_of("com.google.Chrome", &password), Kind::Secure);
        assert_eq!(kind_of("com.apple.Terminal", &password), Kind::Secure);
    }

    #[test]
    fn a_text_field_takes_words_only_when_it_can_be_written() {
        assert_eq!(
            kind_of("com.google.Chrome", &focused("AXTextField", None, true)),
            Kind::Field
        );
        assert_eq!(
            kind_of(
                "com.google.Chrome",
                &focused("AXTextField", Some("AXSearchField"), true)
            ),
            Kind::Field
        );
        assert_eq!(
            kind_of("com.apple.TextEdit", &focused("AXTextArea", None, true)),
            Kind::Field
        );
        assert_eq!(
            kind_of("com.apple.Preview", &focused("AXTextArea", None, false)),
            Kind::Elsewhere
        );
        assert_eq!(
            kind_of("com.google.Chrome", &focused("AXButton", None, false)),
            Kind::Elsewhere
        );
        let mut editable = focused("AXTextArea", None, false);
        editable.editable = true;
        assert_eq!(kind_of("com.google.Chrome", &editable), Kind::Field);
    }

    #[test]
    fn a_terminal_is_known_by_its_app() {
        let screen = focused("AXTextArea", None, false);
        assert_eq!(kind_of("com.mitchellh.ghostty", &screen), Kind::Terminal);
        assert_eq!(kind_of("com.apple.Terminal", &screen), Kind::Terminal);
        assert_eq!(
            kind_of("com.apple.Terminal", &focused("AXButton", None, false)),
            Kind::Elsewhere
        );
    }

    #[test]
    fn held_words_go_to_whatever_app_has_the_focus_but_never_a_password_field() {
        assert_eq!(
            destination("Chrome", 7, "com.google.Chrome", true),
            Destination::Secure {
                app: "Chrome".into()
            }
        );
        assert_eq!(
            destination("Ghostty", 9, "com.mitchellh.ghostty", false),
            Destination::Field {
                app: "Ghostty".into(),
                pid: 9,
                terminal: true
            }
        );
        let json =
            serde_json::to_value(destination("Orca", 7, "com.stablyai.orca", false)).unwrap();
        assert_eq!(
            json,
            serde_json::json!({ "kind": "field", "app": "Orca", "pid": 7, "terminal": false })
        );
    }

    #[test]
    fn the_voice_log_says_what_the_focus_was_and_never_its_text() {
        let mut group = focused("AXGroup", None, false);
        group.editable = true;
        assert_eq!(
            seen("com.example.Chat", &group, Kind::Elsewhere),
            "dictation: com.example.Chat AXGroup settable=false editable=true -> Elsewhere"
        );
        assert_eq!(
            seen(
                "com.google.Chrome",
                &focused("AXTextField", Some("AXSecureTextField"), true),
                Kind::Secure
            ),
            "dictation: com.google.Chrome AXTextField/AXSecureTextField settable=true editable=false -> Secure"
        );
    }

    #[test]
    fn typed_text_has_no_line_break_or_control_character() {
        assert_eq!(typeable("ls -la\n"), "ls -la");
        assert_eq!(
            typeable("一行目\r\n二行目\tと\u{2028}三"),
            "一行目 二行目 と 三"
        );
        assert_eq!(typeable("a\u{1b}[2Jb\u{7f}c\u{0}d\u{9b}e"), "a[2Jbcde");
        assert_eq!(typeable("  明日の天気。 "), "明日の天気。");
        assert_eq!(typeable("\n\r\t"), "");
    }

    #[test]
    fn pieces_keep_surrogate_pairs_whole() {
        let text = "あ😀".repeat(10);
        let all = pieces(&text);
        assert!(all.iter().all(|piece| piece.len() <= PIECE_UNITS));
        let joined: Vec<u16> = all.concat();
        assert_eq!(String::from_utf16(&joined).unwrap(), text);
        for piece in &all {
            assert!(String::from_utf16(piece).is_ok());
        }
        assert!(pieces("").is_empty());
    }

    #[test]
    fn a_field_is_read_whole_only_up_to_the_limit() {
        assert!(!too_long(MAX_FIELD_CHARACTERS));
        assert!(too_long(MAX_FIELD_CHARACTERS + 1));
        assert_eq!(units("あ😀"), 3);
    }

    #[test]
    fn a_field_is_rewritten_only_while_it_still_holds_what_was_read() {
        assert_eq!(before_write(Kind::Field, Some("下書き"), "下書き"), None);
        assert_eq!(
            before_write(Kind::Field, Some("一行目\r\n二行目"), "一行目\n二行目"),
            None
        );
        assert_eq!(
            before_write(Kind::Field, Some("下書き。追記"), "下書き"),
            Some(Rewrite::Changed)
        );
        assert_eq!(
            before_write(Kind::Field, None, "下書き"),
            Some(Rewrite::Gone)
        );
        for kind in [Kind::Terminal, Kind::Secure, Kind::Elsewhere] {
            assert_eq!(
                before_write(kind, Some("下書き"), "下書き"),
                Some(Rewrite::Gone)
            );
        }
    }

    #[test]
    fn a_rewrite_counts_only_when_the_field_reads_back_the_new_text() {
        assert!(took(Some("丁寧な文\r二行目"), "丁寧な文\n二行目"));
        assert!(!took(Some("下書き"), "丁寧な文"));
        assert!(!took(None, "丁寧な文"));
    }

    #[test]
    fn the_new_text_keeps_line_breaks_and_tabs_and_drops_other_control_characters() {
        assert_eq!(
            settable("一行目\r\n二行目\r三\tと"),
            "一行目\n二行目\n三\tと"
        );
        assert_eq!(settable("a\u{1b}[2Jb\u{7f}c\u{0}d"), "a[2Jbcd");
    }

    #[test]
    fn a_rewrite_answers_in_one_word() {
        assert_eq!(
            serde_json::to_value(Rewrite::Unsupported).unwrap(),
            serde_json::json!("unsupported")
        );
    }

    #[test]
    fn the_send_key_holds_command_only_for_command_return() {
        let key: SendKey = serde_json::from_value(serde_json::json!("command-return")).unwrap();
        assert!(key.with_command());
        let key: SendKey = serde_json::from_value(serde_json::json!("return")).unwrap();
        assert!(!key.with_command());
        assert!(serde_json::from_value::<SendKey>(serde_json::json!("shift-return")).is_err());
    }

    #[test]
    fn the_typed_text_rides_the_key_down_only() {
        let piece: &[u16] = &[0x3042, 0x3044];
        assert_eq!(carried(true, Some(piece)), Some(piece));
        assert_eq!(carried(false, Some(piece)), None);
        assert_eq!(carried(true, None), None);
    }
}
