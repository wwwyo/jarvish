use std::sync::mpsc::channel;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Manager, WebviewWindow};

use crate::PANEL;

const FIND_WAIT: Duration = Duration::from_millis(200);

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub(crate) struct ScreenPoint {
    x: f64,
    y: f64,
}

#[derive(Serialize)]
pub(crate) struct Pointing {
    pointer: Option<ScreenPoint>,
}

#[derive(Debug, PartialEq)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
enum Under {
    Own,
    Other(ScreenPoint),
}

/// Where the pointer is on the screen as the owner finishes speaking, only when it is on no window of Jarvis's own
/// (points from the top left of the main display, as windows are placed).
#[tauri::command]
pub(crate) async fn pointed(window: WebviewWindow) -> Result<Pointing, String> {
    if window.label() != PANEL {
        return Err("only the panel asks what the pointer is on".into());
    }
    let pointer = match under_pointer(window.app_handle()).await {
        Some(Under::Other(point)) => Some(point),
        Some(Under::Own) | None => None,
    };
    Ok(Pointing { pointer })
}

async fn under_pointer(app: &AppHandle) -> Option<Under> {
    let (sender, receiver) = channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = sender.send(find(&handle));
    })
    .ok()?;
    tauri::async_runtime::spawn_blocking(move || receiver.recv_timeout(FIND_WAIT))
        .await
        .ok()?
        .ok()?
}

#[cfg(target_os = "macos")]
fn find(app: &AppHandle) -> Option<Under> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSEvent, NSScreen, NSWindow};

    let mtm = MainThreadMarker::new()?;
    let at = NSEvent::mouseLocation();
    let number = NSWindow::windowNumberAtPoint_belowWindowWithWindowNumber(at, 0, mtm);
    let own = app.webview_windows().into_values().any(|window| {
        window.ns_window().is_ok_and(|pointer| {
            // SAFETY: Tauri's window on macOS is an NSWindow, alive as long as `window` is.
            let ns_window: &NSWindow = unsafe { &*pointer.cast() };
            ns_window.windowNumber() == number
        })
    });
    if own {
        return Some(Under::Own);
    }
    let main_height = NSScreen::screens(mtm).firstObject()?.frame().size.height;
    Some(Under::Other(from_top(at.x, at.y, main_height)))
}

#[cfg(not(target_os = "macos"))]
fn find(_app: &AppHandle) -> Option<Under> {
    None
}

/// AppKit counts up from the bottom of the main display; window bounds count down from its top.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn from_top(x: f64, y: f64, main_height: f64) -> ScreenPoint {
    ScreenPoint {
        x,
        y: main_height - y,
    }
}

#[cfg(test)]
mod tests {
    use super::{ScreenPoint, from_top};

    #[test]
    fn counts_the_pointer_down_from_the_top_of_the_main_display() {
        assert_eq!(
            from_top(10.0, 900.0, 1000.0),
            ScreenPoint { x: 10.0, y: 100.0 }
        );
        assert_eq!(
            from_top(-50.0, 1200.0, 1000.0),
            ScreenPoint {
                x: -50.0,
                y: -200.0
            }
        );
    }
}
