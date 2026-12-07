use tauri::{Manager, WebviewWindow};

use crate::PANEL;
use crate::notch::{self, Frame, Side};
#[cfg_attr(not(target_os = "macos"), allow(unused_imports))]
use crate::shared::EDGE_NEAR;
pub(crate) use crate::shared::{ACTIONS, SPACES};

const EDGE_MIN: (f64, f64) = (12.0, 24.0);
const EDGE_MAX: (f64, f64) = (420.0, 720.0);
const REACH: f64 = 2.0;
const BAND: f64 = 0.25;

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn touches(side: Side, (x, y): (f64, f64), screen: Frame) -> bool {
    let middle = screen.y + screen.height / 2.0;
    if (y - middle).abs() > screen.height * BAND {
        return false;
    }
    let (left, right) = (screen.x, screen.x + screen.width);
    match side {
        Side::LeftMiddle => x >= left && x <= left + REACH,
        Side::RightMiddle => x <= right && x >= right - REACH,
    }
}

#[cfg(target_os = "macos")]
const LOOK_EVERY: std::time::Duration = std::time::Duration::from_millis(80);

#[cfg(target_os = "macos")]
static NEAR: [std::sync::atomic::AtomicBool; 2] = [
    std::sync::atomic::AtomicBool::new(false),
    std::sync::atomic::AtomicBool::new(false),
];

#[cfg(target_os = "macos")]
pub(crate) fn watch_edges(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(LOOK_EVERY);
            let handle = app.clone();
            if app.run_on_main_thread(move || look(&handle)).is_err() {
                return;
            }
        }
    });
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn watch_edges(_app: tauri::AppHandle) {}

#[cfg(target_os = "macos")]
fn look(app: &tauri::AppHandle) {
    use std::sync::atomic::Ordering;

    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSEvent, NSWindow};
    use tauri::Emitter;

    if MainThreadMarker::new().is_none() {
        return;
    }
    let point = NSEvent::mouseLocation();
    for (index, (label, side)) in [(SPACES, Side::LeftMiddle), (ACTIONS, Side::RightMiddle)]
        .into_iter()
        .enumerate()
    {
        let Some(window) = app.get_webview_window(label) else {
            continue;
        };
        let Ok(pointer) = window.ns_window() else {
            continue;
        };
        // SAFETY: Tauri's window on macOS is an NSWindow, alive as long as `window` is.
        let ns_window: &NSWindow = unsafe { &*pointer.cast() };
        let frame = ns_window.frame();
        let inside = ns_window.isVisible()
            && point.x >= frame.origin.x
            && point.x <= frame.origin.x + frame.size.width
            && point.y >= frame.origin.y
            && point.y <= frame.origin.y + frame.size.height;
        let screen = notch::chosen_display()
            .or_else(|| ns_window.screen().map(|screen| notch::frame_of(&screen)));
        let near = inside || screen.is_some_and(|screen| touches(side, (point.x, point.y), screen));
        if NEAR[index].swap(near, Ordering::Relaxed) != near {
            let _ = app.emit_to(label, EDGE_NEAR, near);
        }
    }
}

fn side_of(window: &WebviewWindow) -> Result<Side, String> {
    match window.label() {
        SPACES => Ok(Side::LeftMiddle),
        ACTIONS => Ok(Side::RightMiddle),
        _ => Err("only the spaces and the actions sit at the edge".into()),
    }
}

fn fitted((width, height): (f64, f64), (width_room, height_room): (f64, f64)) -> (f64, f64) {
    let fit = |value: f64, min: f64, max: f64, room: f64| {
        let value = if value.is_finite() { value } else { min };
        value.clamp(min, max.min(room).max(min))
    };
    (
        fit(width, EDGE_MIN.0, EDGE_MAX.0, width_room),
        fit(height, EDGE_MIN.1, EDGE_MAX.1, height_room),
    )
}

#[tauri::command]
pub(crate) fn place_edge(window: WebviewWindow, width: f64, height: f64) -> Result<(), String> {
    let side = side_of(&window)?;
    let panel = window.app_handle().get_webview_window(PANEL);
    let fit =
        |width_room: f64, height_room: f64| fitted((width, height), (width_room, height_room));
    if notch::pin(&window, panel.as_ref(), fit, 0.0, side) {
        return Ok(());
    }
    let size = fitted((width, height), EDGE_MAX);
    window
        .set_size(tauri::LogicalSize::new(size.0, size.1))
        .map_err(|error| error.to_string())?;
    if notch::show_quietly(&window) {
        return Ok(());
    }
    window.show().map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) fn hide_edge(window: WebviewWindow) -> Result<(), String> {
    side_of(&window)?;
    window.hide().map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) fn focus_edge(window: WebviewWindow) -> Result<(), String> {
    side_of(&window)?;
    notch::note_front();
    window.set_focus().map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) fn release_edge(window: WebviewWindow) -> Result<(), String> {
    side_of(&window)?;
    notch::give_back();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{EDGE_MAX, EDGE_MIN, fitted, touches};
    use crate::notch::{Frame, Side};

    const SCREEN: Frame = Frame {
        x: 100.0,
        y: 0.0,
        width: 1000.0,
        height: 800.0,
    };

    #[test]
    fn is_touched_only_at_its_own_edge_around_the_middle() {
        assert!(touches(Side::LeftMiddle, (100.0, 400.0), SCREEN));
        assert!(touches(Side::LeftMiddle, (101.5, 210.0), SCREEN));
        assert!(!touches(Side::LeftMiddle, (103.0, 400.0), SCREEN));
        assert!(!touches(Side::LeftMiddle, (100.0, 150.0), SCREEN));
        assert!(!touches(Side::LeftMiddle, (1099.0, 400.0), SCREEN));
        assert!(touches(Side::RightMiddle, (1099.0, 400.0), SCREEN));
        assert!(!touches(Side::RightMiddle, (1099.0, 700.0), SCREEN));
        assert!(!touches(Side::RightMiddle, (100.0, 400.0), SCREEN));
    }

    #[test]
    fn keeps_the_edge_between_its_least_and_most_and_inside_the_screen() {
        assert_eq!(fitted((16.0, 90.0), (1000.0, 800.0)), (16.0, 90.0));
        assert_eq!(fitted((2.0, 2.0), (1000.0, 800.0)), EDGE_MIN);
        assert_eq!(fitted((900.0, 2000.0), (1000.0, 800.0)), EDGE_MAX);
        assert_eq!(fitted((280.0, 600.0), (1000.0, 400.0)), (280.0, 400.0));
        assert_eq!(
            fitted((f64::NAN, f64::INFINITY), (1000.0, 800.0)).0,
            EDGE_MIN.0
        );
    }
}
