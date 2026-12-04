// The Jarvis menu in the Mac's menu bar: macOS's usual app menu (About, Services, Hide, Quit) with Settings… (⌘,)
// under About, as Mac apps have it, opening the settings window. Its words are in English like the rest of that
// menu, which Tauri and macOS name.

use tauri::menu::{Menu, MenuEvent, MenuItem, MenuItemKind, PredefinedMenuItem};
use tauri::{AppHandle, Wry};

/// The Settings… item's id, which `on_event` answers.
const SETTINGS_ITEM: &str = "settings";
/// Where Settings… goes in the app menu: a line under About, then the item, so it sits apart like on other apps.
const SETTINGS_PLACE: usize = 1;

/// Tauri's default menu with Settings… (⌘,) put under About in the app menu (the first one on the Mac).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn build(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let menu = Menu::default(app)?;
    if let Some(MenuItemKind::Submenu(app_menu)) = menu.items()?.into_iter().next() {
        let settings =
            MenuItem::with_id(app, SETTINGS_ITEM, "Settings…", true, Some("CmdOrCtrl+,"))?;
        app_menu.insert_items(
            &[&PredefinedMenuItem::separator(app)?, &settings],
            SETTINGS_PLACE,
        )?;
    }
    Ok(menu)
}

/// Settings… brings the settings window to the front, as the panel's own way to it does.
pub fn on_event(app: &AppHandle, event: MenuEvent) {
    if event.id() == SETTINGS_ITEM {
        if let Err(error) = crate::bring_forward(app, crate::SETTINGS) {
            eprintln!("[jarvis] could not open the settings: {error}");
        }
    }
}
