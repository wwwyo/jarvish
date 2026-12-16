use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use crate::shared::APP_ID;

fn agent_file() -> Result<PathBuf, String> {
    let home = std::env::var_os("HOME").ok_or("no home folder")?;
    Ok(Path::new(&home)
        .join("Library/LaunchAgents")
        .join(format!("{APP_ID}.plist")))
}

#[tauri::command]
pub(crate) fn start_at_login() -> Result<bool, String> {
    if !cfg!(target_os = "macos") {
        return Ok(false);
    }
    Ok(agent_file()?.is_file())
}

#[tauri::command]
pub(crate) fn set_start_at_login(on: bool) -> Result<bool, String> {
    if !cfg!(target_os = "macos") {
        return Err("only on macOS".into());
    }
    let file = agent_file()?;
    if on {
        let program = std::env::current_exe().map_err(|error| error.to_string())?;
        let program = program.to_str().ok_or("the app's path is not text")?;
        if !in_app_bundle(program) {
            return Err("opening at login works only from the installed Meow.app".into());
        }
        write_agent(&file, &agent(program))?;
    } else {
        match fs::remove_file(&file) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.to_string()),
        }
    }
    Ok(file.is_file())
}

pub(crate) fn follow_the_app() {
    if !cfg!(target_os = "macos") {
        return;
    }
    let (Ok(file), Ok(program)) = (agent_file(), std::env::current_exe()) else {
        return;
    };
    let Some(program) = program.to_str() else {
        return;
    };
    let kept = fs::read_to_string(&file).ok();
    if let Some(now) = moved_agent(kept.as_deref(), program)
        && let Err(error) = write_agent(&file, &now)
    {
        eprintln!("[meow] could not move opening at login to this app: {error}");
    }
}

fn moved_agent(kept: Option<&str>, program: &str) -> Option<String> {
    let now = agent(program);
    (kept? != now && in_app_bundle(program)).then_some(now)
}

fn write_agent(file: &Path, text: &str) -> Result<(), String> {
    if let Some(folder) = file.parent() {
        fs::create_dir_all(folder).map_err(|error| error.to_string())?;
    }
    let draft = file.with_extension("plist.new");
    fs::write(&draft, text)
        .and_then(|()| fs::rename(&draft, file))
        .map_err(|error| {
            let _ = fs::remove_file(&draft);
            error.to_string()
        })
}

fn in_app_bundle(program: &str) -> bool {
    program.contains(".app/Contents/MacOS/")
}

fn agent(program: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{APP_ID}</string>
  <key>AssociatedBundleIdentifiers</key>
  <array>
    <string>{APP_ID}</string>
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
    use super::{APP_ID, agent, in_app_bundle, moved_agent};

    #[test]
    fn starts_the_app_once_at_login() {
        let plist = agent("/Applications/Meow & Co.app/Contents/MacOS/meow");
        assert!(plist.contains(&format!("<string>{APP_ID}</string>")));
        assert!(
            plist.contains("<string>/Applications/Meow &amp; Co.app/Contents/MacOS/meow</string>")
        );
        assert!(plist.contains("<key>RunAtLoad</key>\n  <true/>"));
        assert!(plist.contains("<key>KeepAlive</key>\n  <false/>"));
    }

    #[test]
    fn opens_at_login_only_from_the_installed_app() {
        assert!(in_app_bundle("/Applications/Meow.app/Contents/MacOS/meow"));
        assert!(!in_app_bundle(
            "/Users/me/jarvish/src-tauri/target/debug/meow"
        ));
    }

    #[test]
    fn moves_opening_at_login_to_the_app_that_runs() {
        let before = agent(
            "/Users/me/jarvish/src-tauri/target/release/bundle/macos/Jarvis.app/Contents/MacOS/jarvis",
        );
        let now = "/Users/me/jarvish/apps/desktop/src-tauri/target/release/bundle/macos/Meow.app/Contents/MacOS/meow";
        assert_eq!(moved_agent(Some(&before), now), Some(agent(now)));
        assert_eq!(moved_agent(Some(&agent(now)), now), None);
        assert_eq!(moved_agent(None, now), None);
        assert_eq!(
            moved_agent(
                Some(&before),
                "/Users/me/jarvish/apps/desktop/src-tauri/target/debug/meow"
            ),
            None
        );
    }
}
