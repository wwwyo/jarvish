//! What the owner meant in another app when they finished speaking ("これ何？"): `seen` notes only the app, its window
//! and the pointer; `look` reads it when Jarvis asks (the selection and the element under the pointer, or a picture).
//! A password field, Jarvis's own windows and the owner's clipboard are left as they were.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use std::sync::mpsc::channel;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{Manager, WebviewWindow};

use crate::PANEL;

const NAME_CHARS: usize = 200;
const ROLE_CHARS: usize = 64;
const SELECTION_CHARS: usize = 8_000;
const UNDER_CHARS: usize = 4_000;
const IMAGE_EDGE: u32 = 1568;
const SMALLEST_SHOT: f64 = 4.0;
const WIDEST_LINES: f64 = 12.0;
const BEFORE_WAIT: Duration = Duration::from_millis(200);

const NOT_TRUSTED: &str = "Jarvis is not allowed to use Accessibility, so it cannot read other apps. Ask the user to allow Jarvis in System Settings > Privacy & Security > Accessibility.";
const GONE: &str = "The app the user meant is no longer running.";
const NO_RECORDING: &str = "Jarvis is not allowed to record the screen, so it cannot take the picture; macOS has asked the user. Ask them to allow Jarvis in System Settings > Privacy & Security > Screen Recording and try again. Reading the text works without it.";
const NOTHING_TO_SHOW: &str =
    "There is nothing to take a picture of: no element under the pointer and no window in front.";
const NOT_TAKEN: &str = "The picture could not be taken.";

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Point {
    x: f64,
    y: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Seen {
    pid: i32,
    app: String,
    window: Option<String>,
    pointer: Option<Point>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Bounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl Bounds {
    fn within(self, outer: Bounds) -> Option<Bounds> {
        let left = self.x.max(outer.x);
        let top = self.y.max(outer.y);
        let right = (self.x + self.width).min(outer.x + outer.width);
        let bottom = (self.y + self.height).min(outer.y + outer.height);
        (right > left && bottom > top).then_some(Bounds {
            x: left,
            y: top,
            width: right - left,
            height: bottom - top,
        })
    }

    /// The `-R` rectangle for screencapture, whole points around the bounds; none when too small to show anything.
    fn capture_rect(self) -> Option<String> {
        let finite = [self.x, self.y, self.width, self.height]
            .iter()
            .all(|it| it.is_finite());
        if !finite || self.width < SMALLEST_SHOT || self.height < SMALLEST_SHOT {
            return None;
        }
        let left = self.x.floor();
        let top = self.y.floor();
        let width = (self.x + self.width).ceil() - left;
        let height = (self.y + self.height).ceil() - top;
        Some(format!("{left},{top},{width},{height}"))
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Under {
    role: String,
    label: Option<String>,
    text: String,
    bounds: Bounds,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Read {
    selection: Option<String>,
    under: Option<Under>,
    window: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Shot {
    #[serde(rename = "type")]
    kind: &'static str,
    data: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Looked {
    Read(Read),
    Image(Shot),
}

/// What the focused element says of its selection: some text, none (an empty selection), or nothing it can tell.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Selected {
    Text(String),
    Nothing,
    Unknown,
}

impl Selected {
    fn of(attribute: Option<String>) -> Selected {
        match attribute.and_then(|text| capped(&text, SELECTION_CHARS)) {
            Some(text) => Selected::Text(text),
            None => Selected::Nothing,
        }
    }

    /// Only an element that cannot say what is selected is asked to copy it.
    fn needs_copy(&self) -> bool {
        matches!(self, Selected::Unknown)
    }
}

/// The text trimmed and cut at `chars` characters; none when nothing is left.
pub fn capped(text: &str, chars: usize) -> Option<String> {
    let text = text.trim();
    if text.is_empty() {
        None
    } else {
        Some(text.chars().take(chars).collect())
    }
}

/// The texts of an element's parts, one per line, without a part repeating the one before, cut at `chars`.
pub fn gathered(texts: impl IntoIterator<Item = String>, chars: usize) -> String {
    let mut lines: Vec<String> = Vec::new();
    let mut count = 0;
    for text in texts {
        let Some(line) = capped(&text, chars) else {
            continue;
        };
        if lines.last() == Some(&line) {
            continue;
        }
        count += line.chars().count() + 1;
        lines.push(line);
        if count >= chars {
            break;
        }
    }
    lines
        .join("\n")
        .chars()
        .take(chars)
        .collect::<String>()
        .trim_end()
        .to_string()
}

/// A run of text under the pointer stands for the paragraph, message or cell that holds it, unless that is the whole
/// page or window.
pub fn widens(role: &str, parent_role: &str) -> bool {
    matches!(role, "AXStaticText" | "AXLink")
        && !matches!(
            parent_role,
            "AXWebArea" | "AXScrollArea" | "AXWindow" | "AXApplication" | "AXSplitGroup" | ""
        )
}

/// A run of text stands for its parent only while the parent is a few lines tall, not a whole document.
pub fn few_lines(run: Option<Bounds>, parent: Option<Bounds>) -> bool {
    match (run, parent) {
        (Some(run), Some(parent)) if run.height > 0.0 => parent.height <= run.height * WIDEST_LINES,
        _ => true,
    }
}

pub fn role_of(role: &str, subrole: Option<&str>) -> String {
    let role = match subrole {
        Some(subrole) if !subrole.is_empty() => format!("{role}/{subrole}"),
        _ => role.to_string(),
    };
    role.chars().take(ROLE_CHARS).collect()
}

/// The width and height of a JPEG, from its first frame header.
pub fn jpeg_size(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.get(..2)? != [0xFF, 0xD8] {
        return None;
    }
    let mut at = 2;
    loop {
        while *bytes.get(at)? != 0xFF {
            at += 1;
        }
        while *bytes.get(at)? == 0xFF {
            at += 1;
        }
        let marker = *bytes.get(at)?;
        at += 1;
        if matches!(marker, 0xD0..=0xD9 | 0x01) {
            continue;
        }
        let length = u16::from_be_bytes([*bytes.get(at)?, *bytes.get(at + 1)?]) as usize;
        let frame = matches!(marker, 0xC0..=0xCF) && !matches!(marker, 0xC4 | 0xC8 | 0xCC);
        if frame {
            let height = u16::from_be_bytes([*bytes.get(at + 3)?, *bytes.get(at + 4)?]);
            let width = u16::from_be_bytes([*bytes.get(at + 5)?, *bytes.get(at + 6)?]);
            return Some((width.into(), height.into()));
        }
        at += length;
    }
}

fn from_panel(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == PANEL {
        Ok(())
    } else {
        Err("only the panel looks at other apps".into())
    }
}

/// The other app the owner means now: the one with the keys, or the one before the panel took them while it holds
/// them; its window, and the pointer unless it is on one of Jarvis's windows. Reads no content.
#[tauri::command]
pub async fn seen(window: WebviewWindow) -> Result<Option<Seen>, String> {
    from_panel(&window)?;
    let (sender, receiver) = channel();
    window
        .app_handle()
        .run_on_main_thread(move || {
            let _ = sender.send(crate::notch::before_pid());
        })
        .map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let before = receiver.recv_timeout(BEFORE_WAIT).ok().flatten();
        mac::seen(before)
    })
    .await
    .map_err(|error| error.to_string())
}

/// Reads what the owner pointed at in `seen`, or takes a picture of it when `image` is true.
#[tauri::command]
pub async fn look(window: WebviewWindow, seen: Seen, image: bool) -> Result<Looked, String> {
    from_panel(&window)?;
    tauri::async_runtime::spawn_blocking(move || mac::look(&seen, image))
        .await
        .map_err(|error| error.to_string())?
}

#[cfg(target_os = "macos")]
mod mac {
    use std::path::Path;
    use std::process::Command;
    use std::ptr::NonNull;
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    use base64::Engine;
    use base64::engine::general_purpose::STANDARD;
    use objc2::rc::Retained;
    use objc2::runtime::ProtocolObject;
    use objc2_app_kit::{
        NSPasteboard, NSPasteboardItem, NSPasteboardTypeString, NSPasteboardWriting,
        NSRunningApplication,
    };
    use objc2_application_services::{
        AXError, AXIsProcessTrusted, AXUIElement, AXValue, AXValueType,
    };
    use objc2_core_foundation::{CFArray, CFRetained, CFString, CGPoint, CGSize};
    use objc2_core_graphics::{
        CGEvent, CGEventFlags, CGPreflightScreenCaptureAccess, CGRequestScreenCaptureAccess,
    };
    use objc2_foundation::{NSArray, NSData, NSString};

    use super::{
        Bounds, GONE, IMAGE_EDGE, Looked, NAME_CHARS, NO_RECORDING, NOT_TAKEN, NOT_TRUSTED,
        NOTHING_TO_SHOW, Point, Read, SELECTION_CHARS, SMALLEST_SHOT, Seen, Selected, Shot,
        UNDER_CHARS, Under, capped, few_lines, gathered, jpeg_size, role_of, widens,
    };
    use crate::dictation::mac::{
        application, attribute, focused_element, front, open_web_accessibility, text,
    };

    const SECURE: &str = "AXSecureTextField";
    const COPY_KEY: u16 = 8;
    const COPY_WAIT: Duration = Duration::from_millis(400);
    const COPY_POLL: Duration = Duration::from_millis(20);
    const LATE_COPY_WAIT: Duration = Duration::from_secs(3);
    const DEPTH: usize = 6;
    const PARTS: usize = 200;

    fn ours() -> i32 {
        NSRunningApplication::currentApplication().processIdentifier()
    }

    fn name_of(pid: i32) -> Option<String> {
        if pid == ours() {
            return None;
        }
        NSRunningApplication::runningApplicationWithProcessIdentifier(pid).map(|app| {
            app.localizedName()
                .map(|name| name.to_string())
                .unwrap_or_default()
        })
    }

    fn pid_of(element: &AXUIElement) -> Option<i32> {
        let mut pid = 0;
        (unsafe { element.pid(NonNull::from(&mut pid)) } == AXError::Success).then_some(pid)
    }

    fn element_at(point: Point) -> Option<CFRetained<AXUIElement>> {
        let system = unsafe { AXUIElement::new_system_wide() };
        let mut found: *const AXUIElement = std::ptr::null();
        let error = unsafe {
            system.copy_element_at_position(
                point.x as f32,
                point.y as f32,
                NonNull::from(&mut found),
            )
        };
        let found = NonNull::new(found.cast_mut())?;
        let found = unsafe { CFRetained::from_raw(found) };
        (error == AXError::Success).then_some(found)
    }

    fn pointer() -> Option<Point> {
        let event = CGEvent::new(None)?;
        let at = CGEvent::location(Some(&event));
        Some(Point { x: at.x, y: at.y })
    }

    fn focused_window(pid: i32) -> Option<CFRetained<AXUIElement>> {
        attribute(&application(pid), "AXFocusedWindow")?
            .downcast::<AXUIElement>()
            .ok()
    }

    fn secure(element: &AXUIElement) -> bool {
        text(element, "AXSubrole").as_deref() == Some(SECURE)
            || text(element, "AXRole").as_deref() == Some(SECURE)
    }

    pub fn seen(before: Option<i32>) -> Option<Seen> {
        if !unsafe { AXIsProcessTrusted() } {
            return None;
        }
        let (pid, app) = match front() {
            Some(front) => (front.pid, front.app),
            None => {
                let pid = before?;
                (pid, name_of(pid)?)
            }
        };
        let window = focused_window(pid)
            .and_then(|window| text(&window, "AXTitle"))
            .and_then(|title| capped(&title, NAME_CHARS));
        let mine = ours();
        let pointer = pointer().filter(|at| {
            element_at(*at)
                .and_then(|element| pid_of(&element))
                .is_none_or(|owner| owner != mine)
        });
        Some(Seen {
            pid,
            app: app.chars().take(NAME_CHARS).collect(),
            window,
            pointer,
        })
    }

    pub fn look(seen: &Seen, image: bool) -> Result<Looked, String> {
        if !unsafe { AXIsProcessTrusted() } {
            return Err(NOT_TRUSTED.into());
        }
        if name_of(seen.pid)
            .is_none_or(|name| name.chars().take(NAME_CHARS).collect::<String>() != seen.app)
        {
            return Err(GONE.into());
        }
        let app = application(seen.pid);
        open_web_accessibility(seen.pid, &app);
        let pointed = seen.pointer.and_then(pointed_at);
        if image {
            return shot(seen.pid, pointed.as_deref().and_then(bounds_of)).map(Looked::Image);
        }
        let under = pointed.as_deref().and_then(under);
        let selection = match selected(&app) {
            Selected::Text(text) => Some(text),
            unknown if unknown.needs_copy() => copied(seen.pid),
            Selected::Nothing | Selected::Unknown => None,
        };
        let window = focused_window(seen.pid)
            .and_then(|window| text(&window, "AXTitle"))
            .and_then(|title| capped(&title, NAME_CHARS))
            .or_else(|| seen.window.clone());
        Ok(Looked::Read(Read {
            selection,
            under,
            window,
        }))
    }

    fn selected(app: &AXUIElement) -> Selected {
        let Some(element) = focused_element(app) else {
            return Selected::Unknown;
        };
        if secure(&element) {
            return Selected::Nothing;
        }
        match attribute(&element, "AXSelectedText") {
            Some(value) => Selected::of(
                value
                    .downcast_ref::<CFString>()
                    .map(|text| text.to_string()),
            ),
            None => Selected::Unknown,
        }
    }

    fn pointed_at(at: Point) -> Option<CFRetained<AXUIElement>> {
        let element =
            element_at(at).filter(|element| pid_of(element).is_some_and(|pid| pid != ours()))?;
        let role = text(&element, "AXRole").unwrap_or_default();
        let parent =
            attribute(&element, "AXParent").and_then(|it| it.downcast::<AXUIElement>().ok());
        match parent {
            Some(parent)
                if widens(&role, &text(&parent, "AXRole").unwrap_or_default())
                    && few_lines(bounds_of(&element), bounds_of(&parent)) =>
            {
                Some(parent)
            }
            _ => Some(element),
        }
    }

    fn under(element: &AXUIElement) -> Option<Under> {
        let role = text(element, "AXRole").unwrap_or_default();
        let subrole = text(element, "AXSubrole");
        let label = ["AXTitle", "AXDescription", "AXHelp"]
            .iter()
            .find_map(|name| text(element, name).and_then(|it| capped(&it, NAME_CHARS)));
        let hidden = secure(element);
        let text = if hidden {
            String::new()
        } else {
            let mut texts = Vec::new();
            let mut parts = 0;
            collect(element, 0, &mut texts, &mut parts);
            gathered(texts, UNDER_CHARS)
        };
        Some(Under {
            role: role_of(&role, subrole.as_deref()),
            label,
            text,
            bounds: bounds_of(element)?,
        })
    }

    fn own_text(element: &AXUIElement) -> Option<String> {
        attribute(element, "AXValue")
            .and_then(|value| {
                value
                    .downcast_ref::<CFString>()
                    .map(|text| text.to_string())
            })
            .filter(|value| !value.trim().is_empty())
            .or_else(|| text(element, "AXTitle"))
            .or_else(|| text(element, "AXDescription"))
    }

    fn collect(element: &AXUIElement, depth: usize, texts: &mut Vec<String>, parts: &mut usize) {
        *parts += 1;
        if *parts > PARTS || secure(element) {
            return;
        }
        if let Some(own) = own_text(element) {
            texts.push(own);
        }
        if depth >= DEPTH || texts.iter().map(String::len).sum::<usize>() >= UNDER_CHARS * 4 {
            return;
        }
        let Some(children) =
            attribute(element, "AXChildren").and_then(|it| it.downcast::<CFArray>().ok())
        else {
            return;
        };
        // SAFETY: AXChildren is documented as an array of AXUIElements.
        let children: CFRetained<CFArray<AXUIElement>> =
            unsafe { CFRetained::cast_unchecked(children) };
        for child in children.iter() {
            collect(&child, depth + 1, texts, parts);
        }
    }

    fn bounds_of(element: &AXUIElement) -> Option<Bounds> {
        let mut at = CGPoint { x: 0.0, y: 0.0 };
        let mut size = CGSize {
            width: 0.0,
            height: 0.0,
        };
        let position = attribute(element, "AXPosition")?
            .downcast::<AXValue>()
            .ok()?;
        let extent = attribute(element, "AXSize")?.downcast::<AXValue>().ok()?;
        let read = unsafe {
            position.value(AXValueType::CGPoint, NonNull::from(&mut at).cast())
                && extent.value(AXValueType::CGSize, NonNull::from(&mut size).cast())
        };
        read.then_some(Bounds {
            x: at.x,
            y: at.y,
            width: size.width,
            height: size.height,
        })
    }

    type Kept = Vec<Vec<(String, Vec<u8>)>>;

    /// Copies the selection with Command-C sent to `pid` alone, and puts every item of the clipboard back after, also
    /// when the app copies later than Jarvis waits.
    fn copied(pid: i32) -> Option<String> {
        let board = NSPasteboard::generalPasteboard();
        let kept = keep(&board);
        let before = board.changeCount();
        if !press_copy(pid) {
            return None;
        }
        let started = Instant::now();
        while board.changeCount() == before && started.elapsed() < COPY_WAIT {
            std::thread::sleep(COPY_POLL);
        }
        if board.changeCount() == before {
            std::thread::spawn(move || restore_if_late(before, kept));
            return None;
        }
        let copied = board
            .stringForType(unsafe { NSPasteboardTypeString })
            .and_then(|text| capped(&text.to_string(), SELECTION_CHARS));
        restore(&board, kept);
        copied
    }

    fn restore_if_late(before: isize, kept: Kept) {
        let board = NSPasteboard::generalPasteboard();
        let started = Instant::now();
        while started.elapsed() < LATE_COPY_WAIT {
            std::thread::sleep(COPY_POLL);
            if board.changeCount() != before {
                restore(&board, kept);
                return;
            }
        }
    }

    fn keep(board: &NSPasteboard) -> Kept {
        board
            .pasteboardItems()
            .map(|items| {
                items
                    .iter()
                    .map(|item| {
                        item.types()
                            .iter()
                            .filter_map(|kind| {
                                item.dataForType(&kind)
                                    .map(|data| (kind.to_string(), data.to_vec()))
                            })
                            .collect()
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    fn restore(board: &NSPasteboard, kept: Kept) {
        board.clearContents();
        if kept.is_empty() {
            return;
        }
        let items: Vec<Retained<ProtocolObject<dyn NSPasteboardWriting>>> = kept
            .into_iter()
            .map(|types| {
                let item = NSPasteboardItem::new();
                for (kind, data) in types {
                    item.setData_forType(&NSData::with_bytes(&data), &NSString::from_str(&kind));
                }
                ProtocolObject::from_retained(item)
            })
            .collect();
        board.writeObjects(&NSArray::from_retained_slice(&items));
    }

    fn press_copy(pid: i32) -> bool {
        for down in [true, false] {
            let Some(event) = CGEvent::new_keyboard_event(None, COPY_KEY, down) else {
                return false;
            };
            CGEvent::set_flags(Some(&event), CGEventFlags::MaskCommand);
            CGEvent::post_to_pid(pid, Some(&event));
        }
        true
    }

    fn window_bounds(pid: i32) -> Option<Bounds> {
        focused_window(pid).and_then(|window| bounds_of(&window))
    }

    fn shot(pid: i32, under: Option<Bounds>) -> Result<Shot, String> {
        let window = window_bounds(pid);
        let bounds = match (under, window) {
            (Some(under), Some(window)) => under.within(window).or(Some(under)),
            (Some(under), None) => Some(under),
            (None, window) => window,
        }
        .filter(|it| it.width >= SMALLEST_SHOT && it.height >= SMALLEST_SHOT);
        let rect = bounds
            .and_then(Bounds::capture_rect)
            .ok_or_else(|| NOTHING_TO_SHOW.to_string())?;
        if !CGPreflightScreenCaptureAccess() {
            CGRequestScreenCaptureAccess();
            return Err(NO_RECORDING.into());
        }
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|it| it.as_nanos())
            .unwrap_or_default();
        let path =
            std::env::temp_dir().join(format!("jarvis-look-{}-{stamp}.jpg", std::process::id()));
        let taken = capture(&rect, &path);
        let _ = std::fs::remove_file(&path);
        let bytes = taken.ok_or_else(|| NOT_TAKEN.to_string())?;
        Ok(Shot {
            kind: "image/jpeg",
            data: STANDARD.encode(bytes),
        })
    }

    fn capture(rect: &str, path: &Path) -> Option<Vec<u8>> {
        let taken = Command::new("/usr/sbin/screencapture")
            .args(["-x", "-t", "jpg", "-R", rect])
            .arg(path)
            .status()
            .ok()?
            .success();
        if !taken {
            return None;
        }
        let bytes = std::fs::read(path).ok()?;
        let (width, height) = jpeg_size(&bytes)?;
        if width.max(height) <= IMAGE_EDGE {
            return Some(bytes);
        }
        let scaled = Command::new("/usr/bin/sips")
            .args(["-Z", &IMAGE_EDGE.to_string()])
            .arg(path)
            .output()
            .ok()?
            .status
            .success();
        if scaled {
            std::fs::read(path).ok()
        } else {
            None
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod mac {
    use super::{Looked, Seen};

    const ONLY_MAC: &str = "Reading other apps works only on macOS.";

    pub fn seen(_before: Option<i32>) -> Option<Seen> {
        None
    }

    pub fn look(_seen: &Seen, _image: bool) -> Result<Looked, String> {
        Err(ONLY_MAC.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bounds(x: f64, y: f64, width: f64, height: f64) -> Bounds {
        Bounds {
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn the_seen_note_reads_as_the_app_sends_it() {
        let seen: Seen = serde_json::from_value(serde_json::json!({
            "pid": 42, "app": "Safari", "window": null, "pointer": { "x": 10.5, "y": 20.0 }
        }))
        .unwrap();
        assert_eq!(serde_json::to_value(&seen).unwrap()["pointer"]["x"], 10.5);
    }

    #[test]
    fn what_was_read_is_tagged_by_kind() {
        let read = Looked::Read(Read {
            selection: Some("hi".into()),
            under: Some(Under {
                role: "AXButton".into(),
                label: Some("Save".into()),
                text: String::new(),
                bounds: bounds(1.0, 2.0, 3.0, 4.0),
            }),
            window: None,
        });
        assert_eq!(
            serde_json::to_value(read).unwrap(),
            serde_json::json!({ "read": {
                "selection": "hi",
                "under": { "role": "AXButton", "label": "Save", "text": "", "bounds": { "x": 1.0, "y": 2.0, "width": 3.0, "height": 4.0 } },
                "window": null
            } })
        );
        let shot = Looked::Image(Shot {
            kind: "image/jpeg",
            data: "AAEC".into(),
        });
        assert_eq!(
            serde_json::to_value(shot).unwrap(),
            serde_json::json!({ "image": { "type": "image/jpeg", "data": "AAEC" } })
        );
    }

    #[test]
    fn only_an_element_that_cannot_tell_its_selection_is_asked_to_copy() {
        assert_eq!(
            Selected::of(Some(" idempotent ".into())),
            Selected::Text("idempotent".into())
        );
        assert_eq!(Selected::of(Some(String::new())), Selected::Nothing);
        assert_eq!(Selected::of(None), Selected::Nothing);
        assert!(!Selected::Nothing.needs_copy());
        assert!(!Selected::Text("a".into()).needs_copy());
        assert!(Selected::Unknown.needs_copy());
    }

    #[test]
    fn text_is_cut_at_its_cap_in_characters() {
        assert_eq!(capped("  ", 5), None);
        assert_eq!(capped("あいうえお", 3), Some("あいう".into()));
        let long = "😀".repeat(SELECTION_CHARS + 10);
        assert_eq!(
            capped(&long, SELECTION_CHARS).unwrap().chars().count(),
            SELECTION_CHARS
        );
    }

    #[test]
    fn the_parts_text_is_one_line_each_without_repeats_and_capped() {
        let texts = ["Send", "Send", "", "  Hello  ", "world"].map(String::from);
        assert_eq!(gathered(texts, 100), "Send\nHello\nworld");
        let many = (0..1_000).map(|n| format!("line {n}"));
        assert!(gathered(many, UNDER_CHARS).chars().count() <= UNDER_CHARS);
        assert_eq!(gathered(Vec::new(), 10), "");
    }

    #[test]
    fn the_role_names_its_subrole() {
        assert_eq!(role_of("AXGroup", Some("AXWebArea")), "AXGroup/AXWebArea");
        assert_eq!(role_of("AXButton", None), "AXButton");
        assert_eq!(role_of("AXButton", Some("")), "AXButton");
        assert_eq!(role_of(&"A".repeat(100), None).len(), ROLE_CHARS);
    }

    #[test]
    fn a_run_of_text_stands_for_what_holds_it_but_never_for_the_whole_page() {
        assert!(widens("AXStaticText", "AXGroup"));
        assert!(widens("AXLink", "AXCell"));
        assert!(!widens("AXStaticText", "AXWebArea"));
        assert!(!widens("AXStaticText", ""));
        assert!(!widens("AXButton", "AXGroup"));
    }

    #[test]
    fn a_line_stands_for_a_paragraph_but_not_a_whole_document() {
        let line = bounds(0.0, 0.0, 300.0, 20.0);
        assert!(few_lines(Some(line), Some(bounds(0.0, 0.0, 600.0, 120.0))));
        assert!(!few_lines(Some(line), Some(bounds(0.0, 0.0, 800.0, 900.0))));
        assert!(few_lines(None, Some(bounds(0.0, 0.0, 800.0, 900.0))));
    }

    #[test]
    fn the_picture_keeps_to_the_window_and_covers_whole_points() {
        let window = bounds(100.0, 50.0, 800.0, 600.0);
        assert_eq!(
            bounds(50.0, 40.0, 200.0, 100.0).within(window),
            Some(bounds(100.0, 50.0, 150.0, 90.0))
        );
        assert_eq!(bounds(0.0, 0.0, 10.0, 10.0).within(window), None);
        assert_eq!(
            bounds(10.4, 20.6, 100.2, 30.0).capture_rect(),
            Some("10,20,101,31".into())
        );
        assert_eq!(bounds(0.0, 0.0, 2.0, 100.0).capture_rect(), None);
        assert_eq!(bounds(f64::NAN, 0.0, 20.0, 20.0).capture_rect(), None);
    }

    #[test]
    fn reads_a_jpegs_size_from_its_frame_header() {
        let jpeg = [
            0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x04, 0x00, 0x00, 0xFF, 0xC4, 0x00, 0x03, 0x00, 0xFF,
            0xC0, 0x00, 0x11, 0x08, 0x04, 0x38, 0x07, 0x80, 0x03,
        ];
        assert_eq!(jpeg_size(&jpeg), Some((1920, 1080)));
        assert_eq!(jpeg_size(&[0x89, 0x50]), None);
        assert_eq!(jpeg_size(&jpeg[..12]), None);
    }
}
