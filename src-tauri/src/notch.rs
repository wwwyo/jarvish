// The notch on a MacBook's screen: the panel hangs from it, over the menu bar, so Jarvis looks like it grows out
// of the camera's notch. On a Mac without one it hangs from the top centre of the screen the same way.

use serde::Serialize;
use tauri::WebviewWindow;

/// The top of the screen the panel hangs from, in points: how tall the menu bar is, and how wide the camera's
/// notch is (0 without one). The page leaves the notch's width empty in the middle of its top row. `glass` says
/// whether glass is drawn under the card (glass.rs), so the card is see-through only then.
#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
pub(crate) struct Top {
    pub bar: f64,
    pub notch: f64,
    pub glass: bool,
}

/// Puts the panel over the menu bar (`over` true, for the notch) or back at the usual floating level (the
/// first-run steps), on every Space and over full-screen apps, and reads the screen's notch.
#[cfg(target_os = "macos")]
pub(crate) fn lift(window: &WebviewWindow, over: bool) -> Option<Top> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{
        NSFloatingWindowLevel, NSMainMenuWindowLevel, NSWindow, NSWindowCollectionBehavior,
    };

    // AppKit only on the main thread, where Tauri runs this command.
    MainThreadMarker::new()?;
    let pointer = window.ns_window().ok()?;
    // SAFETY: Tauri's window on macOS is an NSWindow, alive as long as `window` is.
    let ns_window: &NSWindow = unsafe { &*pointer.cast() };
    // macOS draws no shadow of its own around the clear window, focused or not: only the page's shape is seen.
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
    let Some(screen) = ns_window.screen() else {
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

/// Shows a window over the menu bar's level, on every Space, without making it the key window, so the owner's app
/// keeps the focus (the question's window, app/ask.html). Answers false where it cannot, so the caller shows it
/// the usual way.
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

/// Lets other windows come over the panel: the first-run steps cover the screen above other apps, and System
/// Settings must come over them while the owner turns on Accessibility. Placing the panel again lifts it back.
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

    // AppKit only on the main thread, where Tauri runs the app's setup.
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
