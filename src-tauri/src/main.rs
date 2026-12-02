// Jarvis's panel on the owner's Mac: a small window that stays on top and shows the assistant, the last
// exchange and the questions Jarvis asks, a second window (canvas) for the UI pieces and visuals it draws, and a
// settings window for what the owner added to Jarvis. It talks to the wrapper (wrapper/main.ts) on 127.0.0.1,
// and starts the wrapper itself when nothing is listening there yet.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs::{self, OpenOptions};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;
use std::{env, io};

use serde::Serialize;
use tauri::http::Response;
use tauri::{AppHandle, Manager, RunEvent, WindowEvent};

/// The window for UI pieces and visuals (app/canvas.html). Made hidden at start; closing it only hides it.
const CANVAS: &str = "canvas";
/// The settings window (app/settings.html): what the owner added to Jarvis. Made hidden; closing it hides it.
const SETTINGS: &str = "settings";

const DEFAULT_PORT: u16 = 8790;
/// Links the panel may open in the browser: Claude's sign-in pages.
const LINK_HOSTS: &[&str] = &["claude.ai", "claude.com", "console.anthropic.com"];

/// The frame a visual is drawn in (app/Visual.tsx). The page sends it the visual as one document, which it
/// writes into itself. Its own policy: scripts and styles only inline, no fetch, connections, frames or forms.
/// WebRTC is outside what the policy covers in WebKit; the document turns it off itself (app/visual-document.ts).
const VISUAL_FRAME: &str = "<!doctype html><meta charset=\"utf-8\"><script>\
addEventListener('message',function f(e){if(e.source!==parent||!e.data||typeof e.data.jarvisVisual!=='string')return;\
removeEventListener('message',f);document.open();document.write(e.data.jarvisVisual);document.close()});\
parent.postMessage({jarvisVisualReady:true},'*')</script>";
const VISUAL_CSP: &str = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; \
img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; \
frame-src 'none'; base-uri 'none'; webrtc 'block'";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Connection {
    base_url: String,
    token: String,
}

/// The wrapper the panel started, stopped when the panel quits.
struct Wrapper(Mutex<Option<Child>>);

fn port() -> u16 {
    env::var("JARVIS_PORT")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(DEFAULT_PORT)
}

/// Where the wrapper keeps its files (the same rule as wrapper/config.ts).
fn data_dir() -> PathBuf {
    if let Ok(dir) = env::var("JARVIS_DATA_DIR") {
        return PathBuf::from(dir);
    }
    let home = PathBuf::from(env::var("HOME").unwrap_or_default());
    if cfg!(target_os = "macos") {
        home.join("Library/Application Support/Jarvis")
    } else {
        home.join(".local/share/jarvis")
    }
}

/// The wrapper's address and the client token. The token file is the owner's only; the page never stores it.
#[tauri::command]
fn connection() -> Result<Connection, String> {
    let token = fs::read_to_string(data_dir().join("client-token"))
        .map_err(|_| "the wrapper has not started yet")?;
    let token = token.trim().to_string();
    if token.is_empty() {
        return Err("the wrapper has not started yet".into());
    }
    Ok(Connection {
        base_url: format!("http://127.0.0.1:{}", port()),
        token,
    })
}

/// Opens a sign-in link in the owner's browser. Only https links to Claude's own hosts.
#[tauri::command]
fn open_link(url: String) -> Result<(), String> {
    if !link_allowed(&url) {
        return Err("this link is not opened from the panel".into());
    }
    let opener = if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    Command::new(opener)
        .arg(&url)
        .spawn()
        .map(|_| ())
        .map_err(|error| error.to_string())
}

/// Brings the window for UI pieces and visuals to the front.
#[tauri::command]
fn show_canvas(app: AppHandle) -> Result<(), String> {
    bring_forward(&app, CANVAS)
}

/// Brings the settings window to the front; it reads the list afresh when shown.
#[tauri::command]
fn show_settings(app: AppHandle) -> Result<(), String> {
    bring_forward(&app, SETTINGS)
}

fn bring_forward(app: &AppHandle, label: &str) -> Result<(), String> {
    let window = app
        .get_webview_window(label)
        .ok_or_else(|| format!("the {label} window is missing"))?;
    window.unminimize().map_err(|error| error.to_string())?;
    window.show().map_err(|error| error.to_string())?;
    window.set_focus().map_err(|error| error.to_string())
}

fn link_allowed(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("https://") else {
        return false;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    !authority.contains(['@', ':', '\\'])
        && LINK_HOSTS.contains(&authority.to_ascii_lowercase().as_str())
}

fn listening(port: u16) -> bool {
    TcpStream::connect_timeout(
        &SocketAddr::from(([127, 0, 0, 1], port)),
        Duration::from_millis(300),
    )
    .is_ok()
}

/// Node from mise, Homebrew or the PATH; a panel opened from the Finder has almost no PATH of its own.
fn node(home: &Path) -> PathBuf {
    if let Ok(node) = env::var("JARVIS_NODE") {
        return PathBuf::from(node);
    }
    [
        home.join(".local/share/mise/shims/node"),
        PathBuf::from("/opt/homebrew/bin/node"),
        PathBuf::from("/usr/local/bin/node"),
    ]
    .into_iter()
    .find(|path| path.exists())
    .unwrap_or_else(|| PathBuf::from("node"))
}

/// Starts `node wrapper/main.ts` in the repository, writing its output to wrapper.log in the data dir.
fn start_wrapper() -> io::Result<Child> {
    let repo = env::var("JARVIS_REPO")
        .map(PathBuf::from)
        .unwrap_or_else(|_| Path::new(env!("CARGO_MANIFEST_DIR")).join(".."));
    let home = PathBuf::from(env::var("HOME").unwrap_or_default());
    let dir = data_dir();
    fs::create_dir_all(&dir)?;
    let mut options = OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let log = options.open(dir.join("wrapper.log"))?;

    let path = [
        home.join(".local/bin"),
        home.join(".local/share/mise/shims"),
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ]
    .into_iter()
    .chain(env::split_paths(&env::var_os("PATH").unwrap_or_default()))
    .collect::<Vec<_>>();

    let mut command = Command::new(node(&home));
    command
        .arg("wrapper/main.ts")
        .current_dir(repo)
        .env("PATH", env::join_paths(path).map_err(io::Error::other)?)
        .stdin(Stdio::null())
        .stdout(log.try_clone()?)
        .stderr(log);
    if cfg!(debug_assertions) {
        // The page comes from Vite's dev server while developing.
        command.env(
            "JARVIS_ALLOWED_ORIGINS",
            "tauri://localhost,http://tauri.localhost,http://127.0.0.1:1420",
        );
    }
    command.spawn()
}

fn main() {
    let app = tauri::Builder::default()
        .register_uri_scheme_protocol("visual", |_context, _request| {
            Response::builder()
                .header("content-type", "text/html; charset=utf-8")
                .header("content-security-policy", VISUAL_CSP)
                .body(VISUAL_FRAME.as_bytes().to_vec())
                .expect("a fixed response")
        })
        .manage(Wrapper(Mutex::new(None)))
        .invoke_handler(tauri::generate_handler![
            connection,
            open_link,
            show_canvas,
            show_settings
        ])
        .on_window_event(|window, event| {
            let WindowEvent::CloseRequested { api, .. } = event else {
                return;
            };
            // The panel is the app: closing it quits, so the wrapper and Claude Code are let go of
            // (RunEvent::Exit). Without this the canvas window, hidden but alive, keeps the app running with
            // nothing on screen.
            if window.label() != CANVAS && window.label() != SETTINGS {
                window.app_handle().exit(0);
                return;
            }
            // A visual in the canvas keeps answering Jarvis's calls while it is drawn, so that window is
            // hidden, not closed. The settings window is hidden too, so it can be shown again.
            api.prevent_close();
            let _ = window.hide();
        })
        .setup(|app| {
            if !listening(port()) {
                match start_wrapper() {
                    Ok(child) => {
                        *app.state::<Wrapper>().0.lock().expect("wrapper lock") = Some(child)
                    }
                    Err(error) => eprintln!("[jarvis] could not start the wrapper: {error}"),
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("the panel could not start");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            if let Some(mut child) = handle
                .state::<Wrapper>()
                .0
                .lock()
                .expect("wrapper lock")
                .take()
            {
                let _ = child.kill();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::link_allowed;

    #[test]
    fn opens_only_claude_sign_in_links() {
        assert!(link_allowed("https://claude.ai/oauth/authorize?code=true"));
        assert!(link_allowed("https://console.anthropic.com/"));
        assert!(!link_allowed("http://claude.ai/"));
        assert!(!link_allowed("https://claude.ai.example.com/"));
        assert!(!link_allowed("https://claude.ai@example.com/"));
        assert!(!link_allowed("https://claude.ai:8080/"));
        assert!(!link_allowed("file:///etc/passwd"));
    }
}
