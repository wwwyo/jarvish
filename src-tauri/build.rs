use std::fmt::Write as _;
use std::path::Path;
use std::{env, fs};

use serde_json::Value;

const SHARED: &str = "../src/desktop.json";
const TAURI: &str = "tauri.conf.json";

fn read(path: &str) -> Value {
    println!("cargo::rerun-if-changed={path}");
    let body = fs::read_to_string(path).unwrap_or_else(|error| panic!("{path}: {error}"));
    serde_json::from_str(&body).unwrap_or_else(|error| panic!("{path}: {error}"))
}

fn at<'a>(value: &'a Value, path: &str) -> &'a Value {
    let found = path.split('.').fold(value, |value, key| &value[key]);
    assert!(!found.is_null(), "{path} is missing");
    found
}

fn text(value: &Value, path: &str) -> String {
    at(value, path)
        .as_str()
        .unwrap_or_else(|| panic!("{path} is not text"))
        .to_string()
}

fn number(value: &Value, path: &str) -> u64 {
    at(value, path)
        .as_u64()
        .unwrap_or_else(|| panic!("{path} is not a whole number"))
}

fn joined(value: &Value, path: &str) -> String {
    at(value, path)
        .as_array()
        .unwrap_or_else(|| panic!("{path} is not a list"))
        .iter()
        .map(|part| {
            part.as_str()
                .unwrap_or_else(|| panic!("{path} holds a non-text part"))
        })
        .collect::<Vec<_>>()
        .join("/")
}

fn shared_consts() -> String {
    let shared = read(SHARED);
    let tauri = read(TAURI);
    let frame_iframe = format!(
        "<!doctype html><meta charset=\"utf-8\"><script>\
addEventListener('message',function f(e){{if(e.source!==parent||!e.data||typeof e.data.{document}!=='string')return;\
removeEventListener('message',f);document.open();document.write(e.data.{document});document.close()}});\
parent.postMessage({{{ready}:true}},'*')</script>",
        document = text(&shared, "frame.documentKey"),
        ready = text(&shared, "frame.readyKey"),
    );
    let texts = [
        ("APP_ID", text(&tauri, "identifier")),
        ("DATA_DIR_ENV", text(&shared, "dataDir.env")),
        ("DATA_DIR_MACOS", joined(&shared, "dataDir.macos")),
        ("DATA_DIR_OTHER", joined(&shared, "dataDir.other")),
        ("PANEL", text(&shared, "windows.panel")),
        ("ACTIONS", text(&shared, "windows.actions")),
        ("SETTINGS", text(&shared, "windows.settings")),
        ("CONTEXT", text(&shared, "windows.context")),
        ("EVAL", text(&shared, "windows.eval")),
        ("SPACES", text(&shared, "windows.spaces")),
        ("SPACE_PREFIX", text(&shared, "windows.spacePrefix")),
        ("SPACE_CLOSED", text(&shared, "events.spaceClosed")),
        ("ELSEWHERE", text(&shared, "events.elsewhere")),
        ("DISPLAY_MOVED", text(&shared, "events.displayMoved")),
        ("EDGE_NEAR", text(&shared, "events.edgeNear")),
        ("VOICE_CHANGED", text(&shared, "events.voiceChanged")),
        ("EVAL_RECORDED", text(&shared, "events.evalRecorded")),
        ("SPACE_POINT", text(&shared, "events.spacePoint")),
        ("POINTER_AT", text(&shared, "events.pointerAt")),
        ("CARRYING", text(&shared, "events.carrying")),
        ("DICTATION_HELD", text(&shared, "events.dictationHeld")),
        ("FRAME_CSP", text(&shared, "frame.csp")),
        ("FRAME_IFRAME", frame_iframe),
        ("EVAL_FOLDER", text(&shared, "eval.folder")),
        ("EVAL_SET", text(&shared, "eval.set")),
        ("EVAL_RUNS", text(&shared, "eval.runs")),
    ];
    let numbers = [
        (
            "SPACE_NAME_MAX",
            "usize",
            number(&shared, "windows.spaceNameMax"),
        ),
        ("EVAL_ID_MAX", "usize", number(&shared, "eval.idMax")),
    ];
    let widths = [
        ("CONTEXT_WIDTH", number(&shared, "windows.contextWidth")),
        ("SPACE_WIDTH", number(&shared, "windows.spaceWidth")),
    ];
    let port = u16::try_from(number(&shared, "port")).expect("port is not a port");
    let mut out = format!("pub(crate) const DEFAULT_PORT: u16 = {port};\n");
    for (name, value) in texts {
        writeln!(out, "pub(crate) const {name}: &str = {value:?};").unwrap();
    }
    for (name, kind, value) in numbers {
        writeln!(out, "pub(crate) const {name}: {kind} = {value};").unwrap();
    }
    for (name, value) in widths {
        writeln!(out, "pub(crate) const {name}: f64 = {value}.0;").unwrap();
    }
    out
}

fn main() {
    let out = env::var("OUT_DIR").expect("OUT_DIR");
    fs::write(Path::new(&out).join("shared.rs"), shared_consts()).expect("shared.rs");
    // hearing's SpeechAnalyzer part is Swift and links the system's Swift libraries, which a binary built for a
    // macOS older than 12 (Tauri's default minimum) names by @rpath: point that at the system's own.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo::rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
    }
    tauri_build::build()
}
