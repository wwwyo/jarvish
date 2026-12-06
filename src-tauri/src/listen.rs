use std::collections::VecDeque;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::thread;

use hearing::{BargeIn, ByWords, Event, Listener, ModelInfo, ModelStore, Transcribe};
use serde::Serialize;
use tauri::ipc::{Channel, InvokeBody, Request};
use tauri::{State, WebviewWindow};

use crate::line_log::LineLog;
use crate::voice::{Downloads, chosen_model, models_dir, start_download};
use crate::voice_kit::{self, Kit, Unzip};
use crate::{PANEL, data_dir};

const CHUNK_MAX: usize = 2 * hearing::SAMPLE_RATE * 4;
const HINT_MAX: usize = 1_000;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Heard {
    Ready,
    Started,
    Stopped,
    Words { text: String },
    Interrupt,
    Backchannel,
    Turn { text: String, complete: bool },
    Missed { message: String },
    Failed { message: String },
}

enum Message {
    Audio(Vec<f32>),
    Speaking(bool),
    Language(String),
    Vocabulary(String),
}

#[derive(Default)]
pub struct Ear(Arc<Mutex<Line>>);

#[derive(Default)]
struct Line {
    session: u64,
    to: Option<Sender<Message>>,
    queued: Arc<AtomicUsize>,
    recording: Arc<Mutex<Option<Recording>>>,
}

pub struct Recording {
    path: std::path::PathBuf,
    done: Box<dyn FnOnce(Result<(), String>) + Send>,
}

impl Recording {
    pub fn new(
        path: std::path::PathBuf,
        done: impl FnOnce(Result<(), String>) + Send + 'static,
    ) -> Self {
        Self {
            path,
            done: Box::new(done),
        }
    }
}

impl Ear {
    pub fn record(&self, recording: Option<Recording>) {
        if let Ok(line) = self.0.lock() {
            if let Ok(mut slot) = line.recording.lock() {
                *slot = recording;
            }
        }
    }

    pub fn listening(&self) -> bool {
        self.0.lock().is_ok_and(|line| line.to.is_some())
    }
}

const QUEUED_MAX: usize = 30;

#[derive(Default)]
pub struct KitDownload(Arc<Mutex<KitState>>);

#[derive(Debug, Default)]
struct KitState {
    running: bool,
    bytes: u64,
    error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Part {
    ready: bool,
    downloaded: Option<u64>,
    download_mb: u32,
    error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Readiness {
    supported: bool,
    kit: Part,
    model: Part,
    model_name: String,
}

fn from_panel(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == PANEL {
        Ok(())
    } else {
        Err("only the panel listens".into())
    }
}

#[tauri::command]
pub fn voice_prepare(
    window: WebviewWindow,
    kit_download: State<'_, KitDownload>,
    downloads: State<'_, Downloads>,
    retry: bool,
    language: String,
) -> Result<Readiness, String> {
    from_panel(&window)?;
    let dir = data_dir();
    let Some(wheels) = voice_kit::wheels() else {
        return Ok(Readiness {
            supported: false,
            kit: Part {
                ready: false,
                downloaded: None,
                download_mb: 0,
                error: None,
            },
            model: Part {
                ready: false,
                downloaded: None,
                download_mb: 0,
                error: None,
            },
            model_name: String::new(),
        });
    };
    let kit = Kit::new(&dir);
    let kit_part = {
        let mut state = kit_download.0.lock().map_err(|error| error.to_string())?;
        if !kit.is_installed() && !state.running && (state.error.is_none() || retry) {
            *state = KitState {
                running: true,
                ..Default::default()
            };
            let shared = kit_download.0.clone();
            let kit = kit.clone();
            thread::spawn(move || {
                let progress_to = shared.clone();
                let result =
                    kit.install(&wheels, &mut crate::voice::Curl, &mut Unzip, &mut |bytes| {
                        if let Ok(mut state) = progress_to.lock() {
                            state.bytes = bytes;
                        }
                        true
                    });
                if let Ok(mut state) = shared.lock() {
                    state.running = false;
                    state.error = result.err();
                }
            });
        }
        Part {
            ready: kit.is_installed(),
            downloaded: state.running.then_some(state.bytes),
            download_mb: Kit::download_mb(&wheels),
            error: state.error.clone(),
        }
    };

    let model = chosen_model(&dir, &language);
    let info = ModelInfo::get(&model).ok_or_else(|| format!("no model {model:?}"))?;
    let installed = ModelStore::new(models_dir(&dir)).is_installed(&model);
    let model_part = if info.is_system() {
        Part {
            ready: installed,
            downloaded: None,
            download_mb: 0,
            error: info.unavailable().map(|why| why.code().to_string()),
        }
    } else {
        let failed = downloads
            .0
            .lock()
            .map_err(|error| error.to_string())?
            .get(&model)
            .is_some_and(|d| !d.running && d.error.is_some());
        if !installed && (!failed || retry) {
            start_download(&downloads.0, &model)?;
        }
        let all = downloads.0.lock().map_err(|error| error.to_string())?;
        let download = all.get(&model);
        Part {
            ready: installed,
            downloaded: download.filter(|d| d.running).map(|d| d.bytes),
            download_mb: info.download_mb,
            error: download.and_then(|d| d.error.clone()),
        }
    };
    Ok(Readiness {
        supported: true,
        kit: kit_part,
        model: model_part,
        model_name: info.name.into(),
    })
}

#[tauri::command]
pub fn voice_listen(
    window: WebviewWindow,
    ear: State<'_, Ear>,
    language: String,
    vocabulary: String,
    on_heard: Channel<Heard>,
) -> Result<u64, String> {
    from_panel(&window)?;
    let dir = data_dir();
    let kit = Kit::new(&dir);
    if !kit.is_installed() {
        return Err("the voice kit is not downloaded".into());
    }
    let model = chosen_model(&dir, &language);
    let store = ModelStore::new(models_dir(&dir));
    if !store.is_installed(&model) {
        return Err(format!("{model} is not downloaded"));
    }
    let (to, from) = mpsc::channel();
    let session = {
        let mut line = ear.0.lock().map_err(|error| error.to_string())?;
        line.session += 1;
        line.to = Some(to);
        line.queued = Arc::new(AtomicUsize::new(0));
        line.session
    };
    let (queued, recording) = {
        let line = ear.0.lock().map_err(|error| error.to_string())?;
        (line.queued.clone(), line.recording.clone())
    };
    let vocabulary = hint(&vocabulary);
    let line = ear.0.clone();
    let log = LineLog::at(&dir, "voice.log");
    thread::spawn(move || {
        let send = |heard: Heard| {
            let _ = on_heard.send(heard);
        };
        let opened = open(&kit, &store, &model, &language);
        if line.lock().map_or(true, |line| line.session != session) {
            send(Heard::Failed {
                message: "replaced by a newer listener".into(),
            });
            return;
        }
        match opened {
            Ok((listener, transcriber)) => {
                send(Heard::Ready);
                let mut hearing = Session::new(listener, transcriber, vocabulary);
                hearing.log = log;
                hearing.recording = recording;
                hearing.run(from, &queued, send);
            }
            Err(message) => send(Heard::Failed { message }),
        }
    });
    Ok(session)
}

#[tauri::command]
pub fn voice_hear(
    window: WebviewWindow,
    ear: State<'_, Ear>,
    request: Request<'_>,
) -> Result<(), String> {
    from_panel(&window)?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("send the audio as raw bytes".into());
    };
    let samples = samples(bytes)?;
    let mut line = ear.0.lock().map_err(|error| error.to_string())?;
    if line.queued.load(Ordering::Relaxed) >= QUEUED_MAX {
        return Ok(());
    }
    let Some(to) = line.to.as_ref() else {
        return Err("not listening".into());
    };
    line.queued.fetch_add(1, Ordering::Relaxed);
    if to.send(Message::Audio(samples)).is_err() {
        line.queued.fetch_sub(1, Ordering::Relaxed);
        line.to = None;
        return Err("not listening".into());
    }
    Ok(())
}

#[tauri::command]
pub fn voice_speaking(
    window: WebviewWindow,
    ear: State<'_, Ear>,
    speaking: bool,
) -> Result<(), String> {
    from_panel(&window)?;
    tell(&ear, Message::Speaking(speaking))
}

#[tauri::command]
pub fn voice_language(
    window: WebviewWindow,
    ear: State<'_, Ear>,
    language: String,
) -> Result<(), String> {
    from_panel(&window)?;
    tell(&ear, Message::Language(language))
}

#[tauri::command]
pub fn voice_vocabulary(
    window: WebviewWindow,
    ear: State<'_, Ear>,
    vocabulary: String,
) -> Result<(), String> {
    from_panel(&window)?;
    tell(&ear, Message::Vocabulary(hint(&vocabulary)))
}

#[tauri::command]
pub fn voice_unlisten(
    window: WebviewWindow,
    ear: State<'_, Ear>,
    session: u64,
) -> Result<(), String> {
    from_panel(&window)?;
    let mut line = ear.0.lock().map_err(|error| error.to_string())?;
    if line.session == session {
        line.to = None;
    }
    Ok(())
}

fn tell(ear: &Ear, message: Message) -> Result<(), String> {
    let mut line = ear.0.lock().map_err(|error| error.to_string())?;
    let sent = line.to.as_ref().is_some_and(|to| to.send(message).is_ok());
    if sent {
        Ok(())
    } else {
        line.to = None;
        Err("not listening".into())
    }
}

fn samples(bytes: &[u8]) -> Result<Vec<f32>, String> {
    if bytes.len() % 4 != 0 || bytes.len() > CHUNK_MAX {
        return Err("not a chunk of 32-bit samples".into());
    }
    Ok(bytes
        .chunks_exact(4)
        .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
        .map(|s| {
            if s.is_finite() {
                s.clamp(-1.0, 1.0)
            } else {
                0.0
            }
        })
        .collect())
}

fn hint(vocabulary: &str) -> String {
    vocabulary
        .chars()
        .filter(|c| *c == '\n' || !c.is_control())
        .take(HINT_MAX)
        .collect()
}

static RUNTIME: Mutex<Option<Result<(), String>>> = Mutex::new(None);

fn open(
    kit: &Kit,
    store: &ModelStore,
    model: &str,
    language: &str,
) -> Result<(Listener, Box<dyn Transcribe>), String> {
    let listener = open_listener(kit, language)?;
    let options = hearing::models::OpenOptions {
        speech_program: crate::voice::speech_program(),
    };
    let transcriber = store
        .open(model, language, &options)
        .map_err(|error| error.to_string())?;
    Ok((listener, transcriber))
}

fn open_listener(kit: &Kit, language: &str) -> Result<Listener, String> {
    use hearing::onnx::{Provider, SileroVad, SmartTurn, load_runtime};
    use hearing::{TurnDetector, Vad, VadParams};

    {
        let mut runtime = RUNTIME.lock().map_err(|error| error.to_string())?;
        runtime
            .get_or_insert_with(|| {
                load_runtime(kit.file(voice_kit::RUNTIME)).map_err(|error| error.to_string())
            })
            .clone()?;
    }
    let vad = SileroVad::new(kit.file(voice_kit::SILERO), Provider::Cpu)
        .map_err(|error| error.to_string())?;
    let turn = SmartTurn::new(kit.file(voice_kit::SMART_TURN), Provider::Cpu)
        .map_err(|error| error.to_string())?;
    Ok(Listener::new(
        Vad::new(Box::new(vad), VadParams::default()),
        TurnDetector::new(Box::new(turn), turn_params()),
        judge(language),
    ))
}

fn turn_params() -> hearing::TurnParams {
    hearing::TurnParams::default()
}

fn judge(language: &str) -> Box<dyn BargeIn> {
    Box::new(ByWords::for_language(language))
}

const LEAD_IN: usize = hearing::SAMPLE_RATE / 2;

struct Session {
    listener: Listener,
    transcriber: Box<dyn Transcribe>,
    vocabulary: String,
    phrases: Vec<String>,
    missed: bool,
    judged: Option<(Vec<f32>, String)>,
    live: LiveTurn,
    log: LineLog,
    recording: Arc<Mutex<Option<Recording>>>,
}

#[derive(Default)]
struct LiveTurn {
    on: bool,
    broken: bool,
    shown: String,
    over: bool,
    before: VecDeque<f32>,
    jarvis_speaking: bool,
    held: bool,
}

impl Session {
    fn new(listener: Listener, transcriber: Box<dyn Transcribe>, vocabulary: String) -> Self {
        Self {
            listener,
            transcriber,
            vocabulary,
            phrases: Vec::new(),
            missed: false,
            judged: None,
            live: LiveTurn::default(),
            log: LineLog::default(),
            recording: Arc::default(),
        }
    }

    fn run(mut self, from: Receiver<Message>, queued: &AtomicUsize, send: impl Fn(Heard)) {
        for message in from {
            if matches!(message, Message::Audio(_)) {
                queued.fetch_sub(1, Ordering::Relaxed);
            }
            match self.take(message) {
                Ok(heard) => heard.into_iter().for_each(&send),
                Err(message) => {
                    send(Heard::Failed { message });
                    return;
                }
            }
        }
    }

    fn take(&mut self, message: Message) -> Result<Vec<Heard>, String> {
        match message {
            Message::Audio(samples) => {
                let events = self
                    .listener
                    .push(&samples)
                    .map_err(|error| error.to_string())?;
                let partial = self.hear_live(&samples, &events);
                let live = self.transcriber.live().is_some() && !self.live.broken;
                self.live.over = false;
                let mut heard = self.answer(events);
                if live {
                    heard.retain(|h| !matches!(h, Heard::Words { .. }));
                }
                let at = heard
                    .iter()
                    .position(|h| matches!(h, Heard::Turn { .. } | Heard::Missed { .. }))
                    .unwrap_or(heard.len());
                if let Some(partial) = partial {
                    heard.insert(at, partial);
                }
                if self.live.over {
                    heard.extend(self.end_live(&heard));
                }
                Ok(heard)
            }
            Message::Speaking(speaking) => {
                if speaking && !self.live.jarvis_speaking && self.listener.talking() {
                    self.log.line(&format!(
                        "Jarvis has words while the owner talks ({:.1} s): it waits",
                        self.listener.talk_secs()
                    ));
                }
                self.listener.set_speaking(speaking);
                self.live.jarvis_speaking = speaking;
                Ok(Vec::new())
            }
            Message::Language(language) => {
                self.transcriber
                    .set_language(&language)
                    .map_err(|error| error.to_string())?;
                self.live = LiveTurn {
                    jarvis_speaking: self.live.jarvis_speaking,
                    ..LiveTurn::default()
                };
                self.listener.set_judge(judge(&language));
                Ok(Vec::new())
            }
            Message::Vocabulary(vocabulary) => {
                self.vocabulary = vocabulary;
                Ok(Vec::new())
            }
        }
    }

    fn hear_live(&mut self, samples: &[f32], events: &[Event]) -> Option<Heard> {
        let live = self.transcriber.live()?;
        let turn = &mut self.live;
        if !turn.on && !events.iter().any(|e| matches!(e, Event::Started)) {
            turn.before.extend(samples);
            let extra = turn.before.len().saturating_sub(LEAD_IN);
            turn.before.drain(..extra);
            return None;
        }
        if !turn.on {
            turn.on = true;
            turn.broken = false;
            turn.held = turn.jarvis_speaking;
            let before: Vec<f32> = turn.before.drain(..).collect();
            if live.hear(&before).is_err() {
                turn.broken = true;
            }
        }
        if events.iter().any(|e| matches!(e, Event::Interrupt)) {
            turn.held = false;
        }
        if turn.broken {
            return None;
        }
        match live.hear(samples) {
            Ok(text) if !turn.held && !text.is_empty() && text != turn.shown => {
                turn.shown.clone_from(&text);
                Some(Heard::Words { text })
            }
            Ok(_) => None,
            Err(_) => {
                turn.broken = true;
                live.end();
                None
            }
        }
    }

    fn end_live(&mut self, heard: &[Heard]) -> Option<Heard> {
        if !self.live.on {
            return None;
        }
        if let Some(live) = self.transcriber.live() {
            live.end();
        }
        self.live.on = false;
        let shown = std::mem::take(&mut self.live.shown);
        let answered = heard.iter().any(|h| matches!(h, Heard::Turn { .. }));
        (!shown.is_empty() && !answered).then(|| Heard::Words {
            text: String::new(),
        })
    }

    fn answer(&mut self, events: Vec<Event>) -> Vec<Heard> {
        let mut queue = VecDeque::from(events);
        let mut heard = Vec::new();
        while let Some(event) = queue.pop_front() {
            self.note(&event);
            match event {
                Event::Started => heard.push(Heard::Started),
                Event::Stopped => heard.push(Heard::Stopped),
                Event::Unfinished { .. } => {}
                Event::Phrase { .. } if self.transcriber.whole_turns() => {}
                Event::Phrase { audio } => {
                    if self.phrase(&audio) {
                        heard.push(Heard::Words {
                            text: self.words_so_far(),
                        });
                    }
                }
                Event::Interrupt => heard.push(Heard::Interrupt),
                Event::Backchannel => {
                    self.live.over = true;
                    self.forget();
                    heard.push(Heard::Backchannel);
                }
                Event::NeedWords { id, audio } => {
                    let text = self
                        .transcriber
                        .transcribe(&audio, &self.vocabulary)
                        .unwrap_or_default();
                    self.judged = Some((audio, text.clone()));
                    queue.extend(self.listener.words(id, &text));
                }
                Event::TurnEnded(end) => {
                    self.live.over = true;
                    let kept = self.recording.lock().ok().and_then(|mut slot| slot.take());
                    if let Some(recording) = kept {
                        self.forget();
                        let written = crate::eval::write_wav(&recording.path, &end.audio);
                        (recording.done)(written);
                        continue;
                    }
                    let complete = end.probability.is_some();
                    let whole = self.transcriber.whole_turns();
                    if !whole && !end.rest.is_empty() && self.phrase(&end.rest) {
                        heard.push(Heard::Words {
                            text: self.words_so_far(),
                        });
                    }
                    let words = if whole {
                        self.whole_turn(&end.audio)
                    } else if self.missed {
                        self.transcriber
                            .transcribe(&end.audio, &self.vocabulary)
                            .map(|text| {
                                if text.trim().is_empty() {
                                    self.words_so_far()
                                } else {
                                    text
                                }
                            })
                            .map_err(|error| error.to_string())
                    } else {
                        Ok(self.words_so_far())
                    };
                    self.forget();
                    match words {
                        Ok(text) if text.trim().is_empty() => {}
                        Ok(text) => heard.push(Heard::Turn { text, complete }),
                        Err(message) => heard.push(Heard::Missed { message }),
                    }
                }
            }
        }
        heard
    }

    fn note(&self, event: &Event) {
        let threshold = turn_params().threshold;
        let line = match event {
            Event::Started if self.live.jarvis_speaking => {
                "talk started over Jarvis: Jarvis pauses until the words are judged".to_string()
            }
            Event::Started => "talk started".to_string(),
            Event::Stopped => "talk stopped".to_string(),
            Event::Unfinished {
                probability,
                silence_secs,
            } => format!(
                "pause {silence_secs:.2} s: Smart Turn {probability:.2}, needs > {threshold:.2}: the turn goes on"
            ),
            Event::TurnEnded(end) => {
                let talk = end.audio.len() as f32 / hearing::SAMPLE_RATE as f32;
                match end.probability {
                    Some(probability) => format!(
                        "pause {:.2} s: Smart Turn {probability:.2} > {threshold:.2}: the turn ended ({talk:.1} s)",
                        end.silence_secs
                    ),
                    None => format!(
                        "silence {:.2} s ended the turn ({talk:.1} s)",
                        end.silence_secs
                    ),
                }
            }
            Event::Interrupt => "cut Jarvis off".to_string(),
            Event::Backchannel => "a backchannel: Jarvis goes on".to_string(),
            Event::Phrase { .. } | Event::NeedWords { .. } => return,
        };
        self.log.line(&line);
    }

    fn whole_turn(&mut self, audio: &[f32]) -> Result<String, String> {
        let shown = self.live.shown.clone();
        match self.transcriber.transcribe(audio, &self.vocabulary) {
            Ok(text) if text.trim().is_empty() => Ok(shown),
            Ok(text) => Ok(text),
            Err(error) if !shown.trim().is_empty() => {
                eprintln!(
                    "[jarvis] voice: the turn was not transcribed, sending the words shown: {error}"
                );
                Ok(shown)
            }
            Err(error) => Err(error.to_string()),
        }
    }

    fn phrase(&mut self, audio: &[f32]) -> bool {
        let known = self
            .judged
            .take()
            .and_then(|(judged, text)| audio.starts_with(&judged).then_some(text));
        let text = match known {
            Some(text) => text,
            None => match self.transcriber.transcribe(audio, &self.vocabulary) {
                Ok(text) => text,
                Err(error) => {
                    eprintln!("[jarvis] voice: a phrase was not transcribed: {error}");
                    self.missed = true;
                    return false;
                }
            },
        };
        let text = text.trim();
        if text.is_empty() {
            return false;
        }
        self.phrases.push(text.to_string());
        true
    }

    fn words_so_far(&self) -> String {
        let between = if unspaced(self.transcriber.language()) {
            ""
        } else {
            " "
        };
        self.phrases.join(between)
    }

    fn forget(&mut self) {
        self.phrases.clear();
        self.missed = false;
        self.judged = None;
    }
}

fn unspaced(language: &str) -> bool {
    matches!(
        language,
        "ja" | "zh" | "yue" | "th" | "lo" | "my" | "km" | "bo"
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use hearing::vad::WINDOW;
    use hearing::{SpeechModel, TurnDetector, TurnModel, TurnParams, Vad, VadParams};
    use std::fs;

    struct Sign;
    impl SpeechModel for Sign {
        fn probability(&mut self, window: &[f32]) -> Result<f32, hearing::Error> {
            Ok(if window[0] > 0.0 { 0.95 } else { 0.02 })
        }
        fn reset(&mut self) {}
    }

    struct LongEnough;
    impl TurnModel for LongEnough {
        fn probability(&mut self, audio: &[f32]) -> Result<f32, hearing::Error> {
            Ok(if audio.len() > 32_000 { 0.9 } else { 0.1 })
        }
    }

    struct Says(&'static str, Arc<Mutex<Vec<String>>>);
    impl Transcribe for Says {
        fn transcribe(
            &mut self,
            _audio: &[f32],
            vocabulary: &str,
        ) -> Result<String, hearing::Error> {
            self.1.lock().unwrap().push(vocabulary.to_string());
            Ok(self.0.into())
        }
        fn set_language(&mut self, language: &str) -> Result<(), hearing::Error> {
            if language == "xx" {
                Err(hearing::Error::new("no xx"))
            } else {
                Ok(())
            }
        }
        fn language(&self) -> &str {
            "ja"
        }
    }

    struct Hears {
        heard: usize,
        ends: Arc<Mutex<usize>>,
    }
    impl Transcribe for Hears {
        fn transcribe(&mut self, _audio: &[f32], _: &str) -> Result<String, hearing::Error> {
            Ok("final words".into())
        }
        fn set_language(&mut self, _: &str) -> Result<(), hearing::Error> {
            Ok(())
        }
        fn language(&self) -> &str {
            "ja"
        }
        fn live(&mut self) -> Option<&mut dyn hearing::Live> {
            Some(self)
        }
    }
    impl hearing::Live for Hears {
        fn hear(&mut self, audio: &[f32]) -> Result<String, hearing::Error> {
            self.heard += audio.len();
            Ok(format!("{}", self.heard))
        }
        fn end(&mut self) {
            self.heard = 0;
            *self.ends.lock().unwrap() += 1;
        }
    }

    fn speech(windows: usize) -> Vec<f32> {
        (0..windows * WINDOW)
            .map(|i| if i % 2 == 0 { 0.5 } else { -0.5 })
            .collect()
    }

    fn silence(windows: usize) -> Vec<f32> {
        vec![0.0; windows * WINDOW]
    }

    fn session(words: &'static str) -> (Session, Arc<Mutex<Vec<String>>>) {
        let hints = Arc::new(Mutex::new(Vec::new()));
        let listener = Listener::new(
            Vad::new(Box::new(Sign), VadParams::default()),
            TurnDetector::new(Box::new(LongEnough), TurnParams::default()),
            judge("ja"),
        );
        let mut session = Session::new(
            listener,
            Box::new(Says(words, hints.clone())),
            "風土記。".into(),
        );
        let mut warm = speech(30);
        for s in warm.iter_mut().step_by(WINDOW) {
            *s = -0.5;
        }
        assert!(session.take(Message::Audio(warm)).unwrap().is_empty());
        (session, hints)
    }

    fn audio(samples: Vec<f32>) -> Message {
        Message::Audio(samples)
    }

    #[test]
    fn hears_a_turn_with_the_vocabulary() {
        let (mut session, hints) = session("ふどきの予算");
        let heard = session
            .take(audio([speech(40), silence(26)].concat()))
            .unwrap();
        assert_eq!(
            heard,
            [
                Heard::Started,
                Heard::Stopped,
                Heard::Words {
                    text: "ふどきの予算".into()
                },
                Heard::Turn {
                    text: "ふどきの予算".into(),
                    complete: true,
                }
            ]
        );
        assert_eq!(*hints.lock().unwrap(), ["風土記。"]);
    }

    #[test]
    fn keeps_a_turn_asked_for_as_a_recording_instead_of_sending_it() {
        let (mut session, _) = session("ふどきの予算");
        let path = std::env::temp_dir()
            .join(format!("jarvis-listen-record-{}", std::process::id()))
            .join("000.wav");
        let told = Arc::new(Mutex::new(None));
        let to = told.clone();
        *session.recording.lock().unwrap() = Some(Recording::new(path.clone(), move |result| {
            *to.lock().unwrap() = Some(result);
        }));
        let heard = session
            .take(audio([speech(40), silence(26)].concat()))
            .unwrap();
        assert!(!heard.iter().any(|h| matches!(h, Heard::Turn { .. })));
        assert_eq!(*told.lock().unwrap(), Some(Ok(())));
        assert!(!crate::eval::read_wav(&path).unwrap().is_empty());
        assert!(session.recording.lock().unwrap().is_none());
        let heard = session
            .take(audio([speech(40), silence(26)].concat()))
            .unwrap();
        assert!(heard.iter().any(|h| matches!(h, Heard::Turn { .. })));
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn shows_the_words_while_the_owner_talks() {
        let ends = Arc::new(Mutex::new(0));
        let listener = Listener::new(
            Vad::new(Box::new(Sign), VadParams::default()),
            TurnDetector::new(Box::new(LongEnough), TurnParams::default()),
            judge("ja"),
        );
        let mut session = Session::new(
            listener,
            Box::new(Hears {
                heard: 0,
                ends: ends.clone(),
            }),
            String::new(),
        );
        let mut warm = speech(30);
        for s in warm.iter_mut().step_by(WINDOW) {
            *s = -0.5;
        }
        assert!(session.take(audio(warm)).unwrap().is_empty());
        let heard = session.take(audio(speech(20))).unwrap();
        assert_eq!(heard.first(), Some(&Heard::Started));
        assert_eq!(
            heard.last(),
            Some(&Heard::Words {
                text: (LEAD_IN + 20 * WINDOW).to_string()
            })
        );
        let heard = session.take(audio(speech(20))).unwrap();
        assert_eq!(
            heard,
            [Heard::Words {
                text: (LEAD_IN + 40 * WINDOW).to_string()
            }]
        );
        let heard = session.take(audio(silence(26))).unwrap();
        let at = |wanted: fn(&Heard) -> bool| heard.iter().position(wanted).unwrap();
        assert!(at(|h| matches!(h, Heard::Words { .. })) < at(|h| matches!(h, Heard::Turn { .. })));
        assert_eq!(
            heard.last(),
            Some(&Heard::Turn {
                text: "final words".into(),
                complete: true,
            })
        );
        assert_eq!(*ends.lock().unwrap(), 1);
        assert!(session.take(audio(silence(20))).unwrap().is_empty());
    }

    struct HearsWhole {
        heard: usize,
        whole: Option<&'static str>,
        asked: Arc<Mutex<Vec<usize>>>,
    }
    impl Transcribe for HearsWhole {
        fn transcribe(&mut self, audio: &[f32], _: &str) -> Result<String, hearing::Error> {
            self.asked.lock().unwrap().push(audio.len());
            self.whole
                .map(String::from)
                .ok_or_else(|| hearing::Error::new("lost"))
        }
        fn set_language(&mut self, _: &str) -> Result<(), hearing::Error> {
            Ok(())
        }
        fn language(&self) -> &str {
            "ja"
        }
        fn live(&mut self) -> Option<&mut dyn hearing::Live> {
            Some(self)
        }
        fn whole_turns(&self) -> bool {
            true
        }
    }
    impl hearing::Live for HearsWhole {
        fn hear(&mut self, audio: &[f32]) -> Result<String, hearing::Error> {
            self.heard += audio.len();
            Ok(format!("{}", self.heard))
        }
        fn end(&mut self) {
            self.heard = 0;
        }
    }

    fn turn_with_a_pause(whole: Option<&'static str>) -> (Vec<Heard>, Vec<Heard>, Vec<usize>) {
        let asked = Arc::new(Mutex::new(Vec::new()));
        let listener = Listener::new(
            Vad::new(Box::new(Sign), VadParams::default()),
            TurnDetector::new(Box::new(LongEnough), TurnParams::default()),
            judge("ja"),
        );
        let mut session = Session::new(
            listener,
            Box::new(HearsWhole {
                heard: 0,
                whole,
                asked: asked.clone(),
            }),
            String::new(),
        );
        let mut warm = speech(30);
        for s in warm.iter_mut().step_by(WINDOW) {
            *s = -0.5;
        }
        assert!(session.take(audio(warm)).unwrap().is_empty());
        let paused = session
            .take(audio([speech(20), silence(26)].concat()))
            .unwrap();
        let ended = session
            .take(audio([speech(30), silence(26)].concat()))
            .unwrap();
        let asked = asked.lock().unwrap().clone();
        (paused, ended, asked)
    }

    #[test]
    fn a_whole_turn_engine_transcribes_the_turn_once() {
        let (paused, ended, asked) = turn_with_a_pause(Some("全部の言葉"));
        assert!(paused.contains(&Heard::Stopped), "{paused:?}");
        assert!(!paused.iter().any(|h| matches!(h, Heard::Turn { .. })));
        assert_eq!(asked.len(), 1, "{asked:?}");
        assert!(asked[0] >= 50 * WINDOW, "{asked:?}");
        assert_eq!(
            ended.last(),
            Some(&Heard::Turn {
                text: "全部の言葉".into(),
                complete: true,
            })
        );
    }

    #[test]
    fn a_whole_turn_engine_sends_the_words_shown_when_the_turn_hears_nothing() {
        for whole in [Some("  "), None] {
            let (_, ended, _) = turn_with_a_pause(whole);
            let shown = ended
                .iter()
                .rev()
                .find_map(|h| match h {
                    Heard::Words { text } if !text.is_empty() => Some(text.clone()),
                    _ => None,
                })
                .expect("words shown");
            assert_eq!(
                ended.last(),
                Some(&Heard::Turn {
                    text: shown,
                    complete: true,
                }),
                "{whole:?}"
            );
        }
    }

    #[test]
    fn a_backchannel_keeps_jarvis_reading() {
        let (mut session, _) = session("うんうん");
        session.take(Message::Speaking(true)).unwrap();
        let heard = session
            .take(audio([speech(10), silence(26)].concat()))
            .unwrap();
        assert_eq!(heard, [Heard::Started, Heard::Stopped, Heard::Backchannel]);
    }

    #[test]
    fn stop_words_cut_jarvis_off() {
        let (mut session, _) = session("ちょっと待って");
        session.take(Message::Speaking(true)).unwrap();
        let heard = session
            .take(audio([speech(12), silence(26)].concat()))
            .unwrap();
        assert_eq!(
            heard,
            [
                Heard::Started,
                Heard::Stopped,
                Heard::Interrupt,
                Heard::Words {
                    text: "ちょっと待って".into()
                }
            ]
        );
        let heard = session.take(audio(silence(100))).unwrap();
        assert_eq!(
            heard,
            [Heard::Turn {
                text: "ちょっと待って".into(),
                complete: false,
            }]
        );
    }

    #[test]
    fn silence_alone_says_nothing_and_empty_words_are_dropped() {
        let (mut session, _) = session("  ");
        assert!(session.take(audio(silence(50))).unwrap().is_empty());
        let heard = session
            .take(audio([speech(40), silence(26)].concat()))
            .unwrap();
        assert_eq!(heard, [Heard::Started, Heard::Stopped]);
    }

    struct Next(
        VecDeque<Option<&'static str>>,
        &'static str,
        Arc<Mutex<usize>>,
    );
    impl Transcribe for Next {
        fn transcribe(&mut self, _audio: &[f32], _: &str) -> Result<String, hearing::Error> {
            *self.2.lock().unwrap() += 1;
            match self.0.pop_front().flatten() {
                Some(words) => Ok(words.into()),
                None => Err(hearing::Error::new("lost")),
            }
        }
        fn set_language(&mut self, _: &str) -> Result<(), hearing::Error> {
            Ok(())
        }
        fn language(&self) -> &str {
            self.1
        }
    }

    fn session_saying(
        words: &[Option<&'static str>],
        language: &'static str,
    ) -> (Session, Arc<Mutex<usize>>) {
        let calls = Arc::new(Mutex::new(0));
        let listener = Listener::new(
            Vad::new(Box::new(Sign), VadParams::default()),
            TurnDetector::new(Box::new(LongEnough), TurnParams::default()),
            judge(language),
        );
        let mut session = Session::new(
            listener,
            Box::new(Next(
                words.iter().copied().collect(),
                language,
                calls.clone(),
            )),
            String::new(),
        );
        let mut warm = speech(30);
        for s in warm.iter_mut().step_by(WINDOW) {
            *s = -0.5;
        }
        assert!(session.take(Message::Audio(warm)).unwrap().is_empty());
        (session, calls)
    }

    fn words(text: &str) -> Heard {
        Heard::Words { text: text.into() }
    }

    #[test]
    fn the_voice_log_tells_when_jarvis_waits_for_the_owner_and_pauses_for_them() {
        let dir = std::env::temp_dir().join(format!("jarvis-listen-wait-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let (mut session, _) = session_saying(&[Some("あと明日も")], "ja");
        session.log = LineLog::at(&dir, "voice.log");
        session.take(audio(speech(10))).unwrap();
        session.take(Message::Speaking(true)).unwrap();
        session.take(audio(silence(8))).unwrap();
        session.take(Message::Speaking(false)).unwrap();
        session.take(audio(silence(100))).unwrap();
        session.take(Message::Speaking(true)).unwrap();
        session.take(audio(speech(10))).unwrap();
        let log = fs::read_to_string(dir.join("voice.log")).unwrap();
        let lines: Vec<&str> = log
            .lines()
            .map(|line| line.split_once(' ').unwrap().1)
            .collect();
        assert_eq!(lines[0], "talk started", "{log}");
        assert!(
            lines[1].starts_with("Jarvis has words while the owner talks (")
                && lines[1].ends_with(" s): it waits"),
            "{log}"
        );
        assert!(lines.contains(&"cut Jarvis off"), "{log}");
        assert_eq!(
            lines.last(),
            Some(&"talk started over Jarvis: Jarvis pauses until the words are judged"),
            "{log}"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_voice_log_keeps_what_the_turn_model_said_about_each_pause() {
        let dir = std::env::temp_dir().join(format!("jarvis-listen-log-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let (mut session, _) = session_saying(&[Some("今日の予定は"), Some("何がある？")], "ja");
        session.log = LineLog::at(&dir, "voice.log");
        session
            .take(audio([speech(10), silence(26)].concat()))
            .unwrap();
        session
            .take(audio([speech(40), silence(26)].concat()))
            .unwrap();
        let log = fs::read_to_string(dir.join("voice.log")).unwrap();
        let lines: Vec<&str> = log
            .lines()
            .map(|line| line.split_once(' ').unwrap().1)
            .collect();
        assert_eq!(lines.len(), 6, "{log}");
        assert_eq!(lines[0], "talk started");
        assert_eq!(lines[1], "talk stopped");
        assert!(
            lines[2].starts_with("pause 0.8")
                && lines[2].ends_with("Smart Turn 0.10, needs > 0.70: the turn goes on"),
            "{log}"
        );
        assert!(
            lines[5].contains("Smart Turn 0.90 > 0.70: the turn ended"),
            "{log}"
        );
        assert!(!log.contains("予定"));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn words_show_phrase_by_phrase_and_the_turn_is_all_of_them() {
        let (mut session, calls) =
            session_saying(&[Some("今日の予定は"), Some("何がある？")], "ja");
        let heard = session
            .take(audio([speech(10), silence(26)].concat()))
            .unwrap();
        assert_eq!(
            heard,
            [Heard::Started, Heard::Stopped, words("今日の予定は")]
        );
        let heard = session
            .take(audio([speech(40), silence(26)].concat()))
            .unwrap();
        assert_eq!(
            heard,
            [
                Heard::Started,
                Heard::Stopped,
                words("今日の予定は何がある？"),
                Heard::Turn {
                    text: "今日の予定は何がある？".into(),
                    complete: true,
                }
            ]
        );
        assert_eq!(*calls.lock().unwrap(), 2);
    }

    #[test]
    fn english_phrases_join_with_a_space() {
        let (mut session, _) = session_saying(&[Some("What's on"), Some("today?")], "en");
        session
            .take(audio([speech(10), silence(26)].concat()))
            .unwrap();
        let heard = session
            .take(audio([speech(40), silence(26)].concat()))
            .unwrap();
        assert_eq!(
            heard.last(),
            Some(&Heard::Turn {
                text: "What's on today?".into(),
                complete: true,
            })
        );
    }

    #[test]
    fn a_lost_phrase_hears_the_whole_turn_again() {
        let (mut session, calls) =
            session_saying(&[None, Some("予定は"), Some("今日の予定は？")], "ja");
        let heard = session
            .take(audio([speech(10), silence(26)].concat()))
            .unwrap();
        assert_eq!(heard, [Heard::Started, Heard::Stopped]);
        let heard = session
            .take(audio([speech(40), silence(26)].concat()))
            .unwrap();
        assert_eq!(
            heard,
            [
                Heard::Started,
                Heard::Stopped,
                words("予定は"),
                Heard::Turn {
                    text: "今日の予定は？".into(),
                    complete: true,
                }
            ]
        );
        assert_eq!(*calls.lock().unwrap(), 3);
    }

    #[test]
    fn words_shown_go_even_when_the_whole_turn_hears_nothing() {
        let (mut session, _) = session_saying(&[None, Some("予定は"), Some("")], "ja");
        session
            .take(audio([speech(10), silence(26)].concat()))
            .unwrap();
        let heard = session
            .take(audio([speech(40), silence(26)].concat()))
            .unwrap();
        assert_eq!(
            heard.last(),
            Some(&Heard::Turn {
                text: "予定は".into(),
                complete: true,
            })
        );
    }

    #[test]
    fn talk_over_jarvis_is_transcribed_once() {
        let (mut session, calls) = session_saying(&[Some("ちょっと待って")], "ja");
        session.take(Message::Speaking(true)).unwrap();
        session
            .take(audio([speech(12), silence(26)].concat()))
            .unwrap();
        let heard = session.take(audio(silence(100))).unwrap();
        assert_eq!(
            heard,
            [Heard::Turn {
                text: "ちょっと待って".into(),
                complete: false,
            }]
        );
        assert_eq!(*calls.lock().unwrap(), 1);
    }

    #[test]
    fn a_backchannel_leaves_no_words_behind() {
        let (mut session, _) = session_saying(&[Some("うん"), Some("それで？")], "ja");
        session.take(Message::Speaking(true)).unwrap();
        let heard = session
            .take(audio([speech(10), silence(26)].concat()))
            .unwrap();
        assert_eq!(heard, [Heard::Started, Heard::Stopped, Heard::Backchannel]);
        session.take(Message::Speaking(false)).unwrap();
        let heard = session
            .take(audio([speech(50), silence(26)].concat()))
            .unwrap();
        assert_eq!(
            heard.last(),
            Some(&Heard::Turn {
                text: "それで？".into(),
                complete: true,
            })
        );
    }

    #[test]
    fn a_language_the_model_does_not_know_stops_the_listener() {
        let (mut session, _) = session("x");
        assert!(session.take(Message::Language("en".into())).is_ok());
        assert!(session.take(Message::Language("xx".into())).is_err());
    }

    #[test]
    fn takes_only_whole_bounded_samples() {
        let bytes: Vec<u8> = [0.5f32, -2.0, f32::NAN]
            .iter()
            .flat_map(|s| s.to_le_bytes())
            .collect();
        assert_eq!(samples(&bytes).unwrap(), [0.5, -1.0, 0.0]);
        assert!(samples(&bytes[..5]).is_err());
        assert!(samples(&vec![0; CHUNK_MAX + 4]).is_err());
        assert_eq!(hint("a=b\nc\td\r"), "a=b\ncd");
    }

    #[test]
    #[ignore = "downloads the voice kit"]
    fn the_real_kit_installs_and_listens() {
        let dir = std::env::temp_dir().join(format!("jarvis-real-kit-{}", std::process::id()));
        let kit = Kit::new(&dir);
        let wheels = voice_kit::wheels().expect("a kit for this machine");
        kit.install(&wheels, &mut crate::voice::Curl, &mut Unzip, &mut |_| true)
            .unwrap();
        let mut listener = open_listener(&kit, "ja").unwrap();
        assert!(listener.push(&silence(100)).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn heard_reads_as_the_panel_expects() {
        let json = |heard: Heard| serde_json::to_string(&heard).unwrap();
        assert_eq!(json(Heard::Ready), r#"{"type":"ready"}"#);
        assert_eq!(
            json(Heard::Turn {
                text: "hi".into(),
                complete: true,
            }),
            r#"{"type":"turn","text":"hi","complete":true}"#
        );
        assert_eq!(json(words("hi")), r#"{"type":"words","text":"hi"}"#);
        assert_eq!(
            json(Heard::Failed {
                message: "x".into()
            }),
            r#"{"type":"failed","message":"x"}"#
        );
    }
}
