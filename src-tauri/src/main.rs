// Jarvis's panel on the owner's Mac: a small window that stays on top at the top centre of the screen, under the
// menu bar, shaped like a notch that grows into a card when Jarvis has something to show (the last exchange, the
// questions Jarvis asks), and that covers the whole screen for the first-run steps and the sign-in; a window per
// subject for the UI pieces and visuals it draws (as many as there are subjects), and a settings window for what
// the owner added to Jarvis. It talks to the wrapper (wrapper/main.ts) on 127.0.0.1,
// and starts the wrapper itself when nothing is listening there yet: the one executable built into the app
// (jarvis-wrapper), or, while developing, the repository's with Node.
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
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, RunEvent, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder, WindowEvent,
};

mod glass;
mod listen;
mod login;
mod notch;
mod speak;
mod voice;
mod voice_kit;

/// A subject's window (app/canvas.html), where the UI pieces and visuals Jarvis shows under one window name go:
/// labelled `view-<name>`, made when Jarvis first shows something under that name, and gone when closed. The name
/// follows the rule in src/ui/blocks.ts (WINDOW_NAME).
const VIEW_PREFIX: &str = "view-";
/// The page a subject's window shows; it reads its subject from its own label.
const VIEW_PAGE: &str = "canvas.html";
/// A subject's window's size, and the smallest it may be made, in points.
const VIEW_SIZE: (f64, f64) = (720.0, 640.0);
const VIEW_MIN: (f64, f64) = (360.0, 320.0);
/// How far each new subject's window is set off from the last, in points, and how many places there are before
/// they start over at the first.
const VIEW_STEP: f64 = 32.0;
const VIEW_SLOTS: usize = 8;
/// What the panel hears when the owner closes a subject's window, with the window's name.
const VIEW_CLOSED: &str = "view-closed";
/// What the panel hears when the owner turns to another app (notch::watch_elsewhere): an open card closes.
const ELSEWHERE: &str = "elsewhere";
/// The settings window (app/settings.html): what the owner added to Jarvis. Made hidden; closing it hides it.
pub(crate) const SETTINGS: &str = "settings";

/// The panel (app/index.html): the notch at the top of the screen, or the first-run steps and the sign-in over
/// the whole screen.
pub(crate) const PANEL: &str = "main";
/// The window for what Jarvis needs the owner to answer (app/ask.html): a permission or Claude's own question,
/// shown apart from the notch, at the screen's top right under the menu bar, where macOS shows its own banners.
/// Made hidden; the page shows it while a question is open and hides it after.
pub(crate) const ASK: &str = "ask";
/// How far the question's window stays from the screen's right edge and from the menu bar, in points.
const ASK_MARGIN: f64 = 12.0;
/// The smallest and largest size the question's page may ask for, in points.
const ASK_MIN: (f64, f64) = (200.0, 48.0);
const ASK_MAX: (f64, f64) = (480.0, 640.0);
/// How tall the menu bar is taken to be where the screen does not say, in points.
const MENU_BAR: f64 = 24.0;
/// The smallest and largest size the panel's page may ask for, in points.
const PANEL_MIN: (f64, f64) = (120.0, 32.0);
const PANEL_MAX: (f64, f64) = (720.0, 900.0);

const DEFAULT_PORT: u16 = 8790;
/// How long the owner's login shell may take to say its PATH before the panel goes on without it.
const SHELL_WAIT: Duration = Duration::from_secs(5);
/// Around the PATH the login shell prints, so whatever its startup files print is left out.
const PATH_MARK: &str = "__JARVIS_PATH__";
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

/// Opens a subject's window, or brings it to the front when it is open already: one window per subject, a new one
/// set off from those open so none hides another. `title`, when given, names it until its page says otherwise; an
/// open window keeps its title when none is given. Async, so the
/// window is made off the main thread's command loop.
#[tauri::command]
async fn open_view(app: AppHandle, window: String, title: Option<String>) -> Result<(), String> {
    let label = view_label(&window).ok_or("not a window name")?;
    let title = title.filter(|title| !title.trim().is_empty());
    if let Some(open) = app.get_webview_window(&label) {
        // Only a new title replaces the one it has (a UI piece brings no title of its own).
        if let Some(title) = &title {
            open.set_title(title).map_err(|error| error.to_string())?;
        }
        return bring_forward(&app, &label);
    }
    let title = title.unwrap_or_else(|| "Jarvis".into());
    let made = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(VIEW_PAGE.into()))
        .title(&title)
        .inner_size(VIEW_SIZE.0, VIEW_SIZE.1)
        .min_inner_size(VIEW_MIN.0, VIEW_MIN.1)
        .visible(false)
        .build()
        .map_err(|error| error.to_string())?;
    if let Some(at) = view_place(&app, &label) {
        made.set_position(PhysicalPosition::new(
            at.0.round() as i32,
            at.1.round() as i32,
        ))
        .map_err(|error| error.to_string())?;
    } else {
        made.center().map_err(|error| error.to_string())?;
    }
    bring_forward(&app, &label)
}

/// Takes a subject's window off the screen (close_window, or nothing left in it). The wrapper already knows, so
/// the panel is not told; a window already gone is fine.
#[tauri::command]
fn close_view(app: AppHandle, window: String) -> Result<(), String> {
    let label = view_label(&window).ok_or("not a window name")?;
    match app.get_webview_window(&label) {
        Some(open) => open.destroy().map_err(|error| error.to_string()),
        None => Ok(()),
    }
}

/// Whether a subject's window is open now.
#[tauri::command]
fn view_open(app: AppHandle, window: String) -> Result<bool, String> {
    let label = view_label(&window).ok_or("not a window name")?;
    Ok(app.get_webview_window(&label).is_some())
}

/// The label of a subject's window, or None for a name outside the rule (src/ui/blocks.ts, WINDOW_NAME): 1 to 40
/// lowercase letters, digits and hyphens, not starting with a hyphen.
fn view_label(window: &str) -> Option<String> {
    let fits = (1..=40).contains(&window.len())
        && !window.starts_with('-')
        && window
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-');
    fits.then(|| format!("{VIEW_PREFIX}{window}"))
}

/// The subject a window's label names, or None for the panel and the settings window.
fn view_name(label: &str) -> Option<&str> {
    let name = label.strip_prefix(VIEW_PREFIX)?;
    view_label(name).map(|_| name)
}

/// Where a new subject's window goes, in physical pixels: on the main display, at the first place no other
/// subject's window has taken. None when the display cannot be read (the window is centred then).
fn view_place(app: &AppHandle, label: &str) -> Option<(f64, f64)> {
    let monitor = app.primary_monitor().ok().flatten()?;
    let scale = monitor.scale_factor();
    let work = monitor.work_area();
    let area = Area {
        x: f64::from(work.position.x),
        y: f64::from(work.position.y),
        width: f64::from(work.size.width) / scale,
        height: f64::from(work.size.height) / scale,
    };
    let taken: Vec<(f64, f64)> = app
        .webview_windows()
        .iter()
        .filter(|(other, _)| other.as_str() != label && view_name(other).is_some())
        .filter_map(|(_, window)| window.outer_position().ok())
        .map(|at| (f64::from(at.x), f64::from(at.y)))
        .collect();
    Some(cascade(area, scale, &taken))
}

/// The first of VIEW_SLOTS places, each VIEW_STEP down and right of the last, around the middle of the area, that
/// no window in `taken` sits at (physical pixels). With every place taken, they are used over again in turn.
fn cascade(area: Area, scale: f64, taken: &[(f64, f64)]) -> (f64, f64) {
    let span = VIEW_STEP * (VIEW_SLOTS - 1) as f64;
    let start = |room: f64, size: f64| ((room - size - span) / 2.0).max(0.0);
    let base = (
        area.x + start(area.width, VIEW_SIZE.0) * scale,
        area.y + start(area.height, VIEW_SIZE.1) * scale,
    );
    let slot = |index: usize| {
        let step = VIEW_STEP * index as f64 * scale;
        (base.0 + step, base.1 + step)
    };
    let near = VIEW_STEP / 2.0 * scale;
    (0..VIEW_SLOTS)
        .map(slot)
        .find(|at| {
            !taken
                .iter()
                .any(|other| (other.0 - at.0).abs() < near && (other.1 - at.1).abs() < near)
        })
        .unwrap_or_else(|| slot(taken.len() % VIEW_SLOTS))
}

/// Brings the settings window to the front; it reads the list afresh when shown.
#[tauri::command]
fn show_settings(app: AppHandle) -> Result<(), String> {
    bring_forward(&app, SETTINGS)
}

/// Where the panel sits: the notch at the top centre of the screen (the conversation), or over the whole screen
/// (the first-run steps and the sign-in).
#[derive(Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
enum Placement {
    Notch,
    Screen,
}

/// Sizes the panel to what its page shows and keeps it in place: the notch hangs from the top of the screen, over
/// the menu bar, and grows down; the first-run steps and the sign-in cover the screen under the menu bar, the
/// desktop blurred behind them. The page calls it whenever what it shows changes size; the window itself is
/// clear, so only the page's own shape is seen, and `glass` (the open card's place, in points) is drawn as glass
/// under it. Answers the top of the screen the notch hangs from, and whether the glass is there.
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
    // The desktop is blurred softly behind the window while it covers the screen; the notch is drawn by the page
    // and its own glass.
    glass::backdrop(&window, placement == Placement::Screen);
    // The notch takes its new size and place in one step, so no frame shows it half moved (notch::hang).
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
    let menu_bar = (work.y - whole.y) / scale;
    let top = notch::lift(&window, placement == Placement::Notch);
    // The full-screen steps have macOS's blur over the whole window, so the card's glass is only for the notch.
    let glass = glass::place(&window, glass.filter(|_| placement == Placement::Notch));
    // The panel starts hidden, so it is first seen where it belongs, not at its first size in the middle.
    window.show().map_err(|error| error.to_string())?;
    let top = top.unwrap_or(notch::Top {
        bar: if menu_bar > 0.0 { menu_bar } else { MENU_BAR },
        notch: 0.0,
        glass: false,
    });
    Ok(notch::Top { glass, ..top })
}

/// Sizes the question's window to its page and shows it at the screen's top right, under the menu bar, without
/// taking the focus from the app the owner is in. The page calls it whenever a question is open and its size
/// changes.
#[tauri::command]
fn place_ask(window: WebviewWindow, width: f64, height: f64) -> Result<(), String> {
    if window.label() != ASK {
        return Err("only the question's window is placed".into());
    }
    // On the screen the notch is on.
    let panel = window.app_handle().get_webview_window(PANEL);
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

/// Hides the question's window once nothing is asked.
#[tauri::command]
fn hide_ask(window: WebviewWindow) -> Result<(), String> {
    if window.label() != ASK {
        return Err("only the question's window is hidden here".into());
    }
    window.hide().map_err(|error| error.to_string())
}

/// The question's window's size in points, kept within bounds and the area, and where its top-left corner goes in
/// physical pixels: at the area's top right, `ASK_MARGIN` in from its edges.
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

/// Lets other windows, such as System Settings, come over the panel until it is placed again.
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

/// A display's area: where it starts in physical pixels, and its size in points.
#[derive(Clone, Copy, Debug)]
struct Area {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// The panel's size in points, kept within bounds and the display, and where its top-left corner goes in
/// physical pixels: the notch at the very top, in the middle; the first-run steps over the whole area.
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

/// The PATH the owner's login shell sets, as their terminal has it. A panel opened from the Finder or the Dock
/// gets almost no PATH of its own, so without this `node`, `claude` and the commands of the MCP servers the owner
/// adds would not be found (as fix-path-env does for Tauri). None when the shell cannot say within SHELL_WAIT.
#[cfg(unix)]
fn login_shell_path() -> Option<OsString> {
    let shell = env::var_os("SHELL")
        .filter(|shell| !shell.is_empty())
        .unwrap_or_else(|| {
            if cfg!(target_os = "macos") {
                "/bin/zsh".into()
            } else {
                "/bin/sh".into()
            }
        });
    let mut child = Command::new(shell)
        // Interactive and login, so both kinds of startup file (.zprofile, .zshrc and the like) are read.
        .arg("-ilc")
        .arg(format!("printf '%s' {PATH_MARK}\"$PATH\"{PATH_MARK}"))
        // Frameworks such as oh-my-zsh would otherwise ask about updates.
        .env("DISABLE_AUTO_UPDATE", "true")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let (sender, answer) = mpsc::channel();
    // Read until the PATH has been printed, not until the output ends: a program the startup files leave
    // running in the background can keep it open long after the shell has finished.
    thread::spawn(move || {
        let mut output = Vec::new();
        let mut chunk = [0; 4096];
        while let Ok(read) = stdout.read(&mut chunk) {
            if read == 0 {
                break;
            }
            output.extend_from_slice(&chunk[..read]);
            if marked_path(&String::from_utf8_lossy(&output)).is_some() {
                break;
            }
        }
        let _ = sender.send(String::from_utf8_lossy(&output).into_owned());
    });
    let output = answer.recv_timeout(SHELL_WAIT).ok();
    // Done with the shell either way; one still asking something after SHELL_WAIT is given up.
    let _ = child.kill();
    let _ = child.wait();
    marked_path(&output?).map(OsString::from)
}

#[cfg(not(unix))]
fn login_shell_path() -> Option<OsString> {
    None
}

/// The PATH between the marks the shell printed, if it printed one.
fn marked_path(output: &str) -> Option<&str> {
    let start = output.find(PATH_MARK)? + PATH_MARK.len();
    let rest = &output[start..];
    let path = rest[..rest.find(PATH_MARK)?].trim();
    (!path.is_empty()).then_some(path)
}

/// The wrapper's PATH: the login shell's first, then where mise and Homebrew put things (for a shell that could
/// not say), then the panel's own, each folder once. Claude Code and the MCP servers the wrapper starts inherit it.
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

/// Node: JARVIS_NODE, or the first `node` on the wrapper's PATH.
fn node(path: &[PathBuf]) -> PathBuf {
    if let Ok(node) = env::var("JARVIS_NODE") {
        return PathBuf::from(node);
    }
    path.iter()
        .map(|dir| dir.join("node"))
        .find(|node| node.is_file())
        .unwrap_or_else(|| PathBuf::from("node"))
}

/// The wrapper built into the app (`bun run sidecars`, beside the app's own program in Contents/MacOS), unless
/// JARVIS_REPO asks for a repository's. None while developing, where the app has no such file.
fn bundled_wrapper(dir: Option<&Path>, repo_asked: bool) -> Option<PathBuf> {
    let path = dir?.join("jarvis-wrapper");
    (!repo_asked && path.is_file()).then_some(path)
}

/// Starts the wrapper built into the app, or `node wrapper/main.ts` in the repository, writing its output to
/// wrapper.log in the data dir.
fn start_wrapper() -> io::Result<Child> {
    let home = PathBuf::from(env::var("HOME").unwrap_or_default());
    let dir = data_dir();
    fs::create_dir_all(&dir)?;
    let mut options = OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let log = options.open(dir.join("wrapper.log"))?;

    let path = wrapper_path(
        login_shell_path().as_ref(),
        &home,
        env::var_os("PATH").as_ref(),
    );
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
    command
        .env("PATH", env::join_paths(&path).map_err(io::Error::other)?)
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
        .manage(voice::Downloads::default())
        .manage(listen::Ear::default())
        .manage(listen::KitDownload::default())
        .manage(speak::Mouth::default())
        .invoke_handler(tauri::generate_handler![
            connection,
            open_link,
            open_view,
            close_view,
            view_open,
            show_settings,
            place_panel,
            lower_panel,
            place_ask,
            hide_ask,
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
            speak::voice_speak_ready
        ])
        .on_window_event(|window, event| {
            let WindowEvent::CloseRequested { api, .. } = event else {
                return;
            };
            // A subject's window closes for good: what showed in it is gone, and the panel tells the wrapper, so
            // Jarvis knows its visuals are closed. Windows do not pile up hidden.
            if let Some(name) = view_name(window.label()) {
                let _ = window
                    .app_handle()
                    .emit_to(PANEL, VIEW_CLOSED, name.to_string());
                return;
            }
            // The settings window and the question's window are hidden, so they can be shown again.
            if window.label() == SETTINGS || window.label() == ASK {
                api.prevent_close();
                let _ = window.hide();
                return;
            }
            // The panel is the app: closing it quits, so the wrapper and Claude Code are let go of
            // (RunEvent::Exit), and the hidden settings window does not keep the app running with nothing on
            // screen.
            window.app_handle().exit(0);
        })
        .setup(|app| {
            let handle = app.handle().clone();
            notch::watch_elsewhere(move || {
                let _ = handle.emit_to(PANEL, ELSEWHERE, ());
            });
            if !listening(port()) {
                match start_wrapper() {
                    Ok(child) => {
                        *app.state::<Wrapper>().0.lock().expect("wrapper lock") = Some(child)
                    }
                    Err(error) => eprintln!("[jarvis] could not start the wrapper: {error}"),
                }
            }
            // The page shows the panel once it has placed it; if it never does (it failed to load), show the
            // panel anyway after a while, so the app is never running with nothing on the screen.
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
        ASK_MARGIN, ASK_MAX, Area, PANEL_MAX, PANEL_MIN, PATH_MARK, Placement, VIEW_SIZE,
        VIEW_SLOTS, VIEW_STEP, ask_placed, bundled_wrapper, cascade, link_allowed, marked_path,
        placed, view_label, view_name, wrapper_path,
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

    #[cfg(unix)]
    #[test]
    fn asks_the_login_shell_for_its_path() {
        // Whatever shell runs the tests: it should answer, and with absolute folders.
        let path = super::login_shell_path().expect("the login shell said its PATH");
        assert!(std::env::split_paths(&path).any(|dir| dir.is_absolute()));
    }

    #[test]
    fn hangs_the_notch_from_the_top_and_puts_the_steps_over_the_screen() {
        // A 1440 by 875 point area at 2x, starting 50 pixels down.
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
        // Kept within bounds and the area, whatever the page asks for.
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
    fn sets_each_new_window_off_from_those_open() {
        let area = Area {
            x: 0.0,
            y: 50.0,
            width: 1440.0,
            height: 875.0,
        };
        let span = VIEW_STEP * (VIEW_SLOTS - 1) as f64;
        let first = cascade(area, 2.0, &[]);
        assert_eq!(
            first,
            (
                (1440.0 - VIEW_SIZE.0 - span) / 2.0 * 2.0,
                50.0 + (875.0 - VIEW_SIZE.1 - span) / 2.0 * 2.0
            )
        );
        let second = cascade(area, 2.0, &[first]);
        assert_eq!(
            second,
            (first.0 + VIEW_STEP * 2.0, first.1 + VIEW_STEP * 2.0)
        );
        // A place freed by a closed window is taken again first; a window moved a little still holds its place.
        let moved = (second.0 + 3.0, second.1 - 3.0);
        assert_eq!(cascade(area, 2.0, &[moved]), first);
        assert_eq!(
            cascade(area, 2.0, &[first, moved]),
            (first.0 + VIEW_STEP * 4.0, first.1 + VIEW_STEP * 4.0)
        );
        // Every place taken: they are used over again, in turn.
        let all: Vec<_> = (0..VIEW_SLOTS)
            .map(|index| {
                let step = VIEW_STEP * index as f64 * 2.0;
                (first.0 + step, first.1 + step)
            })
            .collect();
        assert_eq!(cascade(area, 2.0, &all), first);
        // A small display: the windows start at its corner, not off it.
        let small = Area {
            x: 0.0,
            y: 0.0,
            width: 800.0,
            height: 600.0,
        };
        assert_eq!(cascade(small, 1.0, &[]), (0.0, 0.0));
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
}
