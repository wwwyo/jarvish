use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde::Deserialize;
use tauri::utils::config::WindowEffectsConfig;
use tauri::window::{Effect, EffectState};
use tauri::{
    AppHandle, LogicalSize, Manager, Monitor, PhysicalPosition, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

use crate::line_log::LineLog;
use crate::one_window::{Opened, open_once};
use crate::{PANEL, bring_forward, data_dir, space_name};

use crate::shared::CONTEXT_WIDTH;
pub(crate) use crate::shared::{CONTEXT, SPACE_WIDTH};

const CONTEXT_PAGE: &str = "context.html";
const FIRST_HEIGHT: f64 = 240.0;
const BESIDE_MIN: (f64, f64) = (280.0, 120.0);
const NOTCH_ROOM: (f64, f64) = (480.0, 200.0);
const GAP: f64 = 12.0;
const STEP: f64 = 28.0;

static ASKED: LazyLock<Mutex<HashMap<String, Instant>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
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

    pub(crate) fn contains(&self, (x, y): (f64, f64)) -> bool {
        x >= self.x && x <= self.right() && y >= self.y && y <= self.bottom()
    }

    fn overlaps(&self, other: &Rect) -> bool {
        self.x < other.right()
            && other.x < self.right()
            && self.y < other.bottom()
            && other.y < self.bottom()
    }
}

const LOGGED: Duration = Duration::from_secs(10);

fn since_asked(label: &str) -> Option<Duration> {
    ASKED
        .lock()
        .ok()
        .and_then(|asked| asked.get(label).map(Instant::elapsed))
}

fn log(label: &str, what: &str) {
    let line = match since_asked(label) {
        Some(since) => format!("{label}: {what} at {} ms", since.as_millis()),
        None => format!("{label}: {what}"),
    };
    LineLog::at(&data_dir(), "windows.log").line(&line);
}

pub(crate) fn make(
    app: &AppHandle,
    label: &str,
    page: &str,
    title: &str,
    width: f64,
) -> Result<WebviewWindow, String> {
    if let Ok(mut asked) = ASKED.lock() {
        asked.retain(|_, at| at.elapsed() < LOGGED);
        asked.insert(label.to_string(), Instant::now());
    }
    log(label, "asked for");
    let (size, at) = placed(app, label, width, FIRST_HEIGHT)?;
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App(page.into()))
        .title(title)
        .inner_size(size.0, size.1)
        .min_inner_size(BESIDE_MIN.0, BESIDE_MIN.1)
        .visible(false)
        .transparent(true)
        .theme(Some(theme(label)))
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
    made.set_position(at).map_err(|error| error.to_string())?;
    bring_forward(app, label)?;
    log(label, "shown");
    Ok(made)
}

fn placed(
    app: &AppHandle,
    label: &str,
    width: f64,
    height: f64,
) -> Result<((f64, f64), PhysicalPosition<i32>), String> {
    let monitor = monitor(app, None)?;
    let scale = monitor.scale_factor();
    let work = monitor.work_area();
    let area = (
        f64::from(work.size.width) / scale,
        f64::from(work.size.height) / scale,
    );
    let origin = (f64::from(work.position.x), f64::from(work.position.y));
    let size = sized(area, width, height);
    let (x, y) = beside(area, &taken(app, label, scale, origin), size);
    let at = PhysicalPosition::new(
        (origin.0 + x * scale).round() as i32,
        (origin.1 + y * scale).round() as i32,
    );
    Ok((size, at))
}

#[tauri::command]
pub(crate) async fn open_context(app: AppHandle, title: String) -> Result<(), String> {
    let opened = open_once(
        || app.get_webview_window(CONTEXT).is_some(),
        || make(&app, CONTEXT, CONTEXT_PAGE, &title, CONTEXT_WIDTH).map(|_| ()),
    )?;
    match opened {
        Opened::Made => Ok(()),
        Opened::AlreadyOpen => bring_forward(&app, CONTEXT),
    }
}

#[tauri::command]
pub(crate) fn fit_beside(window: WebviewWindow, width: f64, height: f64) -> Result<(), String> {
    if window.label() != CONTEXT && space_name(window.label()).is_none() {
        return Err("only a window beside the panel is fitted".into());
    }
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
            height.min(room).max(BESIDE_MIN.1),
        ))
        .map_err(|error| error.to_string())
}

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

fn taken(app: &AppHandle, label: &str, scale: f64, origin: (f64, f64)) -> Vec<Rect> {
    app.webview_windows()
        .into_iter()
        .filter(|(other, _)| other != label)
        .filter(|(other, _)| other == CONTEXT || space_name(other).is_some())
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

fn theme(label: &str) -> tauri::Theme {
    if space_name(label).is_some() {
        tauri::Theme::Light
    } else {
        tauri::Theme::Dark
    }
}

pub(crate) fn sized(area: (f64, f64), width: f64, height: f64) -> (f64, f64) {
    let fit = |value: f64, min: f64, room: f64| {
        let value = if value.is_finite() { value } else { min };
        value.clamp(min, (room - 2.0 * GAP).max(min))
    };
    (
        fit(width, BESIDE_MIN.0, area.0),
        fit(height, BESIDE_MIN.1, area.1),
    )
}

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
    use super::{BESIDE_MIN, CONTEXT, GAP, NOTCH_ROOM, Rect, STEP, beside, sized, theme};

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
        assert_eq!(sized(AREA, 10.0, 10.0), BESIDE_MIN);
        assert_eq!(
            sized(AREA, 4000.0, 4000.0),
            (AREA.0 - 2.0 * GAP, AREA.1 - 2.0 * GAP)
        );
        assert_eq!(
            sized(AREA, f64::NAN, f64::INFINITY),
            (BESIDE_MIN.0, BESIDE_MIN.1)
        );
    }

    #[test]
    fn puts_new_windows_right_of_the_notch_then_left_then_under_it_without_covering_any() {
        let size = (420.0, 300.0);
        let room_x = (AREA.0 - NOTCH_ROOM.0) / 2.0;
        let first = beside(AREA, &[], size);
        assert_eq!(first, (room_x + NOTCH_ROOM.0 + GAP, GAP));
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

    #[test]
    fn draws_spaces_light_and_the_context_dark() {
        assert_eq!(theme("space-tokyo-weather"), tauri::Theme::Light);
        assert_eq!(theme(CONTEXT), tauri::Theme::Dark);
    }
}
