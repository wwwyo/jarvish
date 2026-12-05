// The panel's ears: the microphone's audio, sent by the panel at 16 kHz, goes through the hearing crate's listener
// (Silero VAD, Smart Turn v3.2 and the barge-in words of the owner's language) and the transcription model the owner
// chose in the settings window, and what it heard goes back to the panel: when the owner starts and stops talking,
// when they cut Jarvis off, the words heard so far while they talk, and the words of each finished turn. An engine
// may transcribe each pause of 0.2 s at once, as Pipecat's segmented speech-to-text does, and a turn's words are then
// its phrases'. Every engine on the menu (speech.cpp's models, SpeechAnalyzer) instead shows its own words while
// the owner talks and transcribes the whole turn once when it ends, never the pieces: cut at each pause it heard
// only parts of what was said. The panel sends those words to Jarvis and reads the
// answer aloud (speak.rs). Only the panel calls these commands. What the listener decided about each pause (Smart
// Turn's probability, the silence, whether the turn ended) goes to voice.log (line_log.rs), for debug_logs.
// While debug mode's transcription test asks for it (eval.rs), the next turn is kept as a recording instead of
// going to the panel's conversation.
//
// Before the first listen the voice needs its kit (voice_kit.rs) and the chosen model on disk; voice_prepare starts
// whatever is missing and says how far it has come.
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

/// The most audio one call may carry: two seconds of 16 kHz samples, as 32-bit floats.
const CHUNK_MAX: usize = 2 * hearing::SAMPLE_RATE * 4;
/// The longest vocabulary kept: lines of `word=reading,reading`, as Haas's keywords (speech.cpp sends at most this much).
const HINT_MAX: usize = 1_000;

/// What the panel hears from the listener.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Heard {
    /// The models are loaded: audio sent from now on is heard.
    Ready,
    /// The owner started talking.
    Started,
    /// The owner stopped talking; the turn may go on.
    Stopped,
    /// The words of the turn under way so far, phrase by phrase, while the owner talks; from an engine that hears
    /// as they talk (SpeechAnalyzer), as it hears them. Empty: the turn ended with no words, so stop showing them.
    Words { text: String },
    /// The owner is cutting Jarvis off: stop its voice now.
    Interrupt,
    /// The owner talked over Jarvis only to show they are listening: keep reading.
    Backchannel,
    /// The words of a finished turn. `complete`: Smart Turn was sure the owner had finished; false when silence
    /// alone ended it (the owner may only have been pausing, so the panel may join what they say next to it).
    Turn { text: String, complete: bool },
    /// One turn could not be transcribed; the listener goes on.
    Missed { message: String },
    /// The listener stopped and must be started again.
    Failed { message: String },
}

/// What the panel tells the listener.
enum Message {
    Audio(Vec<f32>),
    Speaking(bool),
    Language(String),
    Vocabulary(String),
}

/// The listener running now, if any. Replacing or dropping its line ends it.
#[derive(Default)]
pub struct Ear(Arc<Mutex<Line>>);

#[derive(Default)]
struct Line {
    /// Counts the listeners started, so one started earlier can tell it was replaced.
    session: u64,
    to: Option<Sender<Message>>,
    /// Pieces of audio sent and not yet heard.
    queued: Arc<AtomicUsize>,
    /// Where the owner's next turn is kept instead of going to Jarvis (debug mode's transcription test, eval.rs).
    recording: Arc<Mutex<Option<Recording>>>,
}

/// The owner's next turn, to keep as a recording: its audio is written to `path` and `done` is told how that went.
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
    /// Keeps the owner's next turn as `recording` rather than sending it to Jarvis; None sends turns again.
    pub fn record(&self, recording: Option<Recording>) {
        if let Ok(line) = self.0.lock() {
            if let Ok(mut slot) = line.recording.lock() {
                *slot = recording;
            }
        }
    }

    /// A listener is running.
    pub fn listening(&self) -> bool {
        self.0.lock().is_ok_and(|line| line.to.is_some())
    }
}

/// Pieces of audio (100 ms each) that may wait for the listener; past this a listener that fell behind loses audio
/// rather than piling it up.
const QUEUED_MAX: usize = 30;

/// The kit's download, run once at a time.
#[derive(Default)]
pub struct KitDownload(Arc<Mutex<KitState>>);

#[derive(Debug, Default)]
struct KitState {
    running: bool,
    bytes: u64,
    error: Option<String>,
}

/// One thing the voice needs, for the panel.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Part {
    ready: bool,
    /// While it downloads: the bytes so far.
    downloaded: Option<u64>,
    download_mb: u32,
    /// Why the last download failed.
    error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Readiness {
    /// False where the voice cannot listen at all (no ONNX Runtime is pinned for this machine).
    supported: bool,
    kit: Part,
    model: Part,
    /// The chosen transcription model's name.
    model_name: String,
}

fn from_panel(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == PANEL {
        Ok(())
    } else {
        Err("only the panel listens".into())
    }
}

/// Says how far the kit and the chosen model have come, and starts downloading what is missing. A download that
/// failed starts again only when `retry` is true, so the panel can wait before asking again.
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
        // Built into macOS: nothing to download (`chosen_model` has made sure it runs here).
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

/// Starts listening in `language` (a code such as `en` or `ja`), with `vocabulary` as the words the model should
/// hear right. A listener already running is stopped. What it hears goes to `on_heard`, starting with `ready` once
/// the models are loaded, or `failed`. Returns the listener's session, for `voice_unlisten`.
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
        // Replaced while the models loaded: the newer listener answers instead, and this one ends.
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

/// Microphone audio: 16 kHz mono 32-bit floats, little-endian, as the call's raw body.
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
    // Counted and sent under one lock, so the count is always that of the listener that gets the piece.
    if line.queued.load(Ordering::Relaxed) >= QUEUED_MAX {
        return Ok(());
    }
    let Some(to) = line.to.as_ref() else {
        return Err("not listening".into());
    };
    // Counted before it is sent, so the listener never takes it off first.
    line.queued.fetch_add(1, Ordering::Relaxed);
    if to.send(Message::Audio(samples)).is_err() {
        line.queued.fetch_sub(1, Ordering::Relaxed);
        line.to = None;
        return Err("not listening".into());
    }
    Ok(())
}

/// Whether Jarvis's voice is playing now, so talking over it is judged as a barge-in.
#[tauri::command]
pub fn voice_speaking(
    window: WebviewWindow,
    ear: State<'_, Ear>,
    speaking: bool,
) -> Result<(), String> {
    from_panel(&window)?;
    tell(&ear, Message::Speaking(speaking))
}

/// The owner picked another language.
#[tauri::command]
pub fn voice_language(
    window: WebviewWindow,
    ear: State<'_, Ear>,
    language: String,
) -> Result<(), String> {
    from_panel(&window)?;
    tell(&ear, Message::Language(language))
}

/// The words the model should hear right changed.
#[tauri::command]
pub fn voice_vocabulary(
    window: WebviewWindow,
    ear: State<'_, Ear>,
    vocabulary: String,
) -> Result<(), String> {
    from_panel(&window)?;
    tell(&ear, Message::Vocabulary(hint(&vocabulary)))
}

/// Stops the listener of `session`; a newer one goes on.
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
        // The listener ended (it failed, or was never started).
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

/// ONNX Runtime is loaded once per process and a second load is refused, so the first load's result is kept. The
/// lock is held while it loads, so two listeners starting together load it once.
static RUNTIME: Mutex<Option<Result<(), String>>> = Mutex::new(None);

fn open(
    kit: &Kit,
    store: &ModelStore,
    model: &str,
    language: &str,
) -> Result<(Listener, Box<dyn Transcribe>), String> {
    let listener = open_listener(kit, language)?;
    let options = hearing::models::OpenOptions {
        // speech.cpp's models run in its own program, built into the app.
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

/// When the owner's turn is over: hearing's defaults, which wait for 0.8 s of silence before Smart Turn is asked and
/// end the turn only above 0.7 (hearing/src/turn.rs says why).
fn turn_params() -> hearing::TurnParams {
    hearing::TurnParams::default()
}

/// Talking over Jarvis is judged by its words: only backchannel words of the owner's language keep it reading.
fn judge(language: &str) -> Box<dyn BargeIn> {
    Box::new(ByWords::for_language(language))
}

/// How much audio from before the owner started talking goes into an engine that hears while they talk, so the
/// first word is not cut (the listener hears speech a little after it starts).
const LEAD_IN: usize = hearing::SAMPLE_RATE / 2;

/// One listener at work, kept apart from the models' loading so it can be tested with stand-ins.
struct Session {
    listener: Listener,
    transcriber: Box<dyn Transcribe>,
    vocabulary: String,
    /// The words of the turn under way, a phrase each.
    phrases: Vec<String>,
    /// A phrase of the turn under way could not be transcribed, so its words are had from the whole turn.
    missed: bool,
    /// The words last had to judge talk over Jarvis, with their audio, so the same talk is not transcribed twice
    /// when it turns out to be a phrase (which starts with that audio).
    judged: Option<(Vec<f32>, String)>,
    /// The turn being spoken, for an engine that hears while the owner talks.
    live: LiveTurn,
    /// Where what was decided about each pause is noted (voice.log).
    log: LineLog,
    /// Where the next turn is kept instead, when one is asked for.
    recording: Arc<Mutex<Option<Recording>>>,
}

#[derive(Default)]
struct LiveTurn {
    /// Between the owner starting to talk and the end of their turn.
    on: bool,
    /// The engine stopped hearing this turn; its words show again from the next.
    broken: bool,
    /// The last words shown.
    shown: String,
    /// Set while answering when the turn ended or was dropped.
    over: bool,
    /// The latest audio while no turn goes on, to lead the next one in.
    before: VecDeque<f32>,
    /// Jarvis is speaking (as the panel says).
    jarvis_speaking: bool,
    /// The turn started over Jarvis: its words wait until it cuts Jarvis off, so a backchannel never shows.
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

    /// Hears until the panel's line is dropped or a model fails.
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
                // An engine that hears as the owner talks shows its own words, not the phrases'.
                let live = self.transcriber.live().is_some() && !self.live.broken;
                self.live.over = false;
                let mut heard = self.answer(events);
                if live {
                    heard.retain(|h| !matches!(h, Heard::Words { .. }));
                }
                // The words so far go before the turn's final words.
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

    /// Feeds an engine that hears while the owner talks (SpeechAnalyzer, a streaming speech.cpp model) from the start of a turn to its end,
    /// and says the words so far when they changed. Other engines say nothing here.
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
                // No more words while this turn lasts; its final words still come from the whole turn.
                turn.broken = true;
                live.end();
                None
            }
        }
    }

    /// The turn ended (or was dropped as a backchannel): the engine starts afresh with the next, and words shown
    /// with no final words after them are taken down.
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

    /// Turns the listener's events into what the panel hears, transcribing where words are needed.
    fn answer(&mut self, events: Vec<Event>) -> Vec<Heard> {
        let mut queue = VecDeque::from(events);
        let mut heard = Vec::new();
        while let Some(event) = queue.pop_front() {
            self.note(&event);
            match event {
                Event::Started => heard.push(Heard::Started),
                Event::Stopped => heard.push(Heard::Stopped),
                Event::Unfinished { .. } => {}
                // An engine that has its words from the whole turn (SpeechAnalyzer) is not given the pieces: it
                // hears only parts of each, and the time spent on each holds up the audio behind it.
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
                    // Words that cannot be had count as no words: the judge then stops Jarvis.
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
                        // A recording for the transcription test: kept as heard, never sent to Jarvis.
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
                        // A phrase was lost: the whole turn at once, which also catches the words around it. When
                        // that hears nothing, the words already shown still go, so they never stay on the notch.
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

    /// Notes in voice.log what the listener decided: no audio, no words.
    fn note(&self, event: &Event) {
        let threshold = turn_params().threshold;
        let line = match event {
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

    /// The words of a whole turn, for an engine that has its words that way. When the whole turn hears nothing or
    /// fails, the words shown while the owner talked go instead, so what they saw is what Jarvis gets.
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

    /// Transcribes one phrase of the turn under way. True when it added words.
    fn phrase(&mut self, audio: &[f32]) -> bool {
        let known = self
            .judged
            .take()
            // The phrase may run on past the judged talk by the silence heard before the judge answered.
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

    /// The turn's words so far: its phrases, with a space between them in languages that write one.
    fn words_so_far(&self) -> String {
        let between = if unspaced(self.transcriber.language()) {
            ""
        } else {
            " "
        };
        self.phrases.join(between)
    }

    /// Drops what was heard of the turn under way.
    fn forget(&mut self) {
        self.phrases.clear();
        self.missed = false;
        self.judged = None;
    }
}

/// Languages written without spaces between words, whose phrases join as they are.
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

    /// Speech when a window's first sample is positive.
    struct Sign;
    impl SpeechModel for Sign {
        fn probability(&mut self, window: &[f32]) -> Result<f32, hearing::Error> {
            Ok(if window[0] > 0.0 { 0.95 } else { 0.02 })
        }
        fn reset(&mut self) {}
    }

    /// Finished once the turn is longer than 2 s.
    struct LongEnough;
    impl TurnModel for LongEnough {
        fn probability(&mut self, audio: &[f32]) -> Result<f32, hearing::Error> {
            Ok(if audio.len() > 32_000 { 0.9 } else { 0.1 })
        }
    }

    /// Answers every transcription with the same words.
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

    /// Hears while the owner talks: says how many samples it has heard in this turn, as words.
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
        // Warm the volume meter with loud non-speech.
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
        // Transcribed once, as its phrase: the turn's words were ready when it ended.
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
        // The next turn goes to Jarvis again.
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
        // Loud non-speech before the turn (warming the volume meter): kept only as its lead-in, and nothing is
        // shown.
        let mut warm = speech(30);
        for s in warm.iter_mut().step_by(WINDOW) {
            *s = -0.5;
        }
        assert!(session.take(audio(warm)).unwrap().is_empty());
        let heard = session.take(audio(speech(20))).unwrap();
        assert_eq!(heard.first(), Some(&Heard::Started));
        // The lead-in and the first piece of the turn.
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
        // Quiet after the turn shows nothing.
        assert!(session.take(audio(silence(20))).unwrap().is_empty());
    }

    /// Hears while the owner talks, as `Hears`, takes its words from whole turns, and answers a transcription with
    /// `whole` (failing on `None`),
    /// keeping the length of each audio it was asked to transcribe.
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

    /// Says a turn with a pause in the middle to an engine that takes whole turns; returns what was heard after the pause and at the
    /// end, and the lengths of the audio it was asked to transcribe.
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
        // The pause is not transcribed on its own: the words shown are the engine's.
        assert!(paused.contains(&Heard::Stopped), "{paused:?}");
        assert!(!paused.iter().any(|h| matches!(h, Heard::Turn { .. })));
        // One transcription, of the whole turn (both pieces and the pause between them).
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
        // Silence alone ended it, too short for Smart Turn to be sure: the panel may join what follows to it.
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

    /// Answers each transcription with the next words, or fails where the words are `None`.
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
        // Only decisions: no words.
        assert!(!log.contains("予定"));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn words_show_phrase_by_phrase_and_the_turn_is_all_of_them() {
        let (mut session, calls) =
            session_saying(&[Some("今日の予定は"), Some("何がある？")], "ja");
        // A pause too short to end the turn: its words show at once.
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
        // One transcription a phrase, none more when the turn ends.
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
        // The words judged as a barge-in are the phrase's words.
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

    /// Downloads the real kit (about 40 MB) and runs Silero VAD and Smart Turn on ONNX Runtime:
    /// `cargo test -- --ignored the_real_kit`.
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
