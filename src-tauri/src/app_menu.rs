use tauri::menu::{Menu, MenuEvent, MenuItem, MenuItemKind, PredefinedMenuItem};
use tauri::{AppHandle, Wry};

const SETTINGS_ITEM: &str = "settings";
const SETTINGS_PLACE: usize = 1;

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

pub fn on_event(app: &AppHandle, event: MenuEvent) {
    if event.id() == SETTINGS_ITEM {
        if let Err(error) = crate::bring_forward(app, crate::SETTINGS) {
            eprintln!("[jarvis] could not open the settings: {error}");
        }
    }
}
