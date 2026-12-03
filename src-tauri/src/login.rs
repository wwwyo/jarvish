// Opening Jarvis when the owner logs in to their Mac: a launch agent in ~/Library/LaunchAgents that starts the
// panel at login, written when the owner turns it on (in the first-run steps or the settings window) and removed
// when they turn it off. Nothing else is changed on the Mac, and nothing here runs without the owner's switch.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// The launch agent's name, also its file's name. The same as the app's identifier, so macOS shows it as Jarvis.
const LABEL: &str = "dev.wwwyo.jarvis";

fn agent_file() -> Result<PathBuf, String> {
    let home = std::env::var_os("HOME").ok_or("no home folder")?;
    Ok(Path::new(&home)
        .join("Library/LaunchAgents")
        .join(format!("{LABEL}.plist")))
}

/// Whether Jarvis opens at login.
#[tauri::command]
pub(crate) fn start_at_login() -> Result<bool, String> {
    if !cfg!(target_os = "macos") {
        return Ok(false);
    }
    Ok(agent_file()?.is_file())
}

/// Turns opening at login on or off, and answers how it now stands.
#[tauri::command]
pub(crate) fn set_start_at_login(on: bool) -> Result<bool, String> {
    if !cfg!(target_os = "macos") {
        return Err("only on macOS".into());
    }
    let file = agent_file()?;
    if on {
        let program = std::env::current_exe().map_err(|error| error.to_string())?;
        let program = program.to_str().ok_or("the app's path is not text")?;
        // A development build lives in target/, which is rebuilt and cleaned: only the installed Jarvis.app is
        // kept for opening at login.
        if !in_app_bundle(program) {
            return Err("opening at login works only from the installed Jarvis.app".into());
        }
        if let Some(folder) = file.parent() {
            fs::create_dir_all(folder).map_err(|error| error.to_string())?;
        }
        // Written beside it first and moved into place, so a failed write never leaves half a launch agent.
        let draft = file.with_extension("plist.new");
        if let Err(error) =
            fs::write(&draft, agent(program)).and_then(|()| fs::rename(&draft, &file))
        {
            let _ = fs::remove_file(&draft);
            return Err(error.to_string());
        }
    } else {
        match fs::remove_file(&file) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.to_string()),
        }
    }
    Ok(file.is_file())
}

/// Whether the program runs from inside a macOS app bundle (`….app/Contents/MacOS/…`).
fn in_app_bundle(program: &str) -> bool {
    program.contains(".app/Contents/MacOS/")
}

/// The launch agent: start the app once at login, in the owner's own session, and leave it be after that.
fn agent(program: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{LABEL}</string>
  <key>AssociatedBundleIdentifiers</key>
  <array>
    <string>{LABEL}</string>
  </array>
  <key>ProgramArguments</key>
  <array>
    <string>{}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <false/>
  <key>LimitLoadToSessionType</key>
  <string>Aqua</string>
  <key>ProcessType</key>
  <string>Interactive</string>
</dict>
</plist>
"#,
        escaped(program)
    )
}

fn escaped(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

#[cfg(test)]
mod tests {
    use super::{LABEL, agent, in_app_bundle};

    #[test]
    fn starts_the_app_once_at_login() {
        let plist = agent("/Applications/Jarvis & Co.app/Contents/MacOS/jarvis");
        assert!(plist.contains(&format!("<string>{LABEL}</string>")));
        assert!(
            plist.contains(
                "<string>/Applications/Jarvis &amp; Co.app/Contents/MacOS/jarvis</string>"
            )
        );
        assert!(plist.contains("<key>RunAtLoad</key>\n  <true/>"));
        assert!(plist.contains("<key>KeepAlive</key>\n  <false/>"));
    }

    #[test]
    fn opens_at_login_only_from_the_installed_app() {
        assert!(in_app_bundle(
            "/Applications/Jarvis.app/Contents/MacOS/jarvis"
        ));
        assert!(!in_app_bundle(
            "/Users/me/jarvish/src-tauri/target/debug/jarvis"
        ));
    }
}
