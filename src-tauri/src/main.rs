#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::ffi::OsString;
use std::fs::{self, OpenOptions};
use std::io::Read;
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, mpsc};
use std::time::Duration;
use std::{env, io, thread};

use serde::{Deserialize, Serialize};
use tauri::http::Response;
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, RunEvent, WebviewWindow,
    WindowEvent,
};

mod app_menu;
mod eval;
mod glass;
mod line_log;
mod listen;
mod login;
mod notch;
mod speak;
mod views;
mod voice;
mod voice_kit;

const VIEW_PREFIX: &str = "view-";
const VIEW_PAGE: &str = "canvas.html";
const VIEW_CLOSED: &str = "view-closed";
const ELSEWHERE: &str = "elsewhere";
const DISPLAY_MOVED: &str = "display-moved";
pub(crate) const SETTINGS: &str = "settings";

pub(crate) const PANEL: &str = "main";
pub(crate) const ASK: &str = "ask";
const ASK_MARGIN: f64 = 12.0;
const ASK_MIN: (f64, f64) = (200.0, 48.0);
const ASK_MAX: (f64, f64) = (480.0, 640.0);
const MENU_BAR: f64 = 24.0;
const PANEL_MIN: (f64, f64) = (120.0, 32.0);
const PANEL_MAX: (f64, f64) = (720.0, 900.0);

const DEFAULT_PORT: u16 = 8790;
const SHELL_WAIT: Duration = Duration::from_secs(5);
const PATH_MARK: &str = "__JARVIS_PATH__";
const END_MARK: &str = "__JARVIS_END__";
const OTEL_VARS: [&str; 10] = [
    "OTEL_EXPORTER_OTLP_ENDPOINT",
    "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT",
    "OTEL_EXPORTER_OTLP_HEADERS",
    "OTEL_EXPORTER_OTLP_TRACES_HEADERS",
    "OTEL_EXPORTER_OTLP_PROTOCOL",
    "OTEL_EXPORTER_OTLP_TRACES_PROTOCOL",
    "OTEL_SERVICE_NAME",
    "OTEL_RESOURCE_ATTRIBUTES",
    "OTEL_SDK_DISABLED",
    "OTEL_TRACES_EXPORTER",
];
const LINK_HOSTS: &[&str] = &["claude.ai", "claude.com", "console.anthropic.com"];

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

struct Wrapper(Mutex<Option<Child>>);

fn port() -> u16 {
    env::var("JARVIS_PORT")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(DEFAULT_PORT)
}

pub(crate) fn data_dir() -> PathBuf {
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

#[tauri::command]
fn open_web_link(url: String) -> Result<(), String> {
    if !web_link_allowed(&url) {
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

#[tauri::command]
async fn open_view(
    app: AppHandle,
    window: String,
    title: Option<String>,
    width: Option<f64>,
) -> Result<(), String> {
    let label = view_label(&window).ok_or("not a window name")?;
    let title = title.filter(|title| !title.trim().is_empty());
    if let Some(open) = app.get_webview_window(&label) {
        if let Some(title) = &title {
            open.set_title(title).map_err(|error| error.to_string())?;
        }
        return bring_forward(&app, &label);
    }
    let title = title.unwrap_or_else(|| "Jarvis".into());
    views::make(
        &app,
        &label,
        VIEW_PAGE,
        &title,
        width.unwrap_or(views::VIEW_WIDTH),
    )
    .map(|_| ())
}

#[tauri::command]
fn close_view(app: AppHandle, window: String) -> Result<(), String> {
    let label = view_label(&window).ok_or("not a window name")?;
    match app.get_webview_window(&label) {
        Some(open) => open.destroy().map_err(|error| error.to_string()),
        None => Ok(()),
    }
}

#[tauri::command]
fn view_open(app: AppHandle, window: String) -> Result<bool, String> {
    let label = view_label(&window).ok_or("not a window name")?;
    Ok(app.get_webview_window(&label).is_some())
}

fn view_label(window: &str) -> Option<String> {
    let fits = (1..=40).contains(&window.len())
        && !window.starts_with('-')
        && window
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-');
    fits.then(|| format!("{VIEW_PREFIX}{window}"))
}

fn view_name(label: &str) -> Option<&str> {
    let name = label.strip_prefix(VIEW_PREFIX)?;
    view_label(name).map(|_| name)
}

#[tauri::command]
fn show_settings(app: AppHandle) -> Result<(), String> {
    bring_forward(&app, SETTINGS)
}

#[derive(Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
enum Placement {
    Notch,
    Screen,
}

#[tauri::command]
fn place_panel(
    window: WebviewWindow,
    placement: Placement,
    width: f64,
    height: f64,
    glass: Option<glass::Pane>,
) -> Result<notch::Top, String> {
    if window.label() != PANEL {
        return Err("only the panel is placed".into());
    }
    let monitor = window
        .current_monitor()
        .map_err(|error| error.to_string())?
        .or(window
            .primary_monitor()
            .map_err(|error| error.to_string())?)
        .ok_or("no display")?;
    let scale = monitor.scale_factor();
    let whole = Area {
        x: f64::from(monitor.position().x),
        y: f64::from(monitor.position().y),
        width: f64::from(monitor.size().width) / scale,
        height: f64::from(monitor.size().height) / scale,
    };
    let work = monitor.work_area();
    let work = Area {
        x: f64::from(work.position.x),
        y: f64::from(work.position.y),
        width: f64::from(work.size.width) / scale,
        height: f64::from(work.size.height) / scale,
    };
    let area = match placement {
        Placement::Notch => whole,
        Placement::Screen => work,
    };
    let (size, (x, y)) = placed(placement, area, scale, (width, height));
    glass::backdrop(&window, placement == Placement::Screen);
    if placement != Placement::Notch || !notch::hang(&window, size.0, size.1) {
        window
            .set_size(LogicalSize::new(size.0, size.1))
            .map_err(|error| error.to_string())?;
        window
            .set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32))
            .map_err(|error| error.to_string())?;
    }
    window
        .set_always_on_top(true)
        .map_err(|error| error.to_string())?;
    let monitor = window
        .current_monitor()
        .map_err(|error| error.to_string())?
        .unwrap_or(monitor);
    let scale = monitor.scale_factor();
    let menu_bar = f64::from(monitor.work_area().position.y - monitor.position().y) / scale;
    let top = notch::lift(&window, placement == Placement::Notch);
    let glass = glass::place(&window, glass.filter(|_| placement == Placement::Notch));
    window.show().map_err(|error| error.to_string())?;
    let top = top.unwrap_or(notch::Top {
        bar: if menu_bar > 0.0 { menu_bar } else { MENU_BAR },
        notch: 0.0,
        glass: false,
    });
    Ok(notch::Top { glass, ..top })
}

#[tauri::command]
fn place_ask(window: WebviewWindow, width: f64, height: f64) -> Result<(), String> {
    if window.label() != ASK {
        return Err("only the question's window is placed".into());
    }
    let panel = window.app_handle().get_webview_window(PANEL);
    let fit = |width_room: f64, height_room: f64| {
        let room = Area {
            x: 0.0,
            y: 0.0,
            width: width_room + 2.0 * ASK_MARGIN,
            height: height_room + 2.0 * ASK_MARGIN,
        };
        ask_placed(room, 1.0, (width, height)).0
    };
    if notch::pin_top_right(&window, panel.as_ref(), fit, ASK_MARGIN) {
        return Ok(());
    }
    let reference = panel.as_ref().unwrap_or(&window);
    let monitor = reference
        .current_monitor()
        .map_err(|error| error.to_string())?
        .or(reference
            .primary_monitor()
            .map_err(|error| error.to_string())?)
        .ok_or("no display")?;
    let scale = monitor.scale_factor();
    let work = monitor.work_area();
    let area = Area {
        x: f64::from(work.position.x),
        y: f64::from(work.position.y),
        width: f64::from(work.size.width) / scale,
        height: f64::from(work.size.height) / scale,
    };
    let (size, (x, y)) = ask_placed(area, scale, (width, height));
    window
        .set_size(LogicalSize::new(size.0, size.1))
        .map_err(|error| error.to_string())?;
    window
        .set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32))
        .map_err(|error| error.to_string())?;
    if !notch::show_quietly(&window) {
        window.show().map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn hide_ask(window: WebviewWindow) -> Result<(), String> {
    if window.label() != ASK {
        return Err("only the question's window is hidden here".into());
    }
    window.hide().map_err(|error| error.to_string())
}

#[tauri::command]
fn focus_ask(window: WebviewWindow) -> Result<(), String> {
    if window.label() != ASK {
        return Err("only the question's window takes the keys here".into());
    }
    notch::note_front();
    window.set_focus().map_err(|error| error.to_string())
}

#[tauri::command]
fn release_ask(window: WebviewWindow) -> Result<(), String> {
    if window.label() != ASK {
        return Err("only the question's window gives the keys back here".into());
    }
    notch::give_back();
    Ok(())
}

fn ask_placed(area: Area, scale: f64, (width, height): (f64, f64)) -> ((f64, f64), (f64, f64)) {
    let fit = |value: f64, min: f64, max: f64, room: f64| {
        let value = if value.is_finite() { value } else { min };
        value.clamp(min, max.min(room).max(min))
    };
    let width = fit(width, ASK_MIN.0, ASK_MAX.0, area.width - 2.0 * ASK_MARGIN);
    let height = fit(height, ASK_MIN.1, ASK_MAX.1, area.height - 2.0 * ASK_MARGIN);
    let x = area.x + (area.width - width - ASK_MARGIN).max(0.0) * scale;
    let y = area.y + ASK_MARGIN * scale;
    ((width, height), (x, y))
}

#[tauri::command]
fn focus_panel(window: WebviewWindow) -> Result<(), String> {
    if window.label() != PANEL {
        return Err("only the panel takes the keys".into());
    }
    notch::note_front();
    window.set_focus().map_err(|error| error.to_string())
}

#[tauri::command]
fn release_panel(window: WebviewWindow) -> Result<(), String> {
    if window.label() != PANEL {
        return Err("only the panel gives the keys back".into());
    }
    notch::give_back();
    Ok(())
}

#[tauri::command]
fn lower_panel(window: WebviewWindow) -> Result<(), String> {
    if window.label() != PANEL {
        return Err("only the panel is lowered".into());
    }
    window
        .set_always_on_top(false)
        .map_err(|error| error.to_string())?;
    notch::lower(&window);
    Ok(())
}

#[derive(Clone, Copy, Debug)]
struct Area {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

fn placed(
    placement: Placement,
    area: Area,
    scale: f64,
    (width, height): (f64, f64),
) -> ((f64, f64), (f64, f64)) {
    if let Placement::Screen = placement {
        return ((area.width, area.height), (area.x, area.y));
    }
    let fit = |value: f64, min: f64, max: f64, room: f64| {
        let value = if value.is_finite() { value } else { min };
        value.clamp(min, max.min(room).max(min))
    };
    let width = fit(width, PANEL_MIN.0, PANEL_MAX.0, area.width);
    let height = fit(height, PANEL_MIN.1, PANEL_MAX.1, area.height);
    let x = area.x + (area.width - width) / 2.0 * scale;
    ((width, height), (x, area.y))
}

fn bring_forward(app: &AppHandle, label: &str) -> Result<(), String> {
    let window = app
        .get_webview_window(label)
        .ok_or_else(|| format!("the {label} window is missing"))?;
    window.unminimize().map_err(|error| error.to_string())?;
    window.show().map_err(|error| error.to_string())?;
    notch::come_forward();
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

fn web_link_allowed(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    let Some(rest) = lower
        .strip_prefix("https://")
        .or_else(|| lower.strip_prefix("http://"))
    else {
        return false;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    url.len() <= 4096
        && !authority.is_empty()
        && !authority.contains(['@', '\\'])
        && url.chars().all(|c| {
            c.is_ascii_graphic()
                && !matches!(c, '"' | '<' | '>' | '\\' | '`' | '{' | '}' | '|' | '^')
        })
}

fn listening(port: u16) -> bool {
    TcpStream::connect_timeout(
        &SocketAddr::from(([127, 0, 0, 1], port)),
        Duration::from_millis(300),
    )
    .is_ok()
}

#[derive(Debug, Default, PartialEq)]
struct LoginShell {
    path: Option<OsString>,
    otel: Vec<(String, String)>,
}

#[cfg(unix)]
fn login_shell() -> LoginShell {
    let shell = env::var_os("SHELL")
        .filter(|shell| !shell.is_empty())
        .unwrap_or_else(|| {
            if cfg!(target_os = "macos") {
                "/bin/zsh".into()
            } else {
                "/bin/sh".into()
            }
        });
    let Ok(mut child) = Command::new(shell)
        // Interactive and login, so both kinds of startup file (.zprofile, .zshrc and the like) are read.
        .arg("-ilc")
        .arg(shell_script())
        // Frameworks such as oh-my-zsh would otherwise ask about updates.
        .env("DISABLE_AUTO_UPDATE", "true")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    else {
        return LoginShell::default();
    };
    let Some(mut stdout) = child.stdout.take() else {
        let _ = child.kill();
        let _ = child.wait();
        return LoginShell::default();
    };
    let (sender, answer) = mpsc::channel();
    thread::spawn(move || {
        let mut output = Vec::new();
        let mut chunk = [0; 4096];
        while let Ok(read) = stdout.read(&mut chunk) {
            if read == 0 {
                break;
            }
            output.extend_from_slice(&chunk[..read]);
            if String::from_utf8_lossy(&output).contains(END_MARK) {
                break;
            }
        }
        let _ = sender.send(String::from_utf8_lossy(&output).into_owned());
    });
    let output = answer.recv_timeout(SHELL_WAIT).ok();
    let _ = child.kill();
    let _ = child.wait();
    output.map(|output| said(&output)).unwrap_or_default()
}

#[cfg(not(unix))]
fn login_shell() -> LoginShell {
    LoginShell::default()
}

fn shell_script() -> String {
    let mut script = format!("printf '%s' {PATH_MARK}\"$PATH\"{PATH_MARK}");
    for name in OTEL_VARS {
        script.push_str(&format!("; printf '{name}=%s\\000' \"${name}\""));
    }
    script.push_str(&format!("; printf '%s' {END_MARK}"));
    script
}

fn said(output: &str) -> LoginShell {
    let path = marked_path(output).map(OsString::from);
    let otel = output
        .find(PATH_MARK)
        .and_then(|start| {
            let rest = &output[start + PATH_MARK.len()..];
            let after = &rest[rest.find(PATH_MARK)? + PATH_MARK.len()..];
            Some(&after[..after.find(END_MARK)?])
        })
        .map(|vars| {
            vars.split('\0')
                .filter_map(|pair| pair.split_once('='))
                .filter(|(name, value)| OTEL_VARS.contains(name) && !value.is_empty())
                .map(|(name, value)| (name.to_owned(), value.to_owned()))
                .collect()
        })
        .unwrap_or_default();
    LoginShell { path, otel }
}

fn marked_path(output: &str) -> Option<&str> {
    let start = output.find(PATH_MARK)? + PATH_MARK.len();
    let rest = &output[start..];
    let path = rest[..rest.find(PATH_MARK)?].trim();
    (!path.is_empty()).then_some(path)
}

fn wrapper_path(login: Option<&OsString>, home: &Path, own: Option<&OsString>) -> Vec<PathBuf> {
    let known = [
        home.join(".local/bin"),
        home.join(".local/share/mise/shims"),
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ];
    let mut path: Vec<PathBuf> = Vec::new();
    for dir in login
        .into_iter()
        .flat_map(env::split_paths)
        .chain(known)
        .chain(own.into_iter().flat_map(env::split_paths))
    {
        if dir.is_absolute() && !path.contains(&dir) {
            path.push(dir);
        }
    }
    path
}

fn node(path: &[PathBuf]) -> PathBuf {
    if let Ok(node) = env::var("JARVIS_NODE") {
        return PathBuf::from(node);
    }
    path.iter()
        .map(|dir| dir.join("node"))
        .find(|node| node.is_file())
        .unwrap_or_else(|| PathBuf::from("node"))
}

fn bundled_wrapper(dir: Option<&Path>, repo_asked: bool) -> Option<PathBuf> {
    let path = dir?.join("jarvis-wrapper");
    (!repo_asked && path.is_file()).then_some(path)
}

fn start_wrapper() -> io::Result<Child> {
    let home = PathBuf::from(env::var("HOME").unwrap_or_default());
    let dir = data_dir();
    fs::create_dir_all(&dir)?;
    let mut options = OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let log = options.open(dir.join("wrapper.log"))?;

    let login = login_shell();
    let path = wrapper_path(login.path.as_ref(), &home, env::var_os("PATH").as_ref());
    let exe = env::current_exe().ok();
    let mut command = match bundled_wrapper(
        exe.as_deref().and_then(Path::parent),
        env::var_os("JARVIS_REPO").is_some(),
    ) {
        Some(wrapper) => {
            let mut command = Command::new(wrapper);
            command.current_dir(&dir);
            command
        }
        None => {
            let repo = env::var("JARVIS_REPO")
                .map(PathBuf::from)
                .unwrap_or_else(|_| Path::new(env!("CARGO_MANIFEST_DIR")).join(".."));
            let mut command = Command::new(node(&path));
            command.arg("wrapper/main.ts").current_dir(repo);
            command
        }
    };
    for (name, value) in &login.otel {
        if env::var_os(name).is_none() {
            command.env(name, value);
        }
    }
    command
        .env("PATH", env::join_paths(&path).map_err(io::Error::other)?)
        .stdin(Stdio::null())
        .stdout(log.try_clone()?)
        .stderr(log);
    if cfg!(debug_assertions) {
        command.env(
            "JARVIS_ALLOWED_ORIGINS",
            "tauri://localhost,http://tauri.localhost,http://127.0.0.1:1420",
        );
    }
    command.spawn()
}

fn main() {
    // The Mac's menu bar gets the usual app menu with Settings… in it (app_menu.rs); elsewhere a menu would show
    // as a bar on every window, the panel too, so there is none.
    let builder = tauri::Builder::default().on_menu_event(app_menu::on_event);
    #[cfg(target_os = "macos")]
    let builder = builder.menu(app_menu::build);
    let app = builder
        .register_uri_scheme_protocol("visual", |_context, _request| {
            Response::builder()
                .header("content-type", "text/html; charset=utf-8")
                .header("content-security-policy", VISUAL_CSP)
                .body(VISUAL_FRAME.as_bytes().to_vec())
                .expect("a fixed response")
        })
        .manage(Wrapper(Mutex::new(None)))
        .manage(voice::Downloads::default())
        .manage(listen::Ear::default())
        .manage(eval::EvalRuns::default())
        .manage(listen::KitDownload::default())
        .manage(speak::Mouth::default())
        .invoke_handler(tauri::generate_handler![
            connection,
            open_link,
            open_web_link,
            open_view,
            views::open_context,
            views::fit_view,
            close_view,
            view_open,
            show_settings,
            place_panel,
            lower_panel,
            focus_panel,
            release_panel,
            place_ask,
            hide_ask,
            focus_ask,
            release_ask,
            login::start_at_login,
            login::set_start_at_login,
            voice::voice_settings,
            voice::voice_pick,
            voice::voice_voices,
            voice::voice_sample,
            voice::voice_download,
            voice::voice_cancel,
            voice::voice_remove,
            listen::voice_prepare,
            listen::voice_listen,
            listen::voice_hear,
            listen::voice_speaking,
            listen::voice_language,
            listen::voice_vocabulary,
            listen::voice_unlisten,
            speak::voice_speak,
            speak::voice_speak_ready,
            eval::open_eval,
            eval::eval_record,
            eval::eval_run,
            eval::eval_progress
        ])
        .on_window_event(|window, event| {
            let WindowEvent::CloseRequested { api, .. } = event else {
                return;
            };
            if let Some(name) = view_name(window.label()) {
                let _ = window
                    .app_handle()
                    .emit_to(PANEL, VIEW_CLOSED, name.to_string());
                return;
            }
            if window.label() == views::CONTEXT {
                return;
            }
            if window.label() == eval::EVAL {
                window.app_handle().state::<listen::Ear>().record(None);
                return;
            }
            if window.label() == SETTINGS || window.label() == ASK {
                api.prevent_close();
                let _ = window.hide();
                return;
            }
            window.app_handle().exit(0);
        })
        .setup(|app| {
            voice::set_speech_places();
            let handle = app.handle().clone();
            notch::watch_elsewhere(move || {
                let _ = handle.emit_to(PANEL, ELSEWHERE, ());
            });
            let handle = app.handle().clone();
            notch::follow_display(app.handle().clone(), move || {
                let _ = handle.emit_to(PANEL, DISPLAY_MOVED, ());
                let _ = handle.emit_to(ASK, DISPLAY_MOVED, ());
            });
            if !listening(port()) {
                match start_wrapper() {
                    Ok(child) => {
                        *app.state::<Wrapper>().0.lock().expect("wrapper lock") = Some(child)
                    }
                    Err(error) => eprintln!("[jarvis] could not start the wrapper: {error}"),
                }
            }
            let handle = app.handle().clone();
            thread::spawn(move || {
                thread::sleep(Duration::from_secs(4));
                if let Some(panel) = handle.get_webview_window(PANEL) {
                    if !panel.is_visible().unwrap_or(true) {
                        let _ = panel.center();
                        let _ = panel.show();
                    }
                }
            });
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
    use std::ffi::OsString;
    use std::path::{Path, PathBuf};

    use super::{
        ASK_MARGIN, ASK_MAX, Area, END_MARK, LoginShell, PANEL_MAX, PANEL_MIN, PATH_MARK,
        Placement, ask_placed, bundled_wrapper, link_allowed, marked_path, placed, said,
        view_label, view_name, web_link_allowed, wrapper_path,
    };

    #[test]
    fn starts_the_wrapper_built_into_the_app_unless_a_repository_is_asked_for() {
        let dir = std::env::temp_dir().join(format!("jarvis-bundled-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("a temp folder");
        assert_eq!(bundled_wrapper(Some(&dir), false), None);
        std::fs::write(dir.join("jarvis-wrapper"), b"").expect("a stand-in wrapper");
        assert_eq!(
            bundled_wrapper(Some(&dir), false),
            Some(dir.join("jarvis-wrapper"))
        );
        assert_eq!(bundled_wrapper(Some(&dir), true), None);
        assert_eq!(bundled_wrapper(None, false), None);
        std::fs::remove_dir_all(&dir).expect("the temp folder removed");
    }

    #[test]
    fn reads_the_path_between_the_marks() {
        let printed = format!("Welcome!\n{PATH_MARK}/opt/homebrew/bin:/usr/bin{PATH_MARK}\nbye");
        assert_eq!(marked_path(&printed), Some("/opt/homebrew/bin:/usr/bin"));
        assert_eq!(marked_path("no marks here"), None);
        assert_eq!(marked_path(&format!("{PATH_MARK}{PATH_MARK}")), None);
        assert_eq!(marked_path(&format!("{PATH_MARK}/usr/bin")), None);
    }

    #[test]
    fn puts_the_login_shells_path_first_and_each_folder_once() {
        let login =
            OsString::from("/Users/owner/.local/share/mise/shims:/opt/homebrew/bin:relative");
        let own = OsString::from("/usr/bin:/bin");
        let path = wrapper_path(Some(&login), Path::new("/Users/owner"), Some(&own));
        assert_eq!(
            path,
            [
                "/Users/owner/.local/share/mise/shims",
                "/opt/homebrew/bin",
                "/Users/owner/.local/bin",
                "/usr/local/bin",
                "/usr/bin",
                "/bin",
            ]
            .map(PathBuf::from)
        );
    }

    #[test]
    fn falls_back_to_mise_and_homebrew_without_a_login_shell() {
        let own = OsString::from("/usr/bin:/bin");
        let path = wrapper_path(None, Path::new("/Users/owner"), Some(&own));
        assert_eq!(path[0], PathBuf::from("/Users/owner/.local/bin"));
        assert_eq!(
            path[1],
            PathBuf::from("/Users/owner/.local/share/mise/shims")
        );
        assert!(path.ends_with(&[PathBuf::from("/usr/bin"), PathBuf::from("/bin")]));
    }

    #[test]
    fn reads_the_opentelemetry_variables_after_the_path() {
        let printed = format!(
            "Welcome!\n{PATH_MARK}/usr/bin{PATH_MARK}OTEL_EXPORTER_OTLP_ENDPOINT=https://collector.test\0OTEL_SERVICE_NAME=\0OTEL_EXPORTER_OTLP_HEADERS=a=b,c=d\0HOME=/x\0{END_MARK}"
        );
        assert_eq!(
            said(&printed),
            LoginShell {
                path: Some(OsString::from("/usr/bin")),
                otel: vec![
                    (
                        "OTEL_EXPORTER_OTLP_ENDPOINT".to_owned(),
                        "https://collector.test".to_owned()
                    ),
                    (
                        "OTEL_EXPORTER_OTLP_HEADERS".to_owned(),
                        "a=b,c=d".to_owned()
                    ),
                ],
            }
        );
        assert_eq!(said("nothing"), LoginShell::default());
    }

    #[cfg(unix)]
    #[test]
    fn asks_the_login_shell_for_its_path_and_opentelemetry_variables() {
        unsafe { std::env::set_var("OTEL_SERVICE_NAME", "jarvis-test") };
        let login = super::login_shell();
        unsafe { std::env::remove_var("OTEL_SERVICE_NAME") };
        let path = login.path.expect("the login shell said its PATH");
        assert!(std::env::split_paths(&path).any(|dir| dir.is_absolute()));
        assert!(
            login
                .otel
                .contains(&("OTEL_SERVICE_NAME".to_owned(), "jarvis-test".to_owned()))
        );
    }

    #[test]
    fn hangs_the_notch_from_the_top_and_puts_the_steps_over_the_screen() {
        let area = Area {
            x: 0.0,
            y: 50.0,
            width: 1440.0,
            height: 875.0,
        };
        let (size, (x, y)) = placed(Placement::Notch, area, 2.0, (240.0, 36.0));
        assert_eq!(size, (240.0, 36.0));
        assert_eq!(x, (1440.0 - 240.0) / 2.0 * 2.0);
        assert_eq!(y, 50.0);

        let (size, at) = placed(Placement::Screen, area, 2.0, (420.0, 575.0));
        assert_eq!(size, (1440.0, 875.0));
        assert_eq!(at, (0.0, 50.0));
    }

    #[test]
    fn puts_the_question_at_the_top_right_under_the_menu_bar() {
        let area = Area {
            x: 0.0,
            y: 50.0,
            width: 1512.0,
            height: 900.0,
        };
        let ((width, height), (x, y)) = ask_placed(area, 2.0, (360.0, 180.0));
        assert_eq!((width, height), (360.0, 180.0));
        assert_eq!(x, (1512.0 - 360.0 - ASK_MARGIN) * 2.0);
        assert_eq!(y, 50.0 + ASK_MARGIN * 2.0);
        let ((width, height), _) = ask_placed(area, 1.0, (9_000.0, f64::NAN));
        assert_eq!(width, ASK_MAX.0);
        assert!(height >= 48.0);
        let small = Area {
            width: 300.0,
            ..area
        };
        let ((width, _), (x, _)) = ask_placed(small, 1.0, (360.0, 100.0));
        assert_eq!(width, 300.0 - 2.0 * ASK_MARGIN);
        assert_eq!(x, ASK_MARGIN);
    }

    #[test]
    fn keeps_the_panel_within_bounds_and_the_display() {
        let area = Area {
            x: 1440.0,
            y: 0.0,
            width: 800.0,
            height: 600.0,
        };
        let (size, (x, _)) = placed(Placement::Notch, area, 1.0, (5000.0, 5000.0));
        assert_eq!(size, (PANEL_MAX.0, 600.0));
        assert_eq!(x, 1440.0 + (800.0 - PANEL_MAX.0) / 2.0);
        let (size, _) = placed(Placement::Notch, area, 1.0, (0.0, f64::NAN));
        assert_eq!(size, PANEL_MIN);
    }

    #[test]
    fn names_a_window_per_subject_by_the_same_rule_as_the_wrapper() {
        assert_eq!(
            view_label("tokyo-weather").as_deref(),
            Some("view-tokyo-weather")
        );
        assert_eq!(view_label("v-0a1b2c3d").as_deref(), Some("view-v-0a1b2c3d"));
        assert_eq!(
            view_label(&"a".repeat(40)).map(|label| label.len()),
            Some(45)
        );
        for bad in ["", "-x", "Tokyo", "a b", "a/b", "日本", &"a".repeat(41)] {
            assert_eq!(view_label(bad), None, "{bad}");
        }
        assert_eq!(view_name("view-tokyo-weather"), Some("tokyo-weather"));
        assert_eq!(view_name("main"), None);
        assert_eq!(view_name("settings"), None);
        assert_eq!(view_name("view-"), None);
        assert_eq!(view_name("view-Bad"), None);
    }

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

    #[test]
    fn web_links_open_only_web_addresses() {
        assert!(web_link_allowed("https://example.com/a_(b)?q=1#c"));
        assert!(web_link_allowed("http://127.0.0.1:3000/"));
        assert!(web_link_allowed("HTTPS://Example.com/%E3%81%82"));
        assert!(!web_link_allowed("javascript:alert(1)"));
        assert!(!web_link_allowed("file:///etc/passwd"));
        assert!(!web_link_allowed("https:///path"));
        assert!(!web_link_allowed("https://user@example.com/"));
        assert!(!web_link_allowed("https://example.com/a b"));
        assert!(!web_link_allowed("https://example.com/あ"));
        assert!(!web_link_allowed("-a https://example.com/"));
    }
}
