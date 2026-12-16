use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Sender, channel};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use crate::shared::SPACE_POINT;
use crate::{PANEL, space_name};

const FIND_WAIT: Duration = Duration::from_millis(200);
const ANSWER_WAIT: Duration = Duration::from_millis(400);

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct Part {
    #[serde(rename = "ref", skip_serializing_if = "Option::is_none")]
    reference: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    component: Option<String>,
    text: String,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub(crate) struct Answer {
    frame: String,
    parts: Vec<Part>,
}

#[derive(Serialize)]
pub(crate) struct Pointed {
    space: String,
    frame: String,
    parts: Vec<Part>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub(crate) struct ScreenPoint {
    x: f64,
    y: f64,
}

#[derive(Serialize)]
pub(crate) struct Pointing {
    pointed: Option<Pointed>,
    pointer: Option<ScreenPoint>,
}

#[derive(Debug, PartialEq)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
enum Under {
    Space(String, f64, f64),
    Own,
    Other(ScreenPoint),
}

#[derive(Clone, Serialize)]
struct Point {
    ask: u64,
    x: f64,
    y: f64,
}

struct Asked {
    ask: u64,
    label: String,
    answer: Sender<Answer>,
}

#[derive(Default)]
pub(crate) struct Points {
    next: AtomicU64,
    asked: Mutex<Option<Asked>>,
}

impl Points {
    fn ask(&self, label: &str, answer: Sender<Answer>) -> u64 {
        let ask = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        if let Ok(mut asked) = self.asked.lock() {
            *asked = Some(Asked {
                ask,
                label: label.to_string(),
                answer,
            });
        }
        ask
    }

    fn take(&self, ask: u64, label: &str) -> Option<Sender<Answer>> {
        let mut asked = self.asked.lock().ok()?;
        let fits = asked
            .as_ref()
            .is_some_and(|it| it.ask == ask && it.label == label && space_name(label).is_some());
        if !fits {
            return None;
        }
        asked.take().map(|it| it.answer)
    }

    fn forget(&self, ask: u64) {
        if let Ok(mut asked) = self.asked.lock()
            && asked.as_ref().is_some_and(|it| it.ask == ask)
        {
            *asked = None;
        }
    }
}

/// What the pointer is on as the owner finishes speaking: a space's frame, or, only when it is on no window of
/// Jarvis's own, where it is on the screen (points from the top left of the main display, as windows are placed).
#[tauri::command]
pub(crate) async fn pointed(window: WebviewWindow) -> Result<Pointing, String> {
    if window.label() != PANEL {
        return Err("only the panel asks what the pointer is on".into());
    }
    let app = window.app_handle().clone();
    let (pointed, pointer) = match under_pointer(&app).await {
        Some(Under::Space(label, x, y)) => (in_space(&app, label, x, y).await, None),
        Some(Under::Other(point)) => (None, Some(point)),
        Some(Under::Own) | None => (None, None),
    };
    Ok(Pointing { pointed, pointer })
}

async fn in_space(app: &AppHandle, label: String, x: f64, y: f64) -> Option<Pointed> {
    let space = space_name(&label)?.to_string();
    let points = app.state::<Points>();
    let (sender, receiver) = channel();
    let ask = points.ask(&label, sender);
    if app
        .emit_to(label.as_str(), SPACE_POINT, Point { ask, x, y })
        .is_err()
    {
        points.forget(ask);
        return None;
    }
    let answer = tauri::async_runtime::spawn_blocking(move || receiver.recv_timeout(ANSWER_WAIT))
        .await
        .ok()
        .and_then(Result::ok);
    points.forget(ask);
    answer.map(|Answer { frame, parts }| Pointed {
        space,
        frame,
        parts,
    })
}

#[tauri::command]
pub(crate) fn point_answer(
    window: WebviewWindow,
    ask: u64,
    answer: Option<Answer>,
) -> Result<(), String> {
    let Some(sender) = window.state::<Points>().take(ask, window.label()) else {
        return Err("no question was asked of this window".into());
    };
    if let Some(answer) = answer {
        let _ = sender.send(answer);
    }
    Ok(())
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
    let own = app
        .webview_windows()
        .into_iter()
        .find_map(|(label, window)| {
            let pointer = window.ns_window().ok()?;
            // SAFETY: Tauri's window on macOS is an NSWindow, alive as long as `window` is.
            let ns_window: &NSWindow = unsafe { &*pointer.cast() };
            if ns_window.windowNumber() != number {
                return None;
            }
            if space_name(&label).is_none() {
                return Some(Under::Own);
            }
            let local = ns_window.convertPointFromScreen(at);
            let height = ns_window.contentView()?.frame().size.height;
            Some(Under::Space(label, local.x, height - local.y))
        });
    if own.is_some() {
        return own;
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
    use std::sync::mpsc::channel;

    use super::{Points, ScreenPoint, from_top};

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

    #[test]
    fn takes_an_answer_only_from_the_space_window_it_asked() {
        let points = Points::default();
        let (sender, _receiver) = channel();
        let ask = points.ask("space-a", sender);
        assert!(points.take(ask, "space-b").is_none());
        assert!(points.take(ask + 1, "space-a").is_none());
        assert!(points.take(ask, "space-a").is_some());
        assert!(points.take(ask, "space-a").is_none());
    }

    #[test]
    fn takes_no_answer_from_a_window_that_is_not_a_space() {
        let points = Points::default();
        let (sender, _receiver) = channel();
        let ask = points.ask("panel", sender);
        assert!(points.take(ask, "panel").is_none());
    }

    #[test]
    fn forgets_only_the_question_it_names() {
        let points = Points::default();
        let (first, _one) = channel();
        let older = points.ask("space-a", first);
        let (second, _two) = channel();
        let newer = points.ask("space-a", second);
        points.forget(older);
        assert!(points.take(newer, "space-a").is_some());
    }
}
