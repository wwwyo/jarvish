// The settings window's voice section: which speech recognition model Jarvis hears with (from the hearing
// crate's menu, downloaded into the data folder) and which engine and voice it speaks with (from the speaking
// crate, with the Style-Bert-VITS2 voices downloaded into the data folder too). The owner's choices are kept in voice.json in the data folder, for the voice engine to read. Only the
// settings window calls these commands. The language is not chosen here: it is the owner's pick in the settings
// window, which the page passes in.
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;

use hearing::models::{Engine, Languages, ModelInfo};
use hearing::{CATALOG, DEFAULT_MODEL, Fetch, ModelStore};
use serde::{Deserialize, Serialize};
use speaking::sbv2::{self, Sbv2, VoiceInfo, VoiceStore};
use speaking::{DEFAULT_ENGINE, ENGINES, EngineInfo, SBV2_ENGINE, Speak, Voice};
use tauri::ipc::Response;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};

use crate::speak::Mouth;
use crate::voice_kit::Kit;
use crate::{PANEL, SETTINGS, data_dir};

/// The longest voice id kept (an engine's ids are short; this only keeps the file small).
const VOICE_ID_MAX: usize = 200;
/// The longest text a voice reads as a sample.
const SAMPLE_MAX: usize = 200;

/// The owner's choices. A missing one means the default.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Choices {
    pub model: Option<String>,
    pub engine: Option<String>,
    pub voice: Option<String>,
}

/// One model on the menu, for the page.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelView {
    id: &'static str,
    name: &'static str,
    engine: &'static str,
    /// The language codes it knows; `None` for nearly every language.
    languages: Option<&'static [&'static str]>,
    accuracy: u8,
    speed: u8,
    disk_mb: u32,
    download_mb: u32,
    license: &'static str,
    /// Built into macOS: nothing to download or remove.
    system: bool,
    /// For a model built into macOS: why it cannot be used here (`needs-macos-26`, `not-on-this-mac`,
    /// `not-in-this-build`).
    unavailable: Option<&'static str>,
    /// Downloaded; for a model built into macOS, usable here.
    installed: bool,
    /// While it downloads: the bytes so far.
    downloaded: Option<u64>,
    /// Why the last download failed.
    error: Option<String>,
}

/// One speaking engine on the menu, for the page.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineView {
    id: &'static str,
    name: &'static str,
    languages: Option<&'static [&'static str]>,
    /// Runs on its own on this Mac (AivisSpeech, VOICEVOX), so it must be started first.
    local_app: bool,
    /// Its voices are downloaded here (Style-Bert-VITS2): the page lists them from `downloadVoices`.
    downloads_voices: bool,
}

/// One Style-Bert-VITS2 voice the owner can download, for the page.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadVoiceView {
    id: &'static str,
    name: &'static str,
    license: &'static str,
    /// What downloading it fetches now: the voice, and BERT and the dictionary with the first one.
    download_mb: u32,
    installed: bool,
    /// While it downloads: the bytes so far, and of how many.
    downloaded: Option<u64>,
    total: Option<u64>,
    error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceSettings {
    models: Vec<ModelView>,
    engines: Vec<EngineView>,
    download_voices: Vec<DownloadVoiceView>,
    model: String,
    engine: String,
    voice: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceView {
    id: String,
    name: String,
    language: String,
}

/// A download under way, or the last one that failed.
#[derive(Debug, Default)]
pub(crate) struct Download {
    pub(crate) bytes: u64,
    total: Option<u64>,
    pub(crate) running: bool,
    cancel: Arc<AtomicBool>,
    pub(crate) error: Option<String>,
}

/// The downloads, by model or Style-Bert-VITS2 voice id. The settings window starts them, and so does the panel for the chosen model.
#[derive(Default)]
pub struct Downloads(pub(crate) Arc<Mutex<HashMap<String, Download>>>);

fn voice_file(dir: &Path) -> PathBuf {
    dir.join("voice.json")
}

pub(crate) fn models_dir(dir: &Path) -> PathBuf {
    dir.join("models")
}

fn voices_dir(dir: &Path) -> PathBuf {
    dir.join("voices")
}

/// The transcription model the owner chose, or the default.
pub(crate) fn chosen_model(dir: &Path) -> String {
    read_choices(dir)
        .model
        // A model built into macOS that cannot run here (picked on another Mac, or before an update went back)
        // gives way to the default.
        .filter(|model| ModelInfo::get(model).is_none_or(|info| info.unavailable().is_none()))
        .unwrap_or_else(|| DEFAULT_MODEL.into())
}

/// The choices kept in the data folder; the defaults when there are none or the file cannot be read.
pub(crate) fn read_choices(dir: &Path) -> Choices {
    fs::read(voice_file(dir))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn write_choices(dir: &Path, choices: &Choices) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|error| error.to_string())?;
    let json = serde_json::to_vec_pretty(choices).map_err(|error| error.to_string())?;
    // Written beside it and moved in place, so a crash never leaves half a file.
    let partial = dir.join(".voice.json.partial");
    fs::write(&partial, json).map_err(|error| error.to_string())?;
    fs::rename(&partial, voice_file(dir)).map_err(|error| error.to_string())
}

/// Only known models and engines, and a short voice id, are kept.
fn check_choices(choices: &Choices) -> Result<(), String> {
    if let Some(model) = &choices.model
        && !CATALOG.iter().any(|m| m.id == model)
    {
        return Err(format!("no model {model:?}"));
    }
    if let Some(engine) = &choices.engine
        && EngineInfo::get(engine).is_none()
    {
        return Err(format!("no engine {engine:?}"));
    }
    if let Some(voice) = &choices.voice
        && (voice.is_empty() || voice.len() > VOICE_ID_MAX || voice.chars().any(char::is_control))
    {
        return Err("not a voice".into());
    }
    Ok(())
}

fn languages(languages: Languages) -> Option<&'static [&'static str]> {
    match languages {
        Languages::Many => None,
        Languages::Only(codes) => Some(codes),
    }
}

fn speaking_languages(languages: speaking::Languages) -> Option<&'static [&'static str]> {
    match languages {
        speaking::Languages::Many => None,
        speaking::Languages::Only(codes) => Some(codes),
    }
}

fn settings_view(dir: &Path, downloads: &HashMap<String, Download>) -> VoiceSettings {
    let store = ModelStore::new(models_dir(dir));
    let choices = read_choices(dir);
    let models = store
        .list()
        .into_iter()
        .map(|status| {
            let info = status.info;
            let download = downloads.get(info.id);
            ModelView {
                id: info.id,
                name: info.name,
                engine: match info.engine {
                    Engine::Whisper => "whisper",
                    Engine::SenseVoice => "sense-voice",
                    Engine::SpeechAnalyzer => "speech-analyzer",
                },
                languages: languages(info.languages),
                accuracy: info.accuracy,
                speed: info.speed,
                disk_mb: info.disk_mb,
                download_mb: info.download_mb,
                license: info.license,
                system: info.is_system(),
                unavailable: info.unavailable().map(|why| why.code()),
                installed: status.installed,
                downloaded: download.filter(|d| d.running).map(|d| d.bytes),
                error: download.and_then(|d| d.error.clone()),
            }
        })
        .collect();
    let engines = ENGINES
        .iter()
        .map(|engine| EngineView {
            id: engine.id,
            name: engine.name,
            languages: speaking_languages(engine.languages),
            local_app: engine.address.is_some(),
            downloads_voices: engine.downloads_voices,
        })
        .collect();
    let voices = VoiceStore::new(voices_dir(dir));
    let download_voices = voices
        .list()
        .into_iter()
        .map(|status| {
            let info = status.info;
            let download = downloads.get(info.id);
            let running = download.filter(|d| d.running);
            DownloadVoiceView {
                id: info.id,
                name: info.name,
                license: info.license,
                download_mb: voices.download_bytes(info.id).div_ceil(1_000_000) as u32,
                installed: status.installed,
                downloaded: running.map(|d| d.bytes),
                total: running.and_then(|d| d.total),
                error: download.and_then(|d| d.error.clone()),
            }
        })
        .collect();
    VoiceSettings {
        models,
        engines,
        download_voices,
        model: choices.model.unwrap_or_else(|| DEFAULT_MODEL.into()),
        engine: choices.engine.unwrap_or_else(|| DEFAULT_ENGINE.into()),
        voice: choices.voice,
    }
}

/// The voice is picked in the settings window and in the first-run steps, which show in the panel.
fn from_picker(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == SETTINGS || window.label() == PANEL {
        Ok(())
    } else {
        Err("only the settings window and the first-run steps pick the voice".into())
    }
}

/// These commands answer the settings window only.
fn from_settings(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == SETTINGS {
        Ok(())
    } else {
        Err("only the settings window changes the voice".into())
    }
}

#[tauri::command]
pub fn voice_settings(
    window: WebviewWindow,
    downloads: State<'_, Downloads>,
) -> Result<VoiceSettings, String> {
    from_picker(&window)?;
    let downloads = downloads.0.lock().map_err(|error| error.to_string())?;
    Ok(settings_view(&data_dir(), &downloads))
}

/// Keeps the owner's choices. A model is chosen only once it is downloaded.
#[tauri::command]
pub fn voice_pick(app: AppHandle, window: WebviewWindow, choices: Choices) -> Result<(), String> {
    from_picker(&window)?;
    check_choices(&choices)?;
    let dir = data_dir();
    if let Some(model) = &choices.model
        && !ModelStore::new(models_dir(&dir)).is_installed(model)
    {
        return Err(format!("{model} is not downloaded"));
    }
    write_choices(&dir, &choices)?;
    // The panel listens again with the new model, and reads with the new voice.
    let _ = app.emit_to(PANEL, VOICE_CHANGED, ());
    Ok(())
}

/// Told to the panel when the owner changes a voice choice.
pub const VOICE_CHANGED: &str = "voice-changed";

/// The voices an engine has now. A local engine (AivisSpeech, VOICEVOX) must be running.
#[tauri::command]
pub async fn voice_voices(window: WebviewWindow, engine: String) -> Result<Vec<VoiceView>, String> {
    from_picker(&window)?;
    let info = EngineInfo::get(&engine).ok_or_else(|| format!("no engine {engine:?}"))?;
    tauri::async_runtime::spawn_blocking(move || {
        let voices = if info.downloads_voices {
            sbv2::voices(&VoiceStore::new(voices_dir(&data_dir())))
        } else {
            info.open()?.voices()?
        };
        Ok::<_, speaking::Error>(
            voices
                .into_iter()
                .map(|voice| VoiceView {
                    id: voice.id,
                    name: voice.name,
                    language: voice.language,
                })
                .collect(),
        )
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())
}

/// A short sample read by a voice, as a WAV file the page plays.
#[tauri::command]
pub async fn voice_sample(
    window: WebviewWindow,
    engine: String,
    voice: String,
    text: String,
) -> Result<Response, String> {
    from_picker(&window)?;
    let info = EngineInfo::get(&engine).ok_or_else(|| format!("no engine {engine:?}"))?;
    let text: String = text
        .chars()
        .filter(|c| !c.is_control())
        .take(SAMPLE_MAX)
        .collect();
    let wav = tauri::async_runtime::spawn_blocking(move || {
        let mut speak = open_engine(info)?;
        // Samples are read at the voice's own pace.
        speak.set_speed(1.0);
        speak.synthesize(&text, &voice)
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())?;
    Ok(Response::new(wav))
}

/// Starts downloading a model; the page follows it through voice_settings.
#[tauri::command]
pub fn voice_download(
    window: WebviewWindow,
    downloads: State<'_, Downloads>,
    id: String,
) -> Result<(), String> {
    from_settings(&window)?;
    start_download(&downloads.0, &id)
}

/// Starts downloading a model in the background, unless it is downloading already.
pub(crate) fn start_download(
    downloads: &Arc<Mutex<HashMap<String, Download>>>,
    id: &str,
) -> Result<(), String> {
    let id = id.to_string();
    let voice = VoiceInfo::get(&id).is_some();
    if !voice && !CATALOG.iter().any(|m| m.id == id) {
        return Err(format!("no model {id:?}"));
    }
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut all = downloads.lock().map_err(|error| error.to_string())?;
        if let Some(download) = all.get(&id).filter(|d| d.running) {
            // A cancelled download stops at its next chunk; a new one waits until it has, so the two never
            // write the same folder.
            return if download.cancel.load(Ordering::Relaxed) {
                Err("the last download is still stopping; try again in a moment".into())
            } else {
                Ok(())
            };
        }
        all.insert(
            id.clone(),
            Download {
                running: true,
                cancel: cancel.clone(),
                ..Default::default()
            },
        );
    }
    let downloads = downloads.clone();
    thread::spawn(move || {
        let progress = |bytes: u64, total: Option<u64>| {
            if let Ok(mut all) = downloads.lock()
                && let Some(download) = all.get_mut(&id)
            {
                download.bytes = bytes;
                download.total = total;
            }
            !cancel.load(Ordering::Relaxed)
        };
        let dir = data_dir();
        let result = if voice {
            // Voices download one at a time: the first two would both fetch the kit into the same files.
            let _one = VOICE_DOWNLOAD.lock();
            VoiceStore::new(voices_dir(&dir))
                .download(&id, &mut Curl, &mut |p| progress(p.bytes, Some(p.total)))
                .map_err(|error| error.to_string())
        } else {
            ModelStore::new(models_dir(&dir))
                .download(&id, &mut Curl, &mut |p| progress(p.bytes, None))
                .map_err(|error| error.to_string())
        };
        if let Ok(mut all) = downloads.lock() {
            match result {
                Ok(()) => {
                    all.remove(&id);
                }
                Err(_) if cancel.load(Ordering::Relaxed) => {
                    all.remove(&id);
                }
                Err(error) => {
                    if let Some(download) = all.get_mut(&id) {
                        download.running = false;
                        download.error = Some(error.to_string());
                    }
                }
            }
        }
    });
    Ok(())
}

/// Held while a Style-Bert-VITS2 voice downloads.
static VOICE_DOWNLOAD: Mutex<()> = Mutex::new(());

/// Stops a download; nothing of it is kept.
#[tauri::command]
pub fn voice_cancel(
    window: WebviewWindow,
    downloads: State<'_, Downloads>,
    id: String,
) -> Result<(), String> {
    from_settings(&window)?;
    let all = downloads.0.lock().map_err(|error| error.to_string())?;
    if let Some(download) = all.get(&id) {
        download.cancel.store(true, Ordering::Relaxed);
    }
    Ok(())
}

/// Removes a downloaded model or Style-Bert-VITS2 voice. The chosen one is kept, so the voice always has a model
/// to open and a voice to read with.
#[tauri::command]
pub fn voice_remove(
    window: WebviewWindow,
    downloads: State<'_, Downloads>,
    id: String,
) -> Result<(), String> {
    from_settings(&window)?;
    let dir = data_dir();
    let choices = read_choices(&dir);
    let voice = VoiceInfo::get(&id).is_some();
    let chosen = if voice {
        choices.engine.as_deref() == Some(SBV2_ENGINE) && choices.voice.as_deref() == Some(&id)
    } else {
        choices.model.as_deref().unwrap_or(DEFAULT_MODEL) == id
    };
    if chosen {
        return Err("the chosen one is kept".into());
    }
    let mut all = downloads.0.lock().map_err(|error| error.to_string())?;
    if all.get(&id).is_some_and(|d| d.running) {
        return Err("it is downloading".into());
    }
    all.remove(&id);
    if !voice {
        return ModelStore::new(models_dir(&dir))
            .remove(&id)
            .map_err(|error| error.to_string());
    }
    VoiceStore::new(voices_dir(&dir))
        .remove(&id)
        .map_err(|error| error.to_string())?;
    // The models it had loaded are let go: the last voice takes BERT with it.
    forget_sbv2();
    window.app_handle().state::<Mouth>().forget(SBV2_ENGINE);
    Ok(())
}

/// The Style-Bert-VITS2 engine, one for the app: BERT alone is 650 MB, so the panel and the samples share it.
static SBV2: Mutex<Option<Arc<Mutex<Sbv2>>>> = Mutex::new(None);

fn sbv2_engine() -> Result<MutexGuard<'static, Option<Arc<Mutex<Sbv2>>>>, speaking::Error> {
    SBV2.lock()
        .map_err(|error| speaking::Error(error.to_string()))
}

fn forget_sbv2() {
    if let Ok(mut engine) = sbv2_engine() {
        *engine = None;
    }
}

/// Opens an engine: its own way, or for Style-Bert-VITS2, on the ONNX Runtime the listener loads (from the
/// voice kit) with the voices in the data folder.
pub(crate) fn open_engine(info: &'static EngineInfo) -> Result<Box<dyn Speak>, speaking::Error> {
    if info.id != SBV2_ENGINE {
        return info.open();
    }
    let mut engine = sbv2_engine()?;
    if engine.is_none() {
        let dir = data_dir();
        let kit = Kit::new(&dir);
        if !kit.is_installed() {
            return Err(speaking::Error::new("the voice kit is not downloaded yet"));
        }
        crate::listen::load_onnx(&kit).map_err(speaking::Error)?;
        let environment = hearing::onnx::environment()
            .ok_or_else(|| speaking::Error::new("ONNX Runtime did not load"))?;
        *engine = Some(Arc::new(Mutex::new(Sbv2::new(
            VoiceStore::new(voices_dir(&dir)),
            environment,
        ))));
    }
    Ok(Box::new(Shared(engine.clone().expect("opened above"))))
}

/// The one Style-Bert-VITS2 engine, as each caller holds it.
struct Shared(Arc<Mutex<Sbv2>>);

impl Shared {
    fn lock(&self) -> Result<MutexGuard<'_, Sbv2>, speaking::Error> {
        self.0
            .lock()
            .map_err(|error| speaking::Error(error.to_string()))
    }
}

impl Speak for Shared {
    fn voices(&mut self) -> Result<Vec<Voice>, speaking::Error> {
        self.lock()?.voices()
    }

    fn synthesize(&mut self, text: &str, voice: &str) -> Result<Vec<u8>, speaking::Error> {
        self.lock()?.synthesize(text, voice)
    }

    fn prepare(&mut self, voice: &str) -> Result<(), speaking::Error> {
        self.lock()?.prepare(voice)
    }

    fn set_speed(&mut self, speed: f32) {
        if let Ok(mut engine) = self.lock() {
            engine.set_speed(speed);
        }
    }
}

/// Downloads with the Mac's own curl, https only (redirects too). The hearing crate checks every file against
/// its checksum before the model counts as installed.
pub(crate) struct Curl;

impl Fetch for Curl {
    fn fetch(
        &mut self,
        url: &str,
        out: &mut dyn Write,
        progress: &mut dyn FnMut(u64, Option<u64>) -> bool,
    ) -> Result<(), hearing::Error> {
        curl(url, out, progress).map_err(hearing::Error)
    }
}

impl sbv2::Fetch for Curl {
    fn fetch(
        &mut self,
        url: &str,
        out: &mut dyn Write,
        progress: &mut dyn FnMut(u64, Option<u64>) -> bool,
    ) -> Result<(), speaking::Error> {
        curl(url, out, progress).map_err(speaking::Error)
    }
}

fn curl(
    url: &str,
    out: &mut dyn Write,
    progress: &mut dyn FnMut(u64, Option<u64>) -> bool,
) -> Result<(), String> {
    let mut child = Command::new("curl")
        .args(curl_args(url))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("cannot run curl: {error}"))?;
    let mut body = child.stdout.take().expect("piped stdout");
    let mut buffer = vec![0; 64 * 1024];
    let mut bytes = 0u64;
    loop {
        let read = match body.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => read,
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("download stopped: {error}"));
            }
        };
        if let Err(error) = out.write_all(&buffer[..read]) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("cannot save the download: {error}"));
        }
        bytes += read as u64;
        if !progress(bytes, None) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("cancelled".into());
        }
    }
    let mut errors = String::new();
    if let Some(mut stderr) = child.stderr.take() {
        let _ = stderr.read_to_string(&mut errors);
    }
    let status = child.wait().map_err(|error| error.to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("download failed: {}", errors.trim()))
    }
}

fn curl_args(url: &str) -> Vec<&str> {
    vec![
        "--fail",
        "--location",
        "--silent",
        "--show-error",
        "--proto",
        "=https",
        "--proto-redir",
        "=https",
        "--max-redirs",
        "5",
        "--",
        url,
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("jarvis-voice-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn keeps_the_choices_and_falls_back_to_the_defaults() {
        let dir = temp_dir("choices");
        let view = settings_view(&dir, &HashMap::new());
        assert_eq!(view.model, DEFAULT_MODEL);
        assert_eq!(view.engine, DEFAULT_ENGINE);
        assert_eq!(view.voice, None);
        assert!(view.models.iter().all(|m| !m.installed));

        let choices = Choices {
            model: None,
            engine: Some("voicevox".into()),
            voice: Some("3".into()),
        };
        write_choices(&dir, &choices).unwrap();
        assert_eq!(read_choices(&dir), choices);
        let view = settings_view(&dir, &HashMap::new());
        assert_eq!(view.engine, "voicevox");
        assert_eq!(view.voice.as_deref(), Some("3"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_broken_file_reads_as_the_defaults() {
        let dir = temp_dir("broken");
        fs::create_dir_all(&dir).unwrap();
        fs::write(voice_file(&dir), "not json").unwrap();
        assert_eq!(read_choices(&dir), Choices::default());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn keeps_only_known_models_and_engines() {
        let pick = |model: Option<&str>, engine: Option<&str>, voice: Option<&str>| Choices {
            model: model.map(Into::into),
            engine: engine.map(Into::into),
            voice: voice.map(Into::into),
        };
        assert!(check_choices(&pick(Some(DEFAULT_MODEL), Some("say"), Some("Samantha"))).is_ok());
        assert!(check_choices(&pick(Some("nope"), None, None)).is_err());
        assert!(check_choices(&pick(None, Some("nope"), None)).is_err());
        assert!(check_choices(&pick(None, None, Some(""))).is_err());
        assert!(check_choices(&pick(None, None, Some("a\nb"))).is_err());
        assert!(check_choices(&pick(None, None, Some(&"x".repeat(VOICE_ID_MAX + 1)))).is_err());
    }

    #[test]
    fn shows_a_running_download_and_the_last_failure() {
        let dir = temp_dir("downloads");
        let mut downloads = HashMap::new();
        downloads.insert(
            DEFAULT_MODEL.to_string(),
            Download {
                bytes: 42,
                running: true,
                ..Default::default()
            },
        );
        downloads.insert(
            CATALOG[1].id.to_string(),
            Download {
                error: Some("download failed".into()),
                ..Default::default()
            },
        );
        let view = settings_view(&dir, &downloads);
        assert_eq!(view.models[0].downloaded, Some(42));
        assert_eq!(view.models[1].downloaded, None);
        assert_eq!(view.models[1].error.as_deref(), Some("download failed"));
    }

    #[test]
    fn shows_why_speech_analyzer_cannot_run_here() {
        let dir = temp_dir("system");
        let view = settings_view(&dir, &HashMap::new());
        let model = view
            .models
            .iter()
            .find(|m| m.engine == "speech-analyzer")
            .expect("on the menu");
        assert!(model.system);
        assert_eq!(model.download_mb, 0);
        assert_eq!(model.installed, model.unavailable.is_none());
        assert!(
            view.models
                .iter()
                .filter(|m| !m.system)
                .all(|m| m.unavailable.is_none())
        );
    }

    #[test]
    fn a_system_model_that_cannot_run_here_gives_way_to_the_default() {
        let dir = temp_dir("system-pick");
        let id = "apple-speech-analyzer";
        write_choices(
            &dir,
            &Choices {
                model: Some(id.into()),
                ..Choices::default()
            },
        )
        .unwrap();
        let usable = ModelInfo::get(id).unwrap().unavailable().is_none();
        let expected = if usable { id } else { DEFAULT_MODEL };
        assert_eq!(chosen_model(&dir), expected);
    }

    #[test]
    fn lists_the_style_bert_vits2_voices_with_their_licence_and_download() {
        let dir = temp_dir("sbv2");
        let mut downloads = HashMap::new();
        downloads.insert(
            sbv2::VOICES[0].id.to_string(),
            Download {
                bytes: 7,
                total: Some(9),
                running: true,
                ..Default::default()
            },
        );
        let view = settings_view(&dir, &downloads);
        let engine = view.engines.iter().find(|e| e.id == SBV2_ENGINE).unwrap();
        assert!(engine.downloads_voices && !engine.local_app);
        assert_eq!(view.download_voices.len(), sbv2::VOICES.len());
        let first = &view.download_voices[0];
        assert!(!first.installed && !first.license.is_empty());
        assert_eq!((first.downloaded, first.total), (Some(7), Some(9)));
        // The first voice brings BERT and the dictionary with it.
        assert!(first.download_mb > 700);
        assert_eq!(view.download_voices[1].downloaded, None);
    }

    #[test]
    fn downloads_over_https_only() {
        let args = curl_args("https://example.com/model.bin");
        assert!(args.windows(2).any(|w| w == ["--proto", "=https"]));
        assert!(args.windows(2).any(|w| w == ["--proto-redir", "=https"]));
        assert_eq!(
            args[args.len() - 2..],
            ["--", "https://example.com/model.bin"]
        );
    }
}
