// The windows beside the panel: a subject's window for the UI pieces and visuals Jarvis shows (app/canvas.html,
// one per subject, `view-<name>`) and the context window opened from the panel's meter (app/context.html). Each is
// made hidden, on the same glass as the settings window; its page measures what it shows and asks for that size
// (fit_view), and the first time it is placed beside the notch's open card, in the free room right of it, left of
// it or under it, never over another of these windows, and then shown. Later fits change only its height.
use std::thread;
use std::time::Duration;

use tauri::utils::config::WindowEffectsConfig;
use tauri::window::{Effect, EffectState};
use tauri::{
    AppHandle, LogicalSize, Manager, Monitor, PhysicalPosition, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

use crate::{PANEL, bring_forward, view_name};

/// The context window (app/context.html): what fills the conversation's context.
pub(crate) const CONTEXT: &str = "context";
const CONTEXT_PAGE: &str = "context.html";
/// The size a window takes when its page has not said what it needs, and the smallest it may be made, in points.
pub(crate) const VIEW_SIZE: (f64, f64) = (480.0, 360.0);
const VIEW_MIN: (f64, f64) = (280.0, 120.0);
/// The room kept free at the top centre of the screen for the notch's open card, in points.
const NOTCH_ROOM: (f64, f64) = (480.0, 200.0);
/// The space between a window and what it sits beside, and from the screen's edges, in points.
const GAP: f64 = 12.0;
/// How far each window is set off from the last when no free room is left, in points.
const STEP: f64 = 28.0;
/// How long a new window waits for its page to say its size before it is shown anyway.
const WAIT: Duration = Duration::from_secs(2);

/// A rectangle in points, from the top left of the screen's work area.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Rect {
    pub(crate) x: f64,
    pub(crate) y: f64,
    pub(crate) width: f64,
    pub(crate) height: f64,
}

impl Rect {
    fn right(&self) -> f64 {
        self.x + self.width
    }

    fn bottom(&self) -> f64 {
        self.y + self.height
    }

    fn overlaps(&self, other: &Rect) -> bool {
        self.x < other.right()
            && other.x < self.right()
            && self.y < other.bottom()
            && other.y < self.bottom()
    }
}

/// Makes a window beside the panel, hidden until its page says its size (or WAIT has passed): see-through, with
/// its title bar over the page and the desktop drawn behind it as glass, as the settings window is.
pub(crate) fn make(
    app: &AppHandle,
    label: &str,
    page: &str,
    title: &str,
) -> Result<WebviewWindow, String> {
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App(page.into()))
        .title(title)
        .inner_size(VIEW_SIZE.0, VIEW_SIZE.1)
        .min_inner_size(VIEW_MIN.0, VIEW_MIN.1)
        .visible(false)
        .transparent(true)
        .theme(Some(tauri::Theme::Dark))
        .effects(WindowEffectsConfig {
            effects: vec![Effect::LiquidGlassRegular, Effect::HudWindow],
            state: Some(EffectState::Active),
            ..Default::default()
        });
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);
    let made = builder.build().map_err(|error| error.to_string())?;
    let handle = app.clone();
    let label = label.to_string();
    thread::spawn(move || {
        thread::sleep(WAIT);
        if let Some(window) = handle.get_webview_window(&label)
            && !window.is_visible().unwrap_or(true)
        {
            let _ = fit(&window, VIEW_SIZE.0, VIEW_SIZE.1, None);
        }
    });
    Ok(made)
}

/// Opens the context window, or brings it to the front when it is open already.
#[tauri::command]
pub(crate) async fn open_context(app: AppHandle, title: String) -> Result<(), String> {
    if app.get_webview_window(CONTEXT).is_some() {
        return bring_forward(&app, CONTEXT);
    }
    make(&app, CONTEXT, CONTEXT_PAGE, &title).map(|_| ())
}

/// Sizes a window beside the panel to what its page shows, in points. The page measured its content `at` its own
/// width: a new window that is not that wide yet takes the width and waits for the page to measure again; once it
/// is, it is placed beside the notch and shown. A window already shown keeps its place and takes the height, and
/// the width only when it needs to be wider (a visual came in after it was shown narrow).
#[tauri::command]
pub(crate) fn fit_view(
    window: WebviewWindow,
    width: f64,
    height: f64,
    at: f64,
) -> Result<(), String> {
    if window.label() != CONTEXT && view_name(window.label()).is_none() {
        return Err("only a window beside the panel is fitted".into());
    }
    fit(&window, width, height, Some(at))
}

/// `at` is where the page measured; `None` (the page never did) places and shows the window as it is.
fn fit(window: &WebviewWindow, width: f64, height: f64, at: Option<f64>) -> Result<(), String> {
    let shown = window.is_visible().map_err(|error| error.to_string())?;
    if shown {
        return refit(window, width, height);
    }
    let monitor = monitor(window)?;
    let scale = monitor.scale_factor();
    let work = monitor.work_area();
    let area = (
        f64::from(work.size.width) / scale,
        f64::from(work.size.height) / scale,
    );
    let origin = (f64::from(work.position.x), f64::from(work.position.y));
    let size = sized(area, width, height);
    if at.is_some_and(|at| (at - size.0).abs() > 1.0) {
        // The page measured at another width: it measures again once the window is this wide.
        return window
            .set_size(LogicalSize::new(size.0, size.1))
            .map_err(|error| error.to_string());
    }
    let taken = taken(window, scale, origin);
    let (x, y) = beside(area, &taken, size);
    window
        .set_size(LogicalSize::new(size.0, size.1))
        .map_err(|error| error.to_string())?;
    window
        .set_position(PhysicalPosition::new(
            (origin.0 + x * scale).round() as i32,
            (origin.1 + y * scale).round() as i32,
        ))
        .map_err(|error| error.to_string())?;
    bring_forward(window.app_handle(), window.label())
}

/// A window already shown, on whichever display it is now: its place stays, its height follows the page, and its
/// width grows when the page needs more.
fn refit(window: &WebviewWindow, width: f64, height: f64) -> Result<(), String> {
    let monitor = window
        .current_monitor()
        .map_err(|error| error.to_string())?
        .map_or_else(|| self::monitor(window), Ok)?;
    let scale = window.scale_factor().map_err(|error| error.to_string())?;
    let work = monitor.work_area();
    let work_scale = monitor.scale_factor();
    let area = (
        f64::from(work.size.width) / work_scale,
        f64::from(work.size.height) / work_scale,
    );
    let now = window.inner_size().map_err(|error| error.to_string())?;
    let top = window.outer_position().map_err(|error| error.to_string())?;
    let room = area.1 - (f64::from(top.y) - f64::from(work.position.y)) / work_scale - GAP;
    let (wanted, height) = sized(area, width, height);
    window
        .set_size(LogicalSize::new(
            (f64::from(now.width) / scale).max(wanted),
            height.min(room).max(VIEW_MIN.1),
        ))
        .map_err(|error| error.to_string())
}

/// The display the notch is on, else the window's own, else the main one.
fn monitor(window: &WebviewWindow) -> Result<Monitor, String> {
    let panel = window.app_handle().get_webview_window(PANEL);
    let reference = panel.as_ref().unwrap_or(window);
    reference
        .current_monitor()
        .map_err(|error| error.to_string())?
        .or(reference
            .primary_monitor()
            .map_err(|error| error.to_string())?)
        .ok_or_else(|| "no display".into())
}

/// Where the other windows beside the panel are now, in points from the work area's top left.
fn taken(window: &WebviewWindow, scale: f64, origin: (f64, f64)) -> Vec<Rect> {
    window
        .app_handle()
        .webview_windows()
        .into_iter()
        .filter(|(label, _)| label != window.label())
        .filter(|(label, _)| label == CONTEXT || view_name(label).is_some())
        .filter(|(_, other)| other.is_visible().unwrap_or(false))
        .filter_map(|(_, other)| {
            let at = other.outer_position().ok()?;
            let size = other.outer_size().ok()?;
            Some(Rect {
                x: (f64::from(at.x) - origin.0) / scale,
                y: (f64::from(at.y) - origin.1) / scale,
                width: f64::from(size.width) / scale,
                height: f64::from(size.height) / scale,
            })
        })
        .collect()
}

/// The size the page asked for, kept within bounds and the area (less GAP all round).
pub(crate) fn sized(area: (f64, f64), width: f64, height: f64) -> (f64, f64) {
    let fit = |value: f64, min: f64, room: f64| {
        let value = if value.is_finite() { value } else { min };
        value.clamp(min, (room - 2.0 * GAP).max(min))
    };
    (
        fit(width, VIEW_MIN.0, area.0),
        fit(height, VIEW_MIN.1, area.1),
    )
}

/// Where a new window of `size` goes, in points from the work area's top left: right of the notch's room, then
/// left of it, then under it; then right of, under or left of each window already there, in turn. The first place
/// that fits on the screen and covers neither the notch's room nor another window is taken. With none free, the
/// window goes right of the notch, set off from the last by STEP for each window there.
pub(crate) fn beside(area: (f64, f64), taken: &[Rect], (width, height): (f64, f64)) -> (f64, f64) {
    let room = Rect {
        x: (area.0 - NOTCH_ROOM.0) / 2.0,
        y: 0.0,
        width: NOTCH_ROOM.0,
        height: NOTCH_ROOM.1,
    };
    let first = (room.right() + GAP, GAP);
    let mut places = vec![
        first,
        (room.x - GAP - width, GAP),
        ((area.0 - width) / 2.0, room.bottom() + GAP),
    ];
    for other in taken {
        places.push((other.right() + GAP, other.y));
        places.push((other.x, other.bottom() + GAP));
        places.push((other.x - GAP - width, other.y));
    }
    let free = |&(x, y): &(f64, f64)| {
        let rect = Rect {
            x,
            y,
            width,
            height,
        };
        x >= 0.0
            && y >= 0.0
            && rect.right() <= area.0
            && rect.bottom() <= area.1
            && !rect.overlaps(&room)
            && !taken.iter().any(|other| rect.overlaps(other))
    };
    places.into_iter().find(free).unwrap_or_else(|| {
        let step = STEP * taken.len() as f64;
        let x = (first.0 + step).min(area.0 - width - GAP).max(0.0);
        let y = (first.1 + step).min(area.1 - height - GAP).max(0.0);
        (x, y)
    })
}

#[cfg(test)]
mod tests {
    use super::{GAP, NOTCH_ROOM, Rect, STEP, VIEW_MIN, beside, sized};

    const AREA: (f64, f64) = (1512.0, 944.0);

    fn at((x, y): (f64, f64), (width, height): (f64, f64)) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn takes_the_size_the_page_needs_within_the_screen() {
        assert_eq!(sized(AREA, 420.0, 200.0), (420.0, 200.0));
        assert_eq!(sized(AREA, 10.0, 10.0), VIEW_MIN);
        assert_eq!(
            sized(AREA, 4000.0, 4000.0),
            (AREA.0 - 2.0 * GAP, AREA.1 - 2.0 * GAP)
        );
        assert_eq!(
            sized(AREA, f64::NAN, f64::INFINITY),
            (VIEW_MIN.0, VIEW_MIN.1)
        );
    }

    #[test]
    fn puts_new_windows_right_of_the_notch_then_left_then_under_it_without_covering_any() {
        let size = (420.0, 300.0);
        let room_x = (AREA.0 - NOTCH_ROOM.0) / 2.0;
        let first = beside(AREA, &[], size);
        assert_eq!(first, (room_x + NOTCH_ROOM.0 + GAP, GAP));
        // Right of the notch is taken: the next goes under that one, where it still fits.
        let one = [at(first, size)];
        let second = beside(AREA, &one, size);
        assert_eq!(second, (room_x - GAP - size.0, GAP));
        let two = [at(first, size), at(second, size)];
        let third = beside(AREA, &two, size);
        assert_eq!(third, ((AREA.0 - size.0) / 2.0, NOTCH_ROOM.1 + GAP));
        let three = [at(first, size), at(second, size), at(third, size)];
        let fourth = beside(AREA, &three, size);
        assert_eq!(fourth, (first.0, GAP + size.1 + GAP));
        let four: Vec<Rect> = [first, second, third, fourth]
            .into_iter()
            .map(|place| at(place, size))
            .collect();
        let fifth = at(beside(AREA, &four, size), size);
        assert!(four.iter().all(|other| !fifth.overlaps(other)));
    }

    #[test]
    fn sets_windows_off_from_each_other_when_no_room_is_free() {
        let size = (1400.0, 900.0);
        let crowded = [at((0.0, 0.0), AREA)];
        let place = beside(AREA, &crowded, size);
        assert_eq!(
            place,
            (
                ((AREA.0 - NOTCH_ROOM.0) / 2.0 + NOTCH_ROOM.0 + GAP + STEP)
                    .min(AREA.0 - size.0 - GAP),
                (GAP + STEP).min(AREA.1 - size.1 - GAP)
            )
        );
    }
}
