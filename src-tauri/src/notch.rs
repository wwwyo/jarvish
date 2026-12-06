use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::WebviewWindow;

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
pub(crate) struct Top {
    pub bar: f64,
    pub notch: f64,
    pub glass: bool,
}

#[cfg(target_os = "macos")]
pub(crate) fn lift(window: &WebviewWindow, over: bool) -> Option<Top> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{
        NSFloatingWindowLevel, NSMainMenuWindowLevel, NSWindow, NSWindowCollectionBehavior,
    };

    MainThreadMarker::new()?;
    let pointer = window.ns_window().ok()?;
    // SAFETY: Tauri's window on macOS is an NSWindow, alive as long as `window` is.
    let ns_window: &NSWindow = unsafe { &*pointer.cast() };
    ns_window.setHasShadow(false);
    ns_window.setLevel(if over {
        NSMainMenuWindowLevel + 2
    } else {
        NSFloatingWindowLevel
    });
    ns_window.setCollectionBehavior(
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::Stationary
            | NSWindowCollectionBehavior::FullScreenAuxiliary
            | NSWindowCollectionBehavior::IgnoresCycle,
    );
    let screen = ns_window.screen()?;
    let top = screen.safeAreaInsets().top;
    if top <= 0.0 {
        return None;
    }
    let width = screen.frame().size.width
        - screen.auxiliaryTopLeftArea().size.width
        - screen.auxiliaryTopRightArea().size.width;
    Some(Top {
        bar: top,
        notch: width.max(0.0),
        glass: false,
    })
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn lift(_window: &WebviewWindow, _over: bool) -> Option<Top> {
    None
}

/// Gives the panel its size and place in one step: `width` by `height` points, centred at the top of its screen.
/// Setting the size and then the place in two steps let macOS draw a frame between them, with the window grown
/// from its old corner, so the open or closing card jumped sideways for a moment. Answers false where it cannot
/// (no screen yet: the panel has not been shown), so the caller places it the usual way.
#[cfg(target_os = "macos")]
pub(crate) fn hang(window: &WebviewWindow, width: f64, height: f64) -> bool {
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSWindow;
    use objc2_foundation::{NSPoint, NSRect, NSSize};

    if MainThreadMarker::new().is_none() {
        return false;
    }
    let Ok(pointer) = window.ns_window() else {
        return false;
    };
    // SAFETY: Tauri's window on macOS is an NSWindow, alive as long as `window` is.
    let ns_window: &NSWindow = unsafe { &*pointer.cast() };
    let Some(screen) = display_for(ns_window) else {
        return false;
    };
    // AppKit counts up from the bottom of the screen.
    let screen = screen.frame();
    let x = screen.origin.x + ((screen.size.width - width) / 2.0).round();
    let y = screen.origin.y + screen.size.height - height;
    let content = NSRect::new(NSPoint::new(x, y), NSSize::new(width, height));
    ns_window.setFrame_display(ns_window.frameRectForContentRect(content), true);
    true
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn hang(_window: &WebviewWindow, _width: f64, _height: f64) -> bool {
    false
}

#[cfg(target_os = "macos")]
pub(crate) fn show_quietly(window: &WebviewWindow) -> bool {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSMainMenuWindowLevel, NSWindow, NSWindowCollectionBehavior};

    if MainThreadMarker::new().is_none() {
        return false;
    }
    let Ok(pointer) = window.ns_window() else {
        return false;
    };
    // SAFETY: Tauri's window on macOS is an NSWindow, alive as long as `window` is.
    let ns_window: &NSWindow = unsafe { &*pointer.cast() };
    ns_window.setLevel(NSMainMenuWindowLevel + 2);
    ns_window.setCollectionBehavior(
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::Stationary
            | NSWindowCollectionBehavior::FullScreenAuxiliary
            | NSWindowCollectionBehavior::IgnoresCycle,
    );
    ns_window.setHasShadow(false);
    ns_window.orderFrontRegardless();
    true
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn show_quietly(_window: &WebviewWindow) -> bool {
    false
}

#[cfg(target_os = "macos")]
pub(crate) fn lower(window: &WebviewWindow) {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSNormalWindowLevel, NSWindow};

    if MainThreadMarker::new().is_none() {
        return;
    }
    let Ok(pointer) = window.ns_window() else {
        return;
    };
    // SAFETY: Tauri's window on macOS is an NSWindow, alive as long as `window` is.
    let ns_window: &NSWindow = unsafe { &*pointer.cast() };
    ns_window.setLevel(NSNormalWindowLevel);
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn lower(_window: &WebviewWindow) {}

#[cfg(target_os = "macos")]
thread_local! {
    static BEFORE: std::cell::RefCell<Option<objc2::rc::Retained<objc2_app_kit::NSRunningApplication>>> =
        const { std::cell::RefCell::new(None) };
}

#[cfg(target_os = "macos")]
pub(crate) fn note_front() {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSRunningApplication, NSWorkspace};

    if MainThreadMarker::new().is_none() {
        return;
    }
    let ours = NSRunningApplication::currentApplication();
    let front = NSWorkspace::sharedWorkspace()
        .frontmostApplication()
        .filter(|app| *app != ours);
    if front.is_some() {
        BEFORE.with(|before| *before.borrow_mut() = front);
    }
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn note_front() {}

#[cfg(target_os = "macos")]
pub(crate) fn give_back() {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSApplicationActivationOptions, NSRunningApplication, NSWorkspace};

    if MainThreadMarker::new().is_none() {
        return;
    }
    let Some(before) = BEFORE.with(|before| before.borrow_mut().take()) else {
        return;
    };
    let ours = NSRunningApplication::currentApplication();
    if NSWorkspace::sharedWorkspace()
        .frontmostApplication()
        .is_some_and(|front| front == ours)
    {
        let _ = before.activateWithOptions(NSApplicationActivationOptions::empty());
    }
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn give_back() {}

/// Makes Jarvis the active app, so a window it shows comes over the app in front. Showing and focusing a window alone
/// leaves it behind that app on macOS while Jarvis is not active, as when the settings window is opened from the talk
/// (settings_open) while the owner is in another app.
#[cfg(target_os = "macos")]
pub(crate) fn come_forward() {
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSApplication;

    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    NSApplication::sharedApplication(mtm).activate();
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn come_forward() {}

/// Calls `elsewhere` each time the owner turns to another app: a click in another app's window (the desktop and
/// another app's menu bar too), or another app coming to the front (a click, Command-Tab, Mission Control). Clicks
/// in Jarvis's own windows are not seen here (macOS gives a global monitor only other apps' events), and a mouse
/// monitor needs no Accessibility. Both watches last as long as the app.
#[cfg(target_os = "macos")]
pub(crate) fn watch_elsewhere(elsewhere: impl Fn() + Clone + 'static) {
    use std::ptr::NonNull;

    use block2::RcBlock;
    use objc2::MainThreadMarker;
    use objc2_app_kit::{
        NSEvent, NSEventMask, NSRunningApplication, NSWorkspace,
        NSWorkspaceDidActivateApplicationNotification,
    };
    use objc2_foundation::NSNotification;

    if MainThreadMarker::new().is_none() {
        return;
    }
    let clicked = elsewhere.clone();
    let on_click = RcBlock::new(move |_event: NonNull<NSEvent>| clicked());
    let monitor = NSEvent::addGlobalMonitorForEventsMatchingMask_handler(
        NSEventMask::LeftMouseDown | NSEventMask::RightMouseDown | NSEventMask::OtherMouseDown,
        &on_click,
    );
    // Kept for the app's whole life: dropping the monitor would not remove it, and nothing ever removes it.
    std::mem::forget(monitor);

    let on_front = RcBlock::new(move |_note: NonNull<NSNotification>| {
        let ours = NSRunningApplication::currentApplication();
        let front = NSWorkspace::sharedWorkspace().frontmostApplication();
        if front.is_some_and(|app| app != ours) {
            elsewhere();
        }
    });
    let workspace = NSWorkspace::sharedWorkspace();
    // SAFETY: the notification has no object to match, no queue (the block runs where it is posted, the main
    // thread for the workspace's notifications), and the block only reads the frontmost app and emits an event.
    let observer = unsafe {
        workspace
            .notificationCenter()
            .addObserverForName_object_queue_usingBlock(
                Some(NSWorkspaceDidActivateApplicationNotification),
                None,
                None,
                &on_front,
            )
    };
    std::mem::forget(observer);
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn watch_elsewhere(_elsewhere: impl Fn() + Clone + 'static) {}

#[derive(Clone, Copy, Debug, PartialEq)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) struct Frame {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const SETTLE: Duration = Duration::from_millis(400);

#[derive(Debug)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) struct Follow {
    chosen: Option<Frame>,
    pointer: Seen,
    focus: Seen,
}

#[derive(Debug)]
struct Seen {
    on: Option<Frame>,
    since: Option<Instant>,
    taken: bool,
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
impl Follow {
    pub(crate) const fn new() -> Self {
        const NONE: Seen = Seen {
            on: None,
            since: None,
            taken: false,
        };
        Self {
            chosen: None,
            pointer: NONE,
            focus: NONE,
        }
    }

    pub(crate) fn step(
        &mut self,
        pointer: Option<Frame>,
        focus: Option<Frame>,
        now: Instant,
    ) -> Option<Frame> {
        let mut moved = None;
        for (seen, on) in [(&mut self.pointer, pointer), (&mut self.focus, focus)] {
            if seen.on != on {
                seen.on = on;
                seen.since = Some(now);
                seen.taken = false;
            }
            let settled = self.chosen.is_none()
                || seen
                    .since
                    .is_some_and(|since| now.duration_since(since) >= SETTLE);
            if seen.taken || !settled {
                continue;
            }
            seen.taken = true;
            if let Some(frame) = on.filter(|frame| self.chosen != Some(*frame)) {
                self.chosen = Some(frame);
                moved = Some(frame);
            }
        }
        moved
    }

    pub(crate) fn chosen(&self) -> Option<Frame> {
        self.chosen
    }
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
static FOLLOW: Mutex<Follow> = Mutex::new(Follow::new());

#[cfg(target_os = "macos")]
const LOOK_EVERY: Duration = Duration::from_millis(150);

#[cfg(target_os = "macos")]
pub(crate) fn follow_display(app: tauri::AppHandle, moved: impl Fn() + Send + Sync + 'static) {
    use std::sync::Arc;

    let moved = Arc::new(moved);
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(LOOK_EVERY);
            let moved = Arc::clone(&moved);
            if app.run_on_main_thread(move || look(&*moved)).is_err() {
                return;
            }
        }
    });
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn follow_display(_app: tauri::AppHandle, _moved: impl Fn() + Send + Sync + 'static) {}

#[cfg(target_os = "macos")]
fn look(moved: &dyn Fn()) {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSEvent, NSScreen};

    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let screens = NSScreen::screens(mtm).to_vec();
    let point = NSEvent::mouseLocation();
    let pointer = screens.iter().map(|screen| frame_of(screen)).find(|frame| {
        point.x >= frame.x
            && point.x <= frame.x + frame.width
            && point.y >= frame.y
            && point.y <= frame.y + frame.height
    });
    let focus = NSScreen::mainScreen(mtm).map(|screen| frame_of(&screen));
    let Ok(mut follow) = FOLLOW.lock() else {
        return;
    };
    let changed = follow.step(pointer, focus, Instant::now()).is_some();
    drop(follow);
    if changed {
        moved();
    }
}

#[cfg(target_os = "macos")]
fn frame_of(screen: &objc2_app_kit::NSScreen) -> Frame {
    let frame = screen.frame();
    Frame {
        x: frame.origin.x,
        y: frame.origin.y,
        width: frame.size.width,
        height: frame.size.height,
    }
}

#[cfg(target_os = "macos")]
fn display_for(
    window: &objc2_app_kit::NSWindow,
) -> Option<objc2::rc::Retained<objc2_app_kit::NSScreen>> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSScreen;

    let mtm = MainThreadMarker::new()?;
    let chosen = FOLLOW.lock().ok().and_then(|follow| follow.chosen());
    chosen
        .and_then(|frame| {
            NSScreen::screens(mtm)
                .to_vec()
                .into_iter()
                .find(|screen| frame_of(screen) == frame)
        })
        .or_else(|| window.screen())
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Side {
    TopRight,
    LeftMiddle,
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn pinned_at(
    room: Frame,
    (width, height): (f64, f64),
    margin: f64,
    side: Side,
) -> (f64, f64) {
    match side {
        Side::TopRight => (
            room.x + (room.width - width - margin).max(0.0),
            room.y + room.height - margin - height,
        ),
        Side::LeftMiddle => (
            room.x + margin,
            room.y + ((room.height - height) / 2.0).max(0.0).round(),
        ),
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn pin(
    window: &WebviewWindow,
    panel: Option<&WebviewWindow>,
    size: impl FnOnce(f64, f64) -> (f64, f64),
    margin: f64,
    side: Side,
) -> bool {
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSWindow;
    use objc2_foundation::{NSPoint, NSRect, NSSize};

    if MainThreadMarker::new().is_none() {
        return false;
    }
    let Ok(pointer) = window.ns_window() else {
        return false;
    };
    // SAFETY: Tauri's window on macOS is an NSWindow, alive as long as `window` is.
    let ns_window: &NSWindow = unsafe { &*pointer.cast() };
    let reference = panel
        .and_then(|panel| panel.ns_window().ok())
        // SAFETY: as above, for the panel.
        .map(|pointer| unsafe { &*pointer.cast::<NSWindow>() })
        .unwrap_or(ns_window);
    let Some(screen) = display_for(reference) else {
        return false;
    };
    let visible = screen.visibleFrame();
    let room = Frame {
        x: visible.origin.x,
        y: visible.origin.y,
        width: visible.size.width,
        height: visible.size.height,
    };
    let (width, height) = size(room.width - 2.0 * margin, room.height - 2.0 * margin);
    let (x, y) = pinned_at(room, (width, height), margin, side);
    let content = NSRect::new(NSPoint::new(x, y), NSSize::new(width, height));
    ns_window.setFrame_display(ns_window.frameRectForContentRect(content), true);
    show_quietly(window)
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn pin(
    _window: &WebviewWindow,
    _panel: Option<&WebviewWindow>,
    _size: impl FnOnce(f64, f64) -> (f64, f64),
    _margin: f64,
    _side: Side,
) -> bool {
    false
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn holds(frame: Frame, (x, y): (f64, f64)) -> bool {
    x >= frame.x && x <= frame.x + frame.width && y >= frame.y && y <= frame.y + frame.height
}

#[cfg(target_os = "macos")]
pub(crate) fn pointer_over(window: &WebviewWindow) -> Option<bool> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSEvent, NSWindow};

    MainThreadMarker::new()?;
    if !window.is_visible().unwrap_or(false) {
        return Some(false);
    }
    let pointer = window.ns_window().ok()?;
    // SAFETY: Tauri's window on macOS is an NSWindow, alive as long as `window` is.
    let ns_window: &NSWindow = unsafe { &*pointer.cast() };
    let frame = ns_window.frame();
    let at = NSEvent::mouseLocation();
    Some(holds(
        Frame {
            x: frame.origin.x,
            y: frame.origin.y,
            width: frame.size.width,
            height: frame.size.height,
        },
        (at.x, at.y),
    ))
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn pointer_over(_window: &WebviewWindow) -> Option<bool> {
    None
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, Instant};

    use super::{Follow, Frame, SETTLE};

    const LEFT: Frame = Frame {
        x: 0.0,
        y: 0.0,
        width: 1512.0,
        height: 982.0,
    };
    const RIGHT: Frame = Frame {
        x: 1512.0,
        y: 0.0,
        width: 2560.0,
        height: 1440.0,
    };

    #[test]
    fn pins_the_question_top_right_and_the_list_of_windows_at_the_left_middle() {
        use super::{Side, holds, pinned_at};

        let room = Frame {
            x: 100.0,
            y: 0.0,
            width: 1000.0,
            height: 800.0,
        };
        assert_eq!(
            pinned_at(room, (300.0, 200.0), 12.0, Side::TopRight),
            (788.0, 588.0)
        );
        assert_eq!(
            pinned_at(room, (16.0, 101.0), 4.0, Side::LeftMiddle),
            (104.0, 350.0)
        );
        assert_eq!(
            pinned_at(room, (280.0, 900.0), 4.0, Side::LeftMiddle),
            (104.0, 0.0)
        );
        assert!(holds(room, (100.0, 400.0)));
        assert!(!holds(room, (99.0, 400.0)));
        assert!(!holds(room, (500.0, 801.0)));
    }

    #[test]
    fn takes_the_first_display_at_once() {
        let mut follow = Follow::new();
        assert_eq!(
            follow.step(Some(LEFT), Some(LEFT), Instant::now()),
            Some(LEFT)
        );
    }

    #[test]
    fn follows_the_pointer_once_it_stays_on_another_display() {
        let start = Instant::now();
        let mut follow = Follow::new();
        follow.step(Some(LEFT), Some(LEFT), start);
        let crossed = start + Duration::from_secs(1);
        assert_eq!(follow.step(Some(RIGHT), Some(LEFT), crossed), None);
        assert_eq!(
            follow.step(Some(RIGHT), Some(LEFT), crossed + SETTLE),
            Some(RIGHT)
        );
        assert_eq!(
            follow.step(Some(RIGHT), Some(LEFT), crossed + SETTLE * 2),
            None
        );
    }

    #[test]
    fn stays_put_while_the_pointer_only_passes_over_another_display() {
        let start = Instant::now();
        let mut follow = Follow::new();
        follow.step(Some(LEFT), Some(LEFT), start);
        let passing = start + Duration::from_secs(1);
        assert_eq!(follow.step(Some(RIGHT), Some(LEFT), passing), None);
        assert_eq!(
            follow.step(Some(LEFT), Some(LEFT), passing + SETTLE / 2),
            None
        );
        assert_eq!(
            follow.step(Some(LEFT), Some(LEFT), passing + SETTLE * 2),
            None
        );
        assert_eq!(follow.chosen(), Some(LEFT));
    }

    #[test]
    fn follows_the_focus_when_another_display_gets_it() {
        let start = Instant::now();
        let mut follow = Follow::new();
        follow.step(Some(LEFT), Some(LEFT), start);
        let switched = start + Duration::from_secs(1);
        assert_eq!(follow.step(Some(LEFT), Some(RIGHT), switched), None);
        assert_eq!(
            follow.step(Some(LEFT), Some(RIGHT), switched + SETTLE),
            Some(RIGHT)
        );
        assert_eq!(
            follow.step(Some(LEFT), Some(RIGHT), switched + SETTLE * 3),
            None
        );
        assert_eq!(follow.chosen(), Some(RIGHT));
    }
}
