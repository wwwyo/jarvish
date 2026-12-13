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

#[tauri::command]
pub(crate) async fn pointed(window: WebviewWindow) -> Result<Option<Pointed>, String> {
    if window.label() != PANEL {
        return Err("only the panel asks what the pointer is on".into());
    }
    let app = window.app_handle().clone();
    let Some((label, x, y)) = under_pointer(&app).await else {
        return Ok(None);
    };
    let Some(space) = space_name(&label).map(str::to_string) else {
        return Ok(None);
    };
    let points = app.state::<Points>();
    let (sender, receiver) = channel();
    let ask = points.ask(&label, sender);
    if app
        .emit_to(label.as_str(), SPACE_POINT, Point { ask, x, y })
        .is_err()
    {
        points.forget(ask);
        return Ok(None);
    }
    let answer = tauri::async_runtime::spawn_blocking(move || receiver.recv_timeout(ANSWER_WAIT))
        .await
        .ok()
        .and_then(Result::ok);
    points.forget(ask);
    Ok(answer.map(|Answer { frame, parts }| Pointed {
        space,
        frame,
        parts,
    }))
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

async fn under_pointer(app: &AppHandle) -> Option<(String, f64, f64)> {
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
fn find(app: &AppHandle) -> Option<(String, f64, f64)> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSEvent, NSWindow};

    let mtm = MainThreadMarker::new()?;
    let at = NSEvent::mouseLocation();
    let number = NSWindow::windowNumberAtPoint_belowWindowWithWindowNumber(at, 0, mtm);
    app.webview_windows()
        .into_iter()
        .find_map(|(label, window)| {
            space_name(&label)?;
            let pointer = window.ns_window().ok()?;
            // SAFETY: Tauri's window on macOS is an NSWindow, alive as long as `window` is.
            let ns_window: &NSWindow = unsafe { &*pointer.cast() };
            if ns_window.windowNumber() != number {
                return None;
            }
            let local = ns_window.convertPointFromScreen(at);
            let height = ns_window.contentView()?.frame().size.height;
            Some((label, local.x, height - local.y))
        })
}

#[cfg(not(target_os = "macos"))]
fn find(_app: &AppHandle) -> Option<(String, f64, f64)> {
    None
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc::channel;

    use super::Points;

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
