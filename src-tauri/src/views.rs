// The windows beside the panel: a subject's window for the UI pieces and visuals Jarvis shows (app/canvas.html,
// one per subject, `view-<name>`) and the context window opened from the panel's meter (app/context.html). Each is
// shown the moment it is asked for, on the same glass as the settings window, at the width its page will want and a
// first height, beside the notch's open card: in the free room right of it, left of it or under it, never over
// another of these windows. Its page draws the wave while what it shows is made, then measures it and asks for that
// height (fit_view); the window keeps its place and takes the height, and a wider width when a visual needs it.
//
// It used to be made hidden until its page had measured. A hidden page draws no frames, so the measuring waited for
// nothing and the window came only when a two-second wait ran out. How long each step takes now goes to
// windows.log in the data folder (debug mode's debug_logs reads it): asked, made, shown, the page's first size and
// each size after, in milliseconds from when it was asked for.
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use tauri::utils::config::WindowEffectsConfig;
use tauri::window::{Effect, EffectState};
use tauri::{
    AppHandle, LogicalSize, Manager, Monitor, PhysicalPosition, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

use crate::line_log::LineLog;
use crate::{PANEL, bring_forward, data_dir, view_name};

/// The context window (app/context.html): what fills the conversation's context.
pub(crate) const CONTEXT: &str = "context";
const CONTEXT_PAGE: &str = "context.html";
/// The context window's width, as its page asks for it (app/ContextWindow.tsx, WIDTH).
const CONTEXT_WIDTH: f64 = 400.0;
/// The width a subject's window takes when nothing says what it will show: UI pieces (app/use-fit.ts, viewWidth).
pub(crate) const VIEW_WIDTH: f64 = 420.0;
/// The height a window is first shown at, before its page has measured what it shows, in points.
const FIRST_HEIGHT: f64 = 240.0;
const VIEW_MIN: (f64, f64) = (280.0, 120.0);
/// The room kept free at the top centre of the screen for the notch's open card, in points.
const NOTCH_ROOM: (f64, f64) = (480.0, 200.0);
/// The space between a window and what it sits beside, and from the screen's edges, in points.
const GAP: f64 = 12.0;
/// How far each window is set off from the last when no free room is left, in points.
const STEP: f64 = 28.0;

/// When each window beside the panel was asked for, by label, for windows.log.
static ASKED: LazyLock<Mutex<HashMap<String, Instant>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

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

/// How long the page's sizes go to windows.log after the window was asked for.
const LOGGED: Duration = Duration::from_secs(10);

fn since_asked(label: &str) -> Option<Duration> {
    ASKED
        .lock()
        .ok()
        .and_then(|asked| asked.get(label).map(Instant::elapsed))
}

/// Adds a line to windows.log: what happened to the window `label`, with the milliseconds since it was asked for.
fn log(label: &str, what: &str) {
    let line = match since_asked(label) {
        Some(since) => format!("{label}: {what} at {} ms", since.as_millis()),
        None => format!("{label}: {what}"),
    };
    LineLog::at(&data_dir(), "windows.log").line(&line);
}

/// Makes a window beside the panel and shows it at once, `width` wide and FIRST_HEIGHT high, beside the notch:
/// see-through, with its title bar over the page and the desktop drawn behind it as glass, as the settings window
/// is. Its page fills it and asks for its height.
pub(crate) fn make(
    app: &AppHandle,
    label: &str,
    page: &str,
    title: &str,
    width: f64,
) -> Result<WebviewWindow, String> {
    if let Ok(mut asked) = ASKED.lock() {
        // Only the last few seconds are logged, so older entries go (one per window asked for since).
        asked.retain(|_, at| at.elapsed() < LOGGED);
        asked.insert(label.to_string(), Instant::now());
    }
    log(label, "asked for");
    let monitor = monitor(app, None)?;
    let scale = monitor.scale_factor();
    let work = monitor.work_area();
    let area = (
        f64::from(work.size.width) / scale,
        f64::from(work.size.height) / scale,
    );
    let origin = (f64::from(work.position.x), f64::from(work.position.y));
    let size = sized(area, width, FIRST_HEIGHT);
    let (x, y) = beside(area, &taken(app, label, scale, origin), size);
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App(page.into()))
        .title(title)
        .inner_size(size.0, size.1)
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
    log(label, "made");
    // Placed in physical pixels on the notch's display before it is first seen, so it never shows elsewhere first.
    made.set_position(PhysicalPosition::new(
        (origin.0 + x * scale).round() as i32,
        (origin.1 + y * scale).round() as i32,
    ))
    .map_err(|error| error.to_string())?;
    bring_forward(app, label)?;
    log(label, "shown");
    Ok(made)
}

/// Opens the context window, or brings it to the front when it is open already.
#[tauri::command]
pub(crate) async fn open_context(app: AppHandle, title: String) -> Result<(), String> {
    if app.get_webview_window(CONTEXT).is_some() {
        return bring_forward(&app, CONTEXT);
    }
    make(&app, CONTEXT, CONTEXT_PAGE, &title, CONTEXT_WIDTH).map(|_| ())
}

/// Sizes a window beside the panel to what its page shows, in points: it keeps its place, its height follows the
/// page and its width grows when the page needs more (a visual came in after it was shown narrow).
#[tauri::command]
pub(crate) fn fit_view(window: WebviewWindow, width: f64, height: f64) -> Result<(), String> {
    if window.label() != CONTEXT && view_name(window.label()).is_none() {
        return Err("only a window beside the panel is fitted".into());
    }
    // What the page asks for while it first fills; later sizes (a visual that grows) are left out.
    if since_asked(window.label()).is_some_and(|since| since < LOGGED) {
        log(
            window.label(),
            &format!("the page asked for {}x{}", width.round(), height.round()),
        );
    }
    let monitor = window
        .current_monitor()
        .map_err(|error| error.to_string())?
        .map_or_else(|| monitor(window.app_handle(), Some(&window)), Ok)?;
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
fn monitor(app: &AppHandle, window: Option<&WebviewWindow>) -> Result<Monitor, String> {
    let panel = app.get_webview_window(PANEL);
    let Some(reference) = panel.as_ref().or(window) else {
        return app
            .primary_monitor()
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "no display".into());
    };
    reference
        .current_monitor()
        .map_err(|error| error.to_string())?
        .or(reference
            .primary_monitor()
            .map_err(|error| error.to_string())?)
        .ok_or_else(|| "no display".into())
}

/// Where the other windows beside the panel are now, in points from the work area's top left.
fn taken(app: &AppHandle, label: &str, scale: f64, origin: (f64, f64)) -> Vec<Rect> {
    app.webview_windows()
        .into_iter()
        .filter(|(other, _)| other != label)
        .filter(|(other, _)| other == CONTEXT || view_name(other).is_some())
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
