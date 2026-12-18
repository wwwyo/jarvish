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
            return Err("opening at login works only from the installed Navie.app".into());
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
    if let Some(now) = moved_agent(kept.as_deref(), program, |path| Path::new(path).is_file())
        && let Err(error) = write_agent(&file, &now)
    {
        eprintln!("[navie] could not move opening at login to this app: {error}");
    }
}

const EARLIER: [&str; 2] = [
    "/Meow.app/Contents/MacOS/meow",
    "/Jarvis.app/Contents/MacOS/jarvis",
];

fn moved_agent(kept: Option<&str>, program: &str, exists: impl Fn(&str) -> bool) -> Option<String> {
    let opened = opened_at_login(kept?)?;
    let left_behind = !exists(&opened) || EARLIER.iter().any(|earlier| opened.ends_with(earlier));
    (left_behind && opened != program && in_app_bundle(program)).then(|| agent(program))
}

fn opened_at_login(agent: &str) -> Option<String> {
    let after = &agent[agent.find("<key>ProgramArguments</key>")?..];
    let start = after.find("<string>")? + "<string>".len();
    let end = start + after[start..].find("</string>")?;
    Some(unescaped(&after[start..end]))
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

fn unescaped(text: &str) -> String {
    text.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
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
    use super::{APP_ID, agent, in_app_bundle, moved_agent, opened_at_login};

    #[test]
    fn starts_the_app_once_at_login() {
        let plist = agent("/Applications/Navie & Co.app/Contents/MacOS/navie");
        assert!(plist.contains(&format!("<string>{APP_ID}</string>")));
        assert!(
            plist
                .contains("<string>/Applications/Navie &amp; Co.app/Contents/MacOS/navie</string>")
        );
        assert!(plist.contains("<key>RunAtLoad</key>\n  <true/>"));
        assert!(plist.contains("<key>KeepAlive</key>\n  <false/>"));
    }

    #[test]
    fn opens_at_login_only_from_the_installed_app() {
        assert!(in_app_bundle(
            "/Applications/Navie.app/Contents/MacOS/navie"
        ));
        assert!(!in_app_bundle(
            "/Users/me/jarvish/src-tauri/target/debug/navie"
        ));
    }

    #[test]
    fn moves_opening_at_login_only_from_an_app_left_behind() {
        let jarvis = "/Users/me/jarvish/src-tauri/target/release/bundle/macos/Jarvis.app/Contents/MacOS/jarvis";
        let now = "/Users/me/jarvish/apps/desktop/src-tauri/target/release/bundle/macos/Navie.app/Contents/MacOS/navie";
        let elsewhere = "/Users/me/worktrees/a & b/Navie.app/Contents/MacOS/navie";
        let all_there = |_: &str| true;
        let none_there = |_: &str| false;
        assert_eq!(
            moved_agent(Some(&agent(jarvis)), now, all_there),
            Some(agent(now))
        );
        let meow = "/Users/me/jarvish/apps/desktop/src-tauri/target/release/bundle/macos/Meow.app/Contents/MacOS/meow";
        assert_eq!(
            moved_agent(Some(&agent(meow)), now, all_there),
            Some(agent(now))
        );
        assert_eq!(moved_agent(Some(&agent(elsewhere)), now, all_there), None);
        assert_eq!(
            moved_agent(Some(&agent(elsewhere)), now, none_there),
            Some(agent(now))
        );
        assert_eq!(moved_agent(Some(&agent(now)), now, none_there), None);
        assert_eq!(moved_agent(None, now, none_there), None);
        assert_eq!(
            moved_agent(
                Some(&agent(jarvis)),
                "/Users/me/jarvish/apps/desktop/src-tauri/target/debug/navie",
                none_there
            ),
            None
        );
    }

    #[test]
    fn reads_back_the_program_it_opens() {
        let program = "/Applications/Navie & Co.app/Contents/MacOS/navie";
        assert_eq!(opened_at_login(&agent(program)).as_deref(), Some(program));
        assert_eq!(opened_at_login("<plist/>"), None);
    }
}
