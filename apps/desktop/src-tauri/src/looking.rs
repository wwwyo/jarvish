use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, WebviewWindow};

use crate::edge::ACTIONS;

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
    card: Option<Card>,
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
    Looking { card }
}
