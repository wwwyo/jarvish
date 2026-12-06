use tauri::{Manager, WebviewWindow};

use crate::PANEL;
use crate::notch::{self, Side};
pub(crate) use crate::shared::SPACES;

const SPACES_MIN: (f64, f64) = (12.0, 24.0);
const SPACES_MAX: (f64, f64) = (360.0, 720.0);

fn only_spaces(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == SPACES {
        Ok(())
    } else {
        Err("only the list of spaces is placed here".into())
    }
}

fn fitted((width, height): (f64, f64), (width_room, height_room): (f64, f64)) -> (f64, f64) {
    let fit = |value: f64, min: f64, max: f64, room: f64| {
        let value = if value.is_finite() { value } else { min };
        value.clamp(min, max.min(room).max(min))
    };
    (
        fit(width, SPACES_MIN.0, SPACES_MAX.0, width_room),
        fit(height, SPACES_MIN.1, SPACES_MAX.1, height_room),
    )
}

#[tauri::command]
pub(crate) fn place_spaces(window: WebviewWindow, width: f64, height: f64) -> Result<(), String> {
    only_spaces(&window)?;
    let panel = window.app_handle().get_webview_window(PANEL);
    let fit =
        |width_room: f64, height_room: f64| fitted((width, height), (width_room, height_room));
    if notch::pin(&window, panel.as_ref(), fit, 0.0, Side::LeftMiddle) {
        return Ok(());
    }
    let size = fitted((width, height), SPACES_MAX);
    window
        .set_size(tauri::LogicalSize::new(size.0, size.1))
        .map_err(|error| error.to_string())?;
    window.show().map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) fn hide_spaces(window: WebviewWindow) -> Result<(), String> {
    only_spaces(&window)?;
    window.hide().map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) fn focus_spaces(window: WebviewWindow) -> Result<(), String> {
    only_spaces(&window)?;
    notch::note_front();
    window.set_focus().map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) fn release_spaces(window: WebviewWindow) -> Result<(), String> {
    only_spaces(&window)?;
    notch::give_back();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{SPACES_MAX, SPACES_MIN, fitted};

    #[test]
    fn keeps_the_list_between_its_least_and_most_and_inside_the_screen() {
        assert_eq!(fitted((16.0, 90.0), (1000.0, 800.0)), (16.0, 90.0));
        assert_eq!(fitted((2.0, 2.0), (1000.0, 800.0)), SPACES_MIN);
        assert_eq!(fitted((900.0, 2000.0), (1000.0, 800.0)), SPACES_MAX);
        assert_eq!(fitted((280.0, 600.0), (1000.0, 400.0)), (280.0, 400.0));
        assert_eq!(
            fitted((f64::NAN, f64::INFINITY), (1000.0, 800.0)).0,
            SPACES_MIN.0
        );
    }
}
