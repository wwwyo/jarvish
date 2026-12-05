// Debug mode's transcription test, on the app's side (the wrapper's transcription-eval.ts keeps the sets and scores
// the runs). The settings window shows the owner one sentence at a time; eval_record has the panel's listener keep
// the owner's next turn as that sentence's recording (eval/<set>/NNN.wav, 16 kHz mono) instead of sending it to
// Jarvis, and says when it is kept. eval_run then transcribes every recording with each model the owner ticked,
// without the vocabulary and with it, as the voice would (one whole turn at a time), and writes what each heard and
// how long it took to eval/<set>/runs/<run>.json. Nothing leaves the Mac. The test has a window of its own
// (app/eval.html), which the settings window's Debug section opens (open_eval): one at most, shown the moment it is
// asked for, its page drawing the wave until the wrapper answers, and gone when closed. Only that window calls the
// other commands here.
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Instant;

use hearing::{ModelInfo, ModelStore};
use serde::Serialize;
use serde_json::{Value, json};
use tauri::utils::config::WindowEffectsConfig;
use tauri::window::{Effect, EffectState};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::listen::{Ear, Recording};
use crate::voice::{models_dir, speech_program};
use crate::{SETTINGS, bring_forward, data_dir};

/// The transcription test's window (app/eval.html).
pub const EVAL: &str = "eval";
const EVAL_PAGE: &str = "eval.html";
/// The test's window's size when it opens, and the smallest it may be made, in points.
const EVAL_SIZE: (f64, f64) = (560.0, 640.0);
const EVAL_MIN: (f64, f64) = (420.0, 360.0);

/// Told to the test's window when a sentence's recording is kept (or could not be).
pub const EVAL_RECORDED: &str = "eval-recorded";
/// The longest vocabulary a run is given (as the listener's hint).
const HINT_MAX: usize = 1_000;
/// The most models one run takes.
const MODELS_MAX: usize = 10;

fn from_eval(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == EVAL {
        Ok(())
    } else {
        Err("only the transcription test's window runs the test".into())
    }
}

/// Opens the test's window, or brings it to the front when it is open. Shown at once, centred, on the same glass as
/// the settings window; its page fills it. Only the settings window opens it.
#[tauri::command]
pub async fn open_eval(app: AppHandle, window: WebviewWindow, title: String) -> Result<(), String> {
    if window.label() != SETTINGS {
        return Err("only the settings window opens the transcription test".into());
    }
    if app.get_webview_window(EVAL).is_some() {
        return bring_forward(&app, EVAL);
    }
    let builder = WebviewWindowBuilder::new(&app, EVAL, WebviewUrl::App(EVAL_PAGE.into()))
        .title(title)
        .inner_size(EVAL_SIZE.0, EVAL_SIZE.1)
        .min_inner_size(EVAL_MIN.0, EVAL_MIN.1)
        .center()
        .transparent(true)
        .theme(Some(tauri::Theme::Dark))
        .effects(WindowEffectsConfig {
            effects: vec![Effect::LiquidGlassRegular, Effect::HudWindow],
            state: Some(EffectState::Active),
            ..Default::default()
        });
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);
    builder.build().map_err(|error| error.to_string())?;
    Ok(())
}

/// A set's or a run's id, safe as a folder name (the wrapper makes them from the time).
pub fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

pub fn eval_dir(dir: &Path) -> PathBuf {
    dir.join("eval")
}

/// The recording of sentence `index` of a set.
pub fn wav_path(set_dir: &Path, index: usize) -> PathBuf {
    set_dir.join(format!("{index:03}.wav"))
}

/// What the app needs of set.json: the language and how many sentences.
#[derive(Debug, PartialEq)]
pub struct SetInfo {
    pub language: String,
    pub count: usize,
}

pub fn read_set(set_dir: &Path) -> Result<SetInfo, String> {
    let body =
        fs::read_to_string(set_dir.join("set.json")).map_err(|_| "no such set".to_string())?;
    let value: Value =
        serde_json::from_str(&body).map_err(|_| "the set cannot be read".to_string())?;
    let language = value
        .get("language")
        .and_then(Value::as_str)
        .ok_or("the set has no language")?
        .to_string();
    let count = value
        .get("sentences")
        .and_then(Value::as_array)
        .ok_or("the set has no sentences")?
        .len();
    Ok(SetInfo { language, count })
}

fn set_dir(set: &str) -> Result<PathBuf, String> {
    if !valid_id(set) {
        return Err("not a set".into());
    }
    Ok(eval_dir(&data_dir()).join(set))
}

/// 16 kHz mono audio as a 16-bit PCM WAV file, owner-only.
pub fn write_wav(path: &Path, samples: &[f32]) -> Result<(), String> {
    let data = (samples.len() * 2) as u32;
    let rate = hearing::SAMPLE_RATE as u32;
    let mut bytes = Vec::with_capacity(44 + data as usize);
    bytes.extend_from_slice(b"RIFF");
    bytes.extend_from_slice(&(36 + data).to_le_bytes());
    bytes.extend_from_slice(b"WAVEfmt ");
    bytes.extend_from_slice(&16u32.to_le_bytes());
    bytes.extend_from_slice(&1u16.to_le_bytes()); // PCM
    bytes.extend_from_slice(&1u16.to_le_bytes()); // mono
    bytes.extend_from_slice(&rate.to_le_bytes());
    bytes.extend_from_slice(&(rate * 2).to_le_bytes());
    bytes.extend_from_slice(&2u16.to_le_bytes());
    bytes.extend_from_slice(&16u16.to_le_bytes());
    bytes.extend_from_slice(b"data");
    bytes.extend_from_slice(&data.to_le_bytes());
    for sample in samples {
        let s = (sample.clamp(-1.0, 1.0) * i16::MAX as f32).round() as i16;
        bytes.extend_from_slice(&s.to_le_bytes());
    }
    write_owner_only(path, &bytes)
}

/// The samples of a WAV file written by `write_wav` (16-bit PCM, mono, 16 kHz); any other is refused.
pub fn read_wav(path: &Path) -> Result<Vec<f32>, String> {
    let bytes = fs::read(path).map_err(|error| error.to_string())?;
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err("not a WAV file".into());
    }
    let mut at = 12;
    let mut format_ok = false;
    while at + 8 <= bytes.len() {
        let id = &bytes[at..at + 4];
        let size = u32::from_le_bytes([bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]])
            as usize;
        let body = at + 8;
        let end = body
            .checked_add(size)
            .filter(|end| *end <= bytes.len())
            .ok_or("a WAV chunk runs past the end")?;
        if id == b"fmt " {
            let field = |i: usize| u16::from_le_bytes([bytes[body + i], bytes[body + i + 1]]);
            if size < 16 {
                return Err("a WAV format chunk too short".into());
            }
            let rate = u32::from_le_bytes([
                bytes[body + 4],
                bytes[body + 5],
                bytes[body + 6],
                bytes[body + 7],
            ]);
            format_ok = field(0) == 1
                && field(2) == 1
                && field(14) == 16
                && rate == hearing::SAMPLE_RATE as u32;
        } else if id == b"data" {
            if !format_ok {
                return Err("not 16 kHz mono 16-bit PCM".into());
            }
            return Ok(bytes[body..end]
                .chunks_exact(2)
                .map(|b| f32::from(i16::from_le_bytes([b[0], b[1]])) / i16::MAX as f32)
                .collect());
        }
        at = end + size % 2;
    }
    Err("a WAV file with no audio".into())
}

fn write_owner_only(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        let mut builder = fs::DirBuilder::new();
        builder.recursive(true);
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
        builder.create(parent).map_err(|error| error.to_string())?;
    }
    let mut options = OpenOptions::new();
    options.create(true).write(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    // Written beside the file and moved over it whole, so a failed write leaves no part-written file and keeps a
    // recording already there.
    let partial = path.with_extension("part");
    let written = options
        .open(&partial)
        .and_then(|mut file| file.write_all(bytes).and_then(|()| file.sync_all()))
        .and_then(|()| fs::rename(&partial, path));
    if let Err(error) = written {
        let _ = fs::remove_file(&partial);
        return Err(error.to_string());
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Recorded {
    set: String,
    index: usize,
    /// Why the recording was not kept.
    error: Option<String>,
}

/// Keeps the owner's next turn as sentence `index` of `set`, instead of sending it to Jarvis; with no index, stops
/// keeping turns. Refused while the panel is not listening (the voice is off or muted), as nothing would be heard.
#[tauri::command]
pub fn eval_record(
    app: AppHandle,
    window: WebviewWindow,
    ear: State<'_, Ear>,
    set: String,
    index: Option<usize>,
) -> Result<(), String> {
    from_eval(&window)?;
    let Some(index) = index else {
        ear.record(None);
        return Ok(());
    };
    let dir = set_dir(&set)?;
    let info = read_set(&dir)?;
    if index >= info.count {
        return Err("no such sentence".into());
    }
    if !ear.listening() {
        return Err("not listening".into());
    }
    let path = wav_path(&dir, index);
    ear.record(Some(Recording::new(path, move |result| {
        let _ = app.emit_to(
            EVAL,
            EVAL_RECORDED,
            Recorded {
                set,
                index,
                error: result.err(),
            },
        );
    })));
    Ok(())
}

/// How the run under way, or the last one, is going.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    running: bool,
    set: Option<String>,
    /// Transcriptions done and to do.
    done: usize,
    total: usize,
    /// The model being run.
    model: Option<String>,
    /// The run's id once it is written.
    run: Option<String>,
    error: Option<String>,
}

/// The run under way, one at a time.
#[derive(Default)]
pub struct EvalRuns(Arc<Mutex<Progress>>);

/// Transcribes the set's recordings with each of `models`, without `hint` and, when there is one, with it.
#[tauri::command]
pub fn eval_run(
    window: WebviewWindow,
    runs: State<'_, EvalRuns>,
    set: String,
    models: Vec<String>,
    hint: String,
) -> Result<(), String> {
    from_eval(&window)?;
    let dir = set_dir(&set)?;
    let info = read_set(&dir)?;
    if models.is_empty() || models.len() > MODELS_MAX {
        return Err("pick a model".into());
    }
    let store = ModelStore::new(models_dir(&data_dir()));
    for model in &models {
        let known = ModelInfo::get(model).ok_or_else(|| format!("no model {model:?}"))?;
        if !known.languages.supports(&info.language) {
            return Err(format!("{} does not know {}", known.name, info.language));
        }
        if !store.is_installed(model) {
            return Err(format!("{model} is not downloaded"));
        }
    }
    let recordings: Vec<usize> = (0..info.count)
        .filter(|index| wav_path(&dir, *index).is_file())
        .collect();
    if recordings.is_empty() {
        return Err("nothing is recorded yet".into());
    }
    let hint: String = hint
        .chars()
        .filter(|c| *c == '\n' || !c.is_control())
        .take(HINT_MAX)
        .collect();
    let passes = if hint.trim().is_empty() { 1 } else { 2 };
    {
        let mut progress = runs.0.lock().map_err(|error| error.to_string())?;
        if progress.running {
            return Err("a run is under way".into());
        }
        *progress = Progress {
            running: true,
            set: Some(set.clone()),
            total: models.len() * recordings.len() * passes,
            ..Progress::default()
        };
    }
    let shared = runs.0.clone();
    thread::spawn(move || {
        let job = Job {
            dir,
            language: info.language,
            recordings,
            hint,
        };
        let result = job.run(&store, &models, &shared);
        if let Ok(mut progress) = shared.lock() {
            progress.running = false;
            match result {
                Ok(run) => progress.run = Some(run),
                Err(error) => progress.error = Some(error),
            }
        }
    });
    Ok(())
}

#[tauri::command]
pub fn eval_progress(window: WebviewWindow, runs: State<'_, EvalRuns>) -> Result<Progress, String> {
    from_eval(&window)?;
    Ok(runs.0.lock().map_err(|error| error.to_string())?.clone())
}

struct Job {
    dir: PathBuf,
    language: String,
    recordings: Vec<usize>,
    hint: String,
}

impl Job {
    /// Runs every model and writes the run; answers its id.
    fn run(
        &self,
        store: &ModelStore,
        models: &[String],
        progress: &Mutex<Progress>,
    ) -> Result<String, String> {
        let audio: Vec<(usize, Result<Vec<f32>, String>)> = self
            .recordings
            .iter()
            .map(|index| (*index, read_wav(&wav_path(&self.dir, *index))))
            .collect();
        let options = hearing::models::OpenOptions {
            speech_program: speech_program(),
        };
        let mut results = Vec::new();
        for model in models {
            if let Ok(mut p) = progress.lock() {
                p.model = Some(model.clone());
            }
            let name = ModelInfo::get(model).map_or(model.as_str(), |info| info.name);
            let opened = store
                .open(model, &self.language, &options)
                .map_err(|error| error.to_string());
            let hints: &[&str] = if self.hint.trim().is_empty() {
                &[""]
            } else {
                &["", &self.hint]
            };
            let mut transcriber = opened;
            // The first transcription also loads what the engine loads lazily; it is not timed.
            if let (Ok(t), Some((_, Ok(first)))) = (transcriber.as_mut(), audio.first()) {
                let _ = t.transcribe(first, "");
            }
            for hint in hints {
                let mut items = Vec::new();
                for (index, samples) in &audio {
                    let item = match (&mut transcriber, samples) {
                        (Err(error), _) => json!({ "index": index, "error": error }),
                        (_, Err(error)) => json!({ "index": index, "error": error }),
                        (Ok(t), Ok(samples)) => {
                            let started = Instant::now();
                            match t.transcribe(samples, hint) {
                                Ok(text) => json!({
                                    "index": index,
                                    "text": text.trim(),
                                    "ms": started.elapsed().as_secs_f64() * 1_000.0,
                                }),
                                Err(error) => json!({ "index": index, "error": error.to_string() }),
                            }
                        }
                    };
                    items.push(item);
                    if let Ok(mut p) = progress.lock() {
                        p.done += 1;
                    }
                }
                results.push(json!({
                    "model": model,
                    "name": name,
                    "vocabulary": !hint.is_empty(),
                    "items": items,
                }));
            }
        }
        let at = crate::line_log::utc_now();
        let id = at.replace([':', '.'], "-");
        let run = json!({ "id": id, "at": at, "hint": self.hint, "results": results });
        let body = serde_json::to_vec_pretty(&run).map_err(|error| error.to_string())?;
        write_owner_only(&self.dir.join("runs").join(format!("{id}.json")), &body)?;
        Ok(id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("jarvis-eval-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn ids_are_safe_folder_names() {
        assert!(valid_id("2026-12-05T04-05-12-345Z"));
        assert!(!valid_id(""));
        assert!(!valid_id("../x"));
        assert!(!valid_id("a/b"));
        assert!(!valid_id(&"a".repeat(65)));
    }

    #[test]
    fn recordings_come_back_as_they_were_kept() {
        let dir = temp("wav");
        let samples: Vec<f32> = (0..1600)
            .map(|i| ((i as f32) / 100.0).sin() * 0.5)
            .collect();
        let path = wav_path(&dir.join("set"), 7);
        assert!(path.ends_with("set/007.wav"));
        write_wav(&path, &samples).unwrap();
        assert!(!path.with_extension("part").exists());
        let back = read_wav(&path).unwrap();
        assert_eq!(back.len(), samples.len());
        assert!(back.iter().zip(&samples).all(|(a, b)| (a - b).abs() < 1e-3));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
            assert_eq!(
                fs::metadata(path.parent().unwrap())
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o700
            );
        }
        fs::write(&path, b"RIFF\0\0\0\0WAVEdata").unwrap();
        assert!(read_wav(&path).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_failed_write_leaves_nothing_part_written() {
        let dir = temp("wav-failed");
        let path = wav_path(&dir, 0);
        // A folder where the file goes: the move over it fails.
        fs::create_dir_all(path.join("inside")).unwrap();
        assert!(write_wav(&path, &[0.1; 160]).is_err());
        assert!(path.join("inside").is_dir());
        assert!(!path.with_extension("part").exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn reads_what_it_needs_of_a_set() {
        let dir = temp("set");
        fs::write(
            dir.join("set.json"),
            r#"{"id":"s","language":"ja","source":"jarvis","createdAt":"x","sentences":["a","b","c"]}"#,
        )
        .unwrap();
        assert_eq!(
            read_set(&dir).unwrap(),
            SetInfo {
                language: "ja".into(),
                count: 3
            }
        );
        fs::write(dir.join("set.json"), "{}").unwrap();
        assert!(read_set(&dir).is_err());
        assert!(read_set(&dir.join("none")).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }
}
