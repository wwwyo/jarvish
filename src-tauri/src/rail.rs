use tauri::{AppHandle, Manager, WebviewWindow};

use crate::PANEL;
use crate::notch::{self, Side};
pub(crate) use crate::shared::RAIL;

const RAIL_MARGIN: f64 = 4.0;
const RAIL_MIN: (f64, f64) = (12.0, 24.0);
const RAIL_MAX: (f64, f64) = (360.0, 720.0);

fn only_rail(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == RAIL {
        Ok(())
    } else {
        Err("only the list of windows is placed here".into())
    }
}

fn fitted((width, height): (f64, f64), (width_room, height_room): (f64, f64)) -> (f64, f64) {
    let fit = |value: f64, min: f64, max: f64, room: f64| {
        let value = if value.is_finite() { value } else { min };
        value.clamp(min, max.min(room).max(min))
    };
    (
        fit(width, RAIL_MIN.0, RAIL_MAX.0, width_room),
        fit(height, RAIL_MIN.1, RAIL_MAX.1, height_room),
    )
}

#[tauri::command]
pub(crate) fn place_rail(window: WebviewWindow, width: f64, height: f64) -> Result<(), String> {
    only_rail(&window)?;
    let panel = window.app_handle().get_webview_window(PANEL);
    let fit =
        |width_room: f64, height_room: f64| fitted((width, height), (width_room, height_room));
    if notch::pin(&window, panel.as_ref(), fit, RAIL_MARGIN, Side::LeftMiddle) {
        return Ok(());
    }
    let size = fitted((width, height), RAIL_MAX);
    window
        .set_size(tauri::LogicalSize::new(size.0, size.1))
        .map_err(|error| error.to_string())?;
    window.show().map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) fn hide_rail(window: WebviewWindow) -> Result<(), String> {
    only_rail(&window)?;
    window.hide().map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) fn focus_rail(window: WebviewWindow) -> Result<(), String> {
    only_rail(&window)?;
    notch::note_front();
    window.set_focus().map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) fn release_rail(window: WebviewWindow) -> Result<(), String> {
    only_rail(&window)?;
    notch::give_back();
    Ok(())
}

#[cfg(target_os = "macos")]
pub(crate) fn watch_pointer(app: AppHandle) {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Duration;

    use tauri::Emitter;

    use crate::shared::RAIL_POINTER;

    const LOOK_EVERY: Duration = Duration::from_millis(100);
    static OVER: AtomicBool = AtomicBool::new(false);

    std::thread::spawn(move || {
        loop {
            std::thread::sleep(LOOK_EVERY);
            let handle = app.clone();
            let looked = app.run_on_main_thread(move || {
                let Some(rail) = handle.get_webview_window(RAIL) else {
                    return;
                };
                let Some(over) = notch::pointer_over(&rail) else {
                    return;
                };
                if OVER.swap(over, Ordering::Relaxed) != over {
                    let _ = handle.emit_to(RAIL, RAIL_POINTER, over);
                }
            });
            if looked.is_err() {
                return;
            }
        }
    });
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn watch_pointer(_app: AppHandle) {}

#[cfg(test)]
mod tests {
    use super::{RAIL_MAX, RAIL_MIN, fitted};

    #[test]
    fn keeps_the_list_between_its_least_and_most_and_inside_the_screen() {
        assert_eq!(fitted((16.0, 90.0), (1000.0, 800.0)), (16.0, 90.0));
        assert_eq!(fitted((2.0, 2.0), (1000.0, 800.0)), RAIL_MIN);
        assert_eq!(fitted((900.0, 2000.0), (1000.0, 800.0)), RAIL_MAX);
        assert_eq!(fitted((280.0, 600.0), (1000.0, 400.0)), (280.0, 400.0));
        assert_eq!(
            fitted((f64::NAN, f64::INFINITY), (1000.0, 800.0)).0,
            RAIL_MIN.0
        );
    }
}
