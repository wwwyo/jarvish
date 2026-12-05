// The settings window's voice section: which speech recognition model Jarvis hears with (from the hearing
// crate's menu, downloaded into the data folder) and which engine and voice it speaks with (from the speaking
// crate; a speech.cpp engine's model is downloaded into the same folder). The owner's choices are kept in
// voice.json in the data folder, for the voice engine to read. Only the settings window calls these commands.
// The language is not chosen here: it is the owner's pick in the settings window, which the page passes in.
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;

use hearing::models::{Engine, Languages, ModelInfo};
use hearing::{CATALOG, Fetch, ModelStore, default_model};
use serde::{Deserialize, Serialize};
use speaking::speech_cpp;
use speaking::{DEFAULT_ENGINE, ENGINES, EngineInfo};
use tauri::ipc::Response;
use tauri::{AppHandle, Emitter, State, WebviewWindow};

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
    /// A speech.cpp engine's model, which is downloaded before it speaks.
    model: Option<EngineModelView>,
}

/// A speech.cpp engine's model, for the page.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineModelView {
    id: &'static str,
    download_mb: u32,
    license: &'static str,
    installed: bool,
    /// While it downloads: the bytes so far.
    downloaded: Option<u64>,
    /// Why the last download failed.
    error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceSettings {
    models: Vec<ModelView>,
    engines: Vec<EngineView>,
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
    pub(crate) running: bool,
    cancel: Arc<AtomicBool>,
    pub(crate) error: Option<String>,
}

/// The downloads, by model id. The settings window starts them, and so does the panel for the chosen model.
#[derive(Default)]
pub struct Downloads(pub(crate) Arc<Mutex<HashMap<String, Download>>>);

fn voice_file(dir: &Path) -> PathBuf {
    dir.join("voice.json")
}

pub(crate) fn models_dir(dir: &Path) -> PathBuf {
    dir.join("models")
}

/// speech.cpp's `speech` program: JARVIS_SPEECH while developing, else the one built into the app (`bun run
/// sidecars`, beside the app's own program in Contents/MacOS), else, in a development build only, a `speech`
/// on the PATH.
pub(crate) fn speech_program() -> Option<PathBuf> {
    if let Some(program) = std::env::var_os("JARVIS_SPEECH") {
        return Some(program.into());
    }
    let beside = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join("speech")));
    let beside = beside.filter(|p| p.is_file());
    // Only a development build looks on PATH; the app runs the program it ships.
    if beside.is_some() || !cfg!(debug_assertions) {
        return beside;
    }
    std::env::split_paths(&std::env::var_os("PATH")?)
        .map(|dir| dir.join("speech"))
        .find(|p| p.is_file())
}

/// Tells the speaking crate where speech.cpp and the models are, once at start.
pub(crate) fn set_speech_places() {
    speech_cpp::set_places(speech_cpp::Places {
        program: speech_program().unwrap_or_else(|| "speech".into()),
        models: models_dir(&data_dir()),
    });
}

/// The transcription model the owner chose, or the default for `language` (Haas for Japanese, Parakeet v3 for
/// English).
pub(crate) fn chosen_model(dir: &Path, language: &str) -> String {
    read_choices(dir)
        .model
        // A model that is no longer on the menu, that does not know the language, or that is built into macOS and
        // cannot run here (picked on another Mac, or before an update went back) gives way to the default.
        .filter(|model| {
            ModelInfo::get(model).is_some_and(|info| {
                info.unavailable().is_none() && info.languages.supports(language)
            })
        })
        .unwrap_or_else(|| default_model(language).into())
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
    let Languages::Only(codes) = languages;
    Some(codes)
}

fn speaking_languages(languages: speaking::Languages) -> Option<&'static [&'static str]> {
    match languages {
        speaking::Languages::Many => None,
        speaking::Languages::Only(codes) => Some(codes),
    }
}

fn settings_view(
    dir: &Path,
    downloads: &HashMap<String, Download>,
    language: &str,
) -> VoiceSettings {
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
                    Engine::SpeechAnalyzer => "speech-analyzer",
                    Engine::SpeechCpp => "speech-cpp",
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
    let speech_store = speech_cpp::Store::new(models_dir(dir));
    let engines = ENGINES
        .iter()
        .map(|engine| EngineView {
            id: engine.id,
            name: engine.name,
            languages: speaking_languages(engine.languages),
            model: speech_cpp::model(engine.id).map(|model| {
                let download = downloads.get(model.id);
                EngineModelView {
                    id: model.id,
                    download_mb: model.download_mb,
                    license: model.license,
                    installed: speech_store.is_installed(model),
                    downloaded: download.filter(|d| d.running).map(|d| d.bytes),
                    error: download.and_then(|d| d.error.clone()),
                }
            }),
        })
        .collect();
    VoiceSettings {
        models,
        engines,
        model: chosen_model(dir, language),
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
    language: String,
) -> Result<VoiceSettings, String> {
    // Read only: the transcription test's window lists the models it can run too.
    if window.label() != crate::eval::EVAL {
        from_picker(&window)?;
    }
    let downloads = downloads.0.lock().map_err(|error| error.to_string())?;
    Ok(settings_view(&data_dir(), &downloads, &language))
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

/// The voices an engine has now. A speech.cpp engine must have its model downloaded.
#[tauri::command]
pub async fn voice_voices(window: WebviewWindow, engine: String) -> Result<Vec<VoiceView>, String> {
    from_picker(&window)?;
    let info = EngineInfo::get(&engine).ok_or_else(|| format!("no engine {engine:?}"))?;
    tauri::async_runtime::spawn_blocking(move || {
        let voices = info.open()?.voices()?;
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

/// A short sample read by a voice, as a WAV file the page plays. It is read by the same engines the panel reads
/// with (speak.rs), so a speech.cpp model is loaded once, not once for each sample.
#[tauri::command]
pub async fn voice_sample(
    app: AppHandle,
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
    let wav = crate::speak::sample(app, info, voice, text).await?;
    Ok(Response::new(wav))
}

/// A speaking engine's model, by its id.
fn speech_model(id: &str) -> Option<&'static speech_cpp::Model> {
    speech_cpp::MODELS.iter().find(|m| m.id == id)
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
    if !CATALOG.iter().any(|m| m.id == id) && speech_model(&id).is_none() {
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
        let dir = models_dir(&data_dir());
        let progress = |bytes: u64| {
            if let Ok(mut all) = downloads.lock()
                && let Some(download) = all.get_mut(&id)
            {
                download.bytes = bytes;
            }
            !cancel.load(Ordering::Relaxed)
        };
        let result = match speech_model(&id) {
            Some(model) => speech_cpp::Store::new(dir)
                .download(model, &mut Curl, &mut |bytes, _| progress(bytes))
                .map_err(|error| error.to_string()),
            None => ModelStore::new(dir)
                .download(&id, &mut Curl, &mut |p: hearing::Progress| {
                    progress(p.bytes)
                })
                .map_err(|error| error.to_string()),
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
                        download.error = Some(error);
                    }
                }
            }
        }
    });
    Ok(())
}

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

/// Removes a downloaded model. The chosen transcription model (in `language`) is kept, so the voice always has a model to open; a
/// speaking engine's may go, and Jarvis reads with macOS's voice until it is downloaded again.
#[tauri::command]
pub fn voice_remove(
    window: WebviewWindow,
    downloads: State<'_, Downloads>,
    id: String,
    language: String,
) -> Result<(), String> {
    from_settings(&window)?;
    let dir = data_dir();
    if let Some(model) = speech_model(&id) {
        let mut all = downloads.0.lock().map_err(|error| error.to_string())?;
        if all.get(&id).is_some_and(|d| d.running) {
            return Err("the model is downloading".into());
        }
        all.remove(&id);
        return speech_cpp::Store::new(models_dir(&dir))
            .remove(model)
            .map_err(|error| error.to_string());
    }
    let chosen = chosen_model(&dir, &language);
    if chosen == id {
        return Err("the chosen model is kept".into());
    }
    let mut all = downloads.0.lock().map_err(|error| error.to_string())?;
    if all.get(&id).is_some_and(|d| d.running) {
        return Err("the model is downloading".into());
    }
    all.remove(&id);
    ModelStore::new(models_dir(&dir))
        .remove(&id)
        .map_err(|error| error.to_string())
}

/// Downloads with the Mac's own curl, https only (redirects too). The hearing and speaking crates check every
/// file against its checksum before the model counts as installed.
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

impl speech_cpp::Fetch for Curl {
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
        let view = settings_view(&dir, &HashMap::new(), "ja");
        assert_eq!(view.model, default_model("ja"));
        assert_eq!(view.engine, DEFAULT_ENGINE);
        assert_eq!(view.voice, None);
        // A model built into macOS counts as installed wherever the system can run it.
        assert!(
            view.models
                .iter()
                .filter(|m| !m.system)
                .all(|m| !m.installed)
        );

        let choices = Choices {
            model: None,
            engine: Some("irodori-tts".into()),
            voice: Some("3".into()),
        };
        write_choices(&dir, &choices).unwrap();
        assert_eq!(read_choices(&dir), choices);
        let view = settings_view(&dir, &HashMap::new(), "ja");
        assert_eq!(view.engine, "irodori-tts");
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
        assert!(
            check_choices(&pick(
                Some(default_model("ja")),
                Some("say"),
                Some("Samantha")
            ))
            .is_ok()
        );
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
            default_model("ja").to_string(),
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
        let view = settings_view(&dir, &downloads, "ja");
        assert_eq!(view.models[0].downloaded, Some(42));
        assert_eq!(view.models[1].downloaded, None);
        assert_eq!(view.models[1].error.as_deref(), Some("download failed"));
    }

    #[test]
    fn shows_why_speech_analyzer_cannot_run_here() {
        let dir = temp_dir("system");
        let view = settings_view(&dir, &HashMap::new(), "ja");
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
    fn the_default_and_a_choice_that_does_not_fit_follow_the_language() {
        let dir = temp_dir("language");
        assert_eq!(chosen_model(&dir, "ja"), "haas-ja-v1.0");
        assert_eq!(chosen_model(&dir, "en"), "parakeet-tdt-0.6b-v3");
        for (model, ja, en) in [
            (
                "haas-ja-v1.0-dialogue",
                "haas-ja-v1.0-dialogue",
                "parakeet-tdt-0.6b-v3",
            ),
            // A model taken off the menu (Whisper's, picked before) gives way too.
            (
                "whisper-large-v3-turbo",
                "haas-ja-v1.0",
                "parakeet-tdt-0.6b-v3",
            ),
        ] {
            write_choices(
                &dir,
                &Choices {
                    model: Some(model.into()),
                    ..Choices::default()
                },
            )
            .unwrap();
            assert_eq!(chosen_model(&dir, "ja"), ja);
            assert_eq!(chosen_model(&dir, "en"), en);
        }
        let _ = fs::remove_dir_all(&dir);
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
        let expected = if usable { id } else { default_model("ja") };
        assert_eq!(chosen_model(&dir, "ja"), expected);
    }

    #[test]
    fn speech_cpp_engines_show_their_model() {
        let dir = temp_dir("speech-cpp");
        let mut downloads = HashMap::new();
        downloads.insert(
            "qwen3-tts-0.6b".to_string(),
            Download {
                bytes: 7,
                running: true,
                ..Default::default()
            },
        );
        let view = settings_view(&dir, &downloads, "ja");
        let engine = |id: &str| view.engines.iter().find(|e| e.id == id).unwrap();
        assert!(engine("say").model.is_none());
        let qwen = engine("qwen3-tts").model.as_ref().unwrap();
        assert!(!qwen.installed);
        assert_eq!(qwen.downloaded, Some(7));
        let irodori = engine("irodori-tts").model.as_ref().unwrap();
        assert_eq!(irodori.id, "irodori-tts-mf");
        assert_eq!(irodori.downloaded, None);
        assert!(
            view.models
                .iter()
                .filter(|m| m.engine == "speech-cpp")
                .count()
                >= 3
        );
        assert!(speech_model("irodori-tts-mf").is_some());
        assert!(speech_model("irodori-tts").is_none());
    }

    #[test]
    fn the_two_copies_of_the_speech_worker_are_the_same() {
        assert_eq!(
            include_str!("../../hearing/src/speech_worker.rs"),
            include_str!("../../speaking/src/speech_worker.rs"),
            "hearing/src/speech_worker.rs and speaking/src/speech_worker.rs are kept the same"
        );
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
