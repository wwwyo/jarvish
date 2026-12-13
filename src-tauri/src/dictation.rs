//! Where the owner's voice goes: into the text field another app has focused (dictation), or to Jarvis. Read through
//! the Accessibility API; the words go in as typed keys, never with Return, a line break or another control character.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use serde::Serialize;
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
const BEFORE_CHARS: usize = 200;
const LONGEST_VALUE: isize = 200_000;
const LABEL_CHARS: usize = 120;
const PIECE_UNITS: usize = 16;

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

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldContext {
    window: Option<String>,
    label: Option<String>,
    before: Option<String>,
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

pub fn destination(app: &str, pid: i32, kind: Kind) -> Destination {
    match kind {
        Kind::Elsewhere => Destination::Jarvis,
        Kind::Secure => Destination::Secure { app: app.into() },
        Kind::Field | Kind::Terminal => Destination::Field {
            app: app.into(),
            pid,
            terminal: kind == Kind::Terminal,
        },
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

pub fn tail(text: &str, chars: usize) -> String {
    let count = text.chars().count();
    text.chars().skip(count.saturating_sub(chars)).collect()
}

fn short(text: Option<String>, chars: usize) -> Option<String> {
    let text = text?.trim().to_string();
    if text.is_empty() {
        None
    } else {
        Some(text.chars().take(chars).collect())
    }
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

#[tauri::command]
pub async fn dictation_context(window: WebviewWindow, pid: i32) -> Result<FieldContext, String> {
    from_panel(&window)?;
    tauri::async_runtime::spawn_blocking(move || mac::context(pid))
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

/// Presses Return in the field of the app `pid`: the owner said only "送信" (or "send"). The one way Jarvis presses it.
#[tauri::command]
pub async fn dictation_press_return(window: WebviewWindow, pid: i32) -> Result<bool, String> {
    from_panel(&window)?;
    tauri::async_runtime::spawn_blocking(move || mac::press_return(pid))
        .await
        .map_err(|error| error.to_string())
}

#[cfg(target_os = "macos")]
pub(crate) mod mac {
    use std::collections::HashSet;
    use std::ptr::NonNull;
    use std::sync::Mutex;

    use objc2_app_kit::NSRunningApplication;
    use objc2_application_services::{AXError, AXIsProcessTrusted, AXUIElement};
    use objc2_core_foundation::{CFBoolean, CFNumber, CFRetained, CFString, CFType};
    use objc2_core_graphics::{CGEvent, CGEventFlags, CGEventTapLocation};

    use super::{
        BEFORE_CHARS, Destination, FieldContext, Focused, Kind, LABEL_CHARS, LONGEST_VALUE,
        carried, kind_of, pieces, seen, short, tail,
    };
    use crate::line_log::LineLog;

    const TIMEOUT_SECONDS: f32 = 0.3;
    const TYPED_KEY: u16 = 0;
    const RETURN_KEY: u16 = 0x24;

    static OPENED: Mutex<Option<HashSet<i32>>> = Mutex::new(None);
    static LAST_SEEN: Mutex<String> = Mutex::new(String::new());

    pub(crate) struct Front {
        pub(crate) pid: i32,
        pub(crate) app: String,
        bundle: String,
    }

    /// The app with the keyboard focus, which is not the active app while a panel that does not activate its app
    /// (a launcher, an assistant's input bar) holds it.
    pub(crate) fn front() -> Option<Front> {
        let system = unsafe { AXUIElement::new_system_wide() };
        let focused = attribute(&system, "AXFocusedApplication")?
            .downcast::<AXUIElement>()
            .ok()?;
        let mut pid = 0;
        if unsafe { focused.pid(NonNull::from(&mut pid)) } != AXError::Success
            || pid == NSRunningApplication::currentApplication().processIdentifier()
        {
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

    pub(crate) fn application(pid: i32) -> CFRetained<AXUIElement> {
        let element = unsafe { AXUIElement::new_application(pid) };
        unsafe { element.set_messaging_timeout(TIMEOUT_SECONDS) };
        element
    }

    pub(crate) fn attribute(element: &AXUIElement, name: &str) -> Option<CFRetained<CFType>> {
        let name = CFString::from_str(name);
        let mut value: *const CFType = std::ptr::null();
        let error = unsafe { element.copy_attribute_value(&name, NonNull::from(&mut value)) };
        let value = NonNull::new(value.cast_mut())?;
        let value = unsafe { CFRetained::from_raw(value) };
        (error == AXError::Success).then_some(value)
    }

    pub(crate) fn text(element: &AXUIElement, name: &str) -> Option<String> {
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

    pub(crate) fn focused_element(app: &AXUIElement) -> Option<CFRetained<AXUIElement>> {
        attribute(app, "AXFocusedUIElement")?
            .downcast::<AXUIElement>()
            .ok()
    }

    /// Chromium and Electron keep their page's accessibility off until asked; this asks once per app.
    pub(crate) fn open_web_accessibility(pid: i32, app: &AXUIElement) {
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
        let element = match focused_element(&app) {
            Some(element) => element,
            None => {
                note(format!("dictation: {} no focused element", front.bundle));
                open_web_accessibility(front.pid, &app);
                return None;
            }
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

    pub fn current() -> Destination {
        let Some(front) = front() else {
            return Destination::Jarvis;
        };
        match focused_in(&front) {
            Some((_, kind)) => super::destination(&front.app, front.pid, kind),
            None => Destination::Jarvis,
        }
    }

    pub fn context(pid: i32) -> FieldContext {
        let Some(front) = front().filter(|front| front.pid == pid) else {
            return FieldContext::default();
        };
        let Some((element, kind)) = focused_in(&front) else {
            return FieldContext::default();
        };
        if kind != Kind::Field {
            return FieldContext::default();
        }
        let app = application(pid);
        let window = attribute(&app, "AXFocusedWindow")
            .and_then(|window| window.downcast::<AXUIElement>().ok())
            .and_then(|window| text(&window, "AXTitle"));
        let label = ["AXTitle", "AXDescription", "AXPlaceholderValue"]
            .iter()
            .find_map(|name| short(text(&element, name), LABEL_CHARS));
        let length = attribute(&element, "AXNumberOfCharacters").and_then(|count| {
            count
                .downcast_ref::<CFNumber>()
                .and_then(|count| count.as_isize())
        });
        let before = match length {
            Some(length) if length <= LONGEST_VALUE => {
                text(&element, "AXValue").map(|value| tail(&value, BEFORE_CHARS))
            }
            _ => None,
        };
        FieldContext {
            window: short(window, LABEL_CHARS),
            label,
            before: before.filter(|before| !before.trim().is_empty()),
        }
    }

    fn still_in_field(pid: i32) -> bool {
        front()
            .filter(|front| front.pid == pid)
            .is_some_and(|front| {
                matches!(focused_in(&front), Some((_, Kind::Field | Kind::Terminal)))
            })
    }

    fn key(code: u16, piece: Option<&[u16]>) -> bool {
        for down in [true, false] {
            let Some(event) = CGEvent::new_keyboard_event(None, code, down) else {
                return false;
            };
            CGEvent::set_flags(Some(&event), CGEventFlags::empty());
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
        still_in_field(pid) && pieces(text).iter().all(|piece| key(TYPED_KEY, Some(piece)))
    }

    pub fn press_return(pid: i32) -> bool {
        still_in_field(pid) && key(RETURN_KEY, None)
    }
}

#[cfg(not(target_os = "macos"))]
mod mac {
    use super::{Destination, FieldContext};

    pub fn current() -> Destination {
        Destination::Jarvis
    }

    pub fn context(_pid: i32) -> FieldContext {
        FieldContext::default()
    }

    pub fn type_into(_pid: i32, _text: &str) -> bool {
        false
    }

    pub fn press_return(_pid: i32) -> bool {
        false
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
    fn the_destination_names_the_app_and_never_a_secure_fields_pid() {
        assert_eq!(
            destination("Finder", 7, Kind::Elsewhere),
            Destination::Jarvis
        );
        assert_eq!(
            destination("Chrome", 7, Kind::Secure),
            Destination::Secure {
                app: "Chrome".into()
            }
        );
        assert_eq!(
            destination("Ghostty", 9, Kind::Terminal),
            Destination::Field {
                app: "Ghostty".into(),
                pid: 9,
                terminal: true
            }
        );
        let json = serde_json::to_value(destination("Chrome", 7, Kind::Field)).unwrap();
        assert_eq!(
            json,
            serde_json::json!({ "kind": "field", "app": "Chrome", "pid": 7, "terminal": false })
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
    fn the_typed_text_rides_the_key_down_only() {
        let piece: &[u16] = &[0x3042, 0x3044];
        assert_eq!(carried(true, Some(piece)), Some(piece));
        assert_eq!(carried(false, Some(piece)), None);
        assert_eq!(carried(true, None), None);
    }

    #[test]
    fn the_text_before_the_caret_is_its_last_characters() {
        assert_eq!(tail("abcdef", 3), "def");
        assert_eq!(tail("あいう", 10), "あいう");
        assert_eq!(short(Some("  ".into()), 5), None);
        assert_eq!(
            short(Some(" コメントを追加 ".into()), 4),
            Some("コメント".into())
        );
    }
}
