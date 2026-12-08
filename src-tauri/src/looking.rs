use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, WebviewWindow};

use crate::edge::ACTIONS;
use crate::space_name;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum CardKind {
    Action,
    Inbox,
    Past,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct Card {
    kind: CardKind,
    id: String,
}

#[derive(Default)]
pub(crate) struct Shown(Mutex<Option<Card>>);

#[derive(Serialize)]
pub(crate) struct Looking {
    space: Option<String>,
    card: Option<Card>,
}

#[derive(Default)]
pub(crate) struct Clicked(Mutex<Vec<String>>);

impl Clicked {
    pub(crate) fn note(&self, label: &str) {
        if let Ok(mut order) = self.0.lock() {
            order.retain(|it| it != label);
            order.push(label.to_string());
        }
    }

    pub(crate) fn forget(&self, label: &str) {
        if let Ok(mut order) = self.0.lock() {
            order.retain(|it| it != label);
        }
    }

    fn order(&self) -> Vec<String> {
        self.0.lock().map(|order| order.clone()).unwrap_or_default()
    }
}

#[tauri::command]
pub(crate) fn show_card(window: WebviewWindow, card: Option<Card>) -> Result<(), String> {
    if window.label() != ACTIONS {
        return Err("only the actions show a card beside the list".into());
    }
    if let Ok(mut shown) = window.state::<Shown>().0.lock() {
        *shown = card;
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn looking(app: AppHandle) -> Looking {
    let card = app
        .state::<Shown>()
        .0
        .lock()
        .ok()
        .and_then(|shown| shown.clone());
    Looking {
        space: looking_space(&app),
        card,
    }
}

fn looking_space(app: &AppHandle) -> Option<String> {
    let seen: Vec<String> = app
        .webview_windows()
        .into_iter()
        .filter(|(label, window)| space_name(label).is_some() && in_sight(window))
        .map(|(label, _)| label)
        .collect();
    let order = app.state::<Clicked>().order();
    chosen(&order, &seen)
        .and_then(space_name)
        .map(str::to_string)
}

fn chosen<'a>(clicked: &[String], seen: &'a [String]) -> Option<&'a str> {
    seen.iter()
        .max_by_key(|label| {
            let rank = clicked.iter().position(|it| it == *label);
            (rank, std::cmp::Reverse(label.as_str()))
        })
        .map(String::as_str)
}

#[cfg(target_os = "macos")]
fn in_sight(window: &WebviewWindow) -> bool {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSWindow, NSWindowOcclusionState};

    if MainThreadMarker::new().is_none() {
        return false;
    }
    let Ok(pointer) = window.ns_window() else {
        return false;
    };
    // SAFETY: Tauri's window on macOS is an NSWindow, alive as long as `window` is.
    let ns_window: &NSWindow = unsafe { &*pointer.cast() };
    ns_window.isVisible()
        && !ns_window.isMiniaturized()
        && ns_window.isOnActiveSpace()
        && ns_window
            .occlusionState()
            .contains(NSWindowOcclusionState::Visible)
}

#[cfg(not(target_os = "macos"))]
fn in_sight(window: &WebviewWindow) -> bool {
    window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(true)
}

#[cfg(test)]
mod tests {
    use super::{Clicked, chosen};

    fn labels(names: &[&str]) -> Vec<String> {
        names.iter().map(|name| name.to_string()).collect()
    }

    #[test]
    fn picks_the_space_in_sight_clicked_last() {
        let clicked = labels(&["space-a", "space-b", "space-c"]);
        assert_eq!(
            chosen(&clicked, &labels(&["space-a", "space-b"])),
            Some("space-b")
        );
        assert_eq!(chosen(&clicked, &labels(&["space-a"])), Some("space-a"));
        assert_eq!(chosen(&clicked, &[]), None);
    }

    #[test]
    fn prefers_a_clicked_space_and_picks_the_same_one_among_those_never_clicked() {
        let clicked = labels(&["space-b"]);
        assert_eq!(
            chosen(&clicked, &labels(&["space-c", "space-b", "space-a"])),
            Some("space-b")
        );
        assert_eq!(
            chosen(&[], &labels(&["space-c", "space-a"])),
            Some("space-a")
        );
        assert_eq!(
            chosen(&[], &labels(&["space-a", "space-c"])),
            Some("space-a")
        );
    }

    #[test]
    fn keeps_the_order_of_the_last_click_and_forgets_a_closed_window() {
        let clicked = Clicked::default();
        clicked.note("space-a");
        clicked.note("space-b");
        clicked.note("space-a");
        assert_eq!(clicked.order(), labels(&["space-b", "space-a"]));
        clicked.forget("space-a");
        assert_eq!(clicked.order(), labels(&["space-b"]));
    }
}
