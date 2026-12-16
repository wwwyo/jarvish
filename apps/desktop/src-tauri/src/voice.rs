use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;

use hearing::models::{Engine, Languages, ModelInfo, OpenOptions};
use hearing::{CATALOG, Fetch, ModelStore, default_model};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State, WebviewWindow};

use crate::{PANEL, SETTINGS, data_dir};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Choices {
    pub model: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelView {
    id: &'static str,
    name: &'static str,
    engine: &'static str,
    languages: Option<&'static [&'static str]>,
    accuracy: u8,
    speed: u8,
    disk_mb: u32,
    download_mb: u32,
    license: &'static str,
    system: bool,
    unavailable: Option<&'static str>,
    installed: bool,
    downloaded: Option<u64>,
    error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceSettings {
    models: Vec<ModelView>,
    model: String,
}

#[derive(Debug, Default)]
pub(crate) struct Download {
    pub(crate) bytes: u64,
    pub(crate) running: bool,
    cancel: Arc<AtomicBool>,
    pub(crate) error: Option<String>,
}

#[derive(Default)]
pub struct Downloads(pub(crate) Arc<Mutex<HashMap<String, Download>>>);

fn voice_file(dir: &Path) -> PathBuf {
    dir.join("voice.json")
}

pub(crate) fn models_dir(dir: &Path) -> PathBuf {
    dir.join("models")
}

pub(crate) fn open_options() -> OpenOptions {
    OpenOptions {
        speech_program: sidecar("speech", "JARVIS_SPEECH"),
        fluid_program: sidecar("fluid", "JARVIS_FLUID"),
    }
}

fn sidecar(name: &str, variable: &str) -> Option<PathBuf> {
    if let Some(program) = std::env::var_os(variable) {
        return Some(program.into());
    }
    let beside = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join(name)));
    let beside = beside.filter(|p| p.is_file());
    if beside.is_some() || !cfg!(debug_assertions) {
        return beside;
    }
    std::env::split_paths(&std::env::var_os("PATH")?)
        .map(|dir| dir.join(name))
        .find(|p| p.is_file())
}

pub(crate) fn chosen_model(dir: &Path, language: &str) -> String {
    read_choices(dir)
        .model
        .filter(|model| {
            ModelInfo::get(model).is_some_and(|info| {
                info.unavailable().is_none() && info.languages.supports(language)
            })
        })
        .unwrap_or_else(|| default_model(language).into())
}

pub(crate) fn read_choices(dir: &Path) -> Choices {
    fs::read(voice_file(dir))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn write_choices(dir: &Path, choices: &Choices) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|error| error.to_string())?;
    let json = serde_json::to_vec_pretty(choices).map_err(|error| error.to_string())?;
    let partial = dir.join(".voice.json.partial");
    fs::write(&partial, json).map_err(|error| error.to_string())?;
    fs::rename(&partial, voice_file(dir)).map_err(|error| error.to_string())
}

fn check_choices(choices: &Choices) -> Result<(), String> {
    if let Some(model) = &choices.model
        && !CATALOG.iter().any(|m| m.id == model)
    {
        return Err(format!("no model {model:?}"));
    }
    Ok(())
}

fn languages(languages: Languages) -> Option<&'static [&'static str]> {
    let Languages::Only(codes) = languages;
    Some(codes)
}

fn settings_view(
    dir: &Path,
    downloads: &HashMap<String, Download>,
    language: &str,
) -> VoiceSettings {
    let store = ModelStore::new(models_dir(dir));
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
                    Engine::FluidAudio => "fluid-audio",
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
    VoiceSettings {
        models,
        model: chosen_model(dir, language),
    }
}

fn from_picker(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == SETTINGS || window.label() == PANEL {
        Ok(())
    } else {
        Err("only the settings window and the first-run steps pick the voice".into())
    }
}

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
    if window.label() != crate::eval::EVAL {
        from_picker(&window)?;
    }
    let downloads = downloads.0.lock().map_err(|error| error.to_string())?;
    Ok(settings_view(&data_dir(), &downloads, &language))
}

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
    let _ = app.emit_to(PANEL, VOICE_CHANGED, ());
    Ok(())
}

pub(crate) use crate::shared::VOICE_CHANGED;

#[tauri::command]
pub fn voice_download(
    window: WebviewWindow,
    downloads: State<'_, Downloads>,
    id: String,
) -> Result<(), String> {
    from_settings(&window)?;
    start_download(&downloads.0, &id)
}

pub(crate) fn start_download(
    downloads: &Arc<Mutex<HashMap<String, Download>>>,
    id: &str,
) -> Result<(), String> {
    let id = id.to_string();
    if !CATALOG.iter().any(|m| m.id == id) {
        return Err(format!("no model {id:?}"));
    }
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut all = downloads.lock().map_err(|error| error.to_string())?;
        if let Some(download) = all.get(&id).filter(|d| d.running) {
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
        let result = ModelStore::new(dir)
            .download(&id, &mut Curl, &mut |p: hearing::Progress| {
                progress(p.bytes)
            })
            .map_err(|error| error.to_string());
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

#[tauri::command]
pub fn voice_remove(
    window: WebviewWindow,
    downloads: State<'_, Downloads>,
    id: String,
    language: String,
) -> Result<(), String> {
    from_settings(&window)?;
    let dir = data_dir();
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
        assert!(
            view.models
                .iter()
                .filter(|m| !m.system)
                .all(|m| !m.installed)
        );

        let choices = Choices {
            model: Some("haas-ja-v1.0-dialogue".into()),
        };
        write_choices(&dir, &choices).unwrap();
        assert_eq!(read_choices(&dir), choices);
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
    fn keeps_only_known_models() {
        let pick = |model: Option<&str>| Choices {
            model: model.map(Into::into),
        };
        assert!(check_choices(&pick(Some(default_model("ja")))).is_ok());
        assert!(check_choices(&pick(None)).is_ok());
        assert!(check_choices(&pick(Some("nope"))).is_err());
    }

    #[test]
    fn a_file_with_the_old_voice_choices_keeps_the_model() {
        let dir = temp_dir("old");
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            voice_file(&dir),
            r#"{"model":"haas-ja-v1.0-dialogue","engine":"say","voice":"Kyoko"}"#,
        )
        .unwrap();
        assert_eq!(
            read_choices(&dir).model.as_deref(),
            Some("haas-ja-v1.0-dialogue")
        );
        let _ = fs::remove_dir_all(&dir);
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
            },
        )
        .unwrap();
        let usable = ModelInfo::get(id).unwrap().unavailable().is_none();
        let expected = if usable { id } else { default_model("ja") };
        assert_eq!(chosen_model(&dir, "ja"), expected);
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
