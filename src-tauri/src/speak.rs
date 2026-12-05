// The panel's voice: Jarvis's words read aloud by the engine and voice the owner chose in the settings window
// (voice.rs keeps the choices), in the owner's language. Each call reads one sentence into a WAV file the panel
// plays, so the web view's echo cancelling knows what is playing and stopping Jarvis is stopping that playback.
// A speech.cpp engine whose model is not downloaded, or whose worker cannot start or has stopped, gives way to
// macOS's own voice for a while, so Jarvis is never silent. The panel reads with it; the settings window's samples
// go through the same engines (voice_sample), so a model is loaded once whoever asks first.
//
// Nothing but the reading itself stands between Jarvis's words and its voice: each engine is opened once and
// kept, its voices are listed again only when the chosen one is not among them, the voice is loaded ahead
// (voice_speak_ready, when the voice starts), and an engine that could not be opened is not tried again for a
// while, so each sentence does not wait on it. Only one speech.cpp engine is kept open: its worker holds a model
// of one or two GB, so opening another closes the one before. How long each engine took to load and to read, and
// why one failed, goes to speech.log (line_log.rs), which debug mode's debug_logs reads; no words go in it.
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use speaking::{DEFAULT_ENGINE, EngineInfo, Error, Speak, Voice, engine_for, voice_for};
use tauri::ipc::Response;
use tauri::{AppHandle, Manager, WebviewWindow};

use crate::line_log::LineLog;
use crate::voice::read_choices;
use crate::{PANEL, data_dir};

/// The longest text read in one call; the panel sends a sentence at a time.
const TEXT_MAX: usize = 2_000;
/// The least time between two listings of an engine's voices when the chosen one is missing (voices can be added
/// while the app runs).
const VOICES_FOR: Duration = Duration::from_secs(60);
/// How long an engine that could not be opened, or whose worker stopped, is left alone before it is tried again.
const DOWN_FOR: Duration = Duration::from_secs(20);
/// The longest error kept in speech.log.
const LOG_ERROR_MAX: usize = 400;

/// The engines opened so far, and the ones that could not be opened.
#[derive(Default)]
pub struct Mouth(Mutex<Engines>);

impl Mouth {
    /// The engines, also after a reading that panicked while it held them.
    fn engines(&self) -> MutexGuard<'_, Engines> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

#[derive(Default)]
struct Engines {
    open: HashMap<&'static str, Opened>,
    down: HashMap<&'static str, Instant>,
    log: LineLog,
}

struct Opened {
    speak: Box<dyn Speak>,
    voices: Vec<Voice>,
    read_at: Instant,
    /// The voice already loaded ahead.
    ready: Option<String>,
}

/// What is done with the voice once it is found: read a sentence, or only get ready.
type Act<'a, T> = &'a dyn Fn(&mut dyn Speak, &str) -> Result<T, Error>;
/// How an engine is opened (EngineInfo::open, or a fake in tests).
type Open<'a> = &'a dyn Fn(&'static EngineInfo) -> Result<Box<dyn Speak>, Error>;

/// `text` read aloud in `language`, as a WAV file.
#[tauri::command]
pub async fn voice_speak(
    window: WebviewWindow,
    text: String,
    language: String,
    speed: Option<f32>,
) -> Result<Response, String> {
    if window.label() != PANEL {
        return Err("only the panel speaks".into());
    }
    let text = clean(&text);
    if text.is_empty() {
        return Err("nothing to read".into());
    }
    // The pace the owner picked in the notch, for this sentence.
    let speed = speed.unwrap_or(1.0);
    let wav = with_mouth(window, language, Some("read"), move |speak, voice| {
        speak.set_speed(speed);
        speak.synthesize(&text, voice)
    })
    .await?;
    Ok(Response::new(wav))
}

/// Opens the engine and loads the voice for `language` now, so the first sentence does not wait on them.
#[tauri::command]
pub async fn voice_speak_ready(window: WebviewWindow, language: String) -> Result<(), String> {
    if window.label() != PANEL {
        return Err("only the panel speaks".into());
    }
    with_mouth(window, language, None, |_, _| Ok(())).await
}

/// The last sample asked for; one asked for before it is not read once its turn comes.
static SAMPLES: AtomicU64 = AtomicU64::new(0);

/// `text` read by `voice` of `engine` for the settings window, through the engines the panel reads with: a model
/// the panel has loaded is not loaded again, and one loaded here is the one the panel then reads with. Only the
/// newest sample is read; the ones asked for while an earlier one was being read are dropped.
pub async fn sample(
    app: AppHandle,
    engine: &'static EngineInfo,
    voice: String,
    text: String,
) -> Result<Vec<u8>, String> {
    let asked = SAMPLES.fetch_add(1, Ordering::SeqCst) + 1;
    with_engines(app, move |engines| {
        if SAMPLES.load(Ordering::SeqCst) != asked {
            return Err("a newer sample was asked for".into());
        }
        engines
            .sample(
                &|engine: &'static EngineInfo| engine.open(),
                engine,
                &voice,
                &|speak: &mut dyn Speak, voice: &str| {
                    speak.set_speed(1.0);
                    speak.synthesize(&text, voice)
                },
                Instant::now(),
            )
            .map_err(|failed| failed.error.to_string())
    })
    .await
}

async fn with_mouth<T: Send + 'static>(
    window: WebviewWindow,
    language: String,
    what: Option<&'static str>,
    act: impl Fn(&mut dyn Speak, &str) -> Result<T, Error> + Send + 'static,
) -> Result<T, String> {
    with_engines(window.app_handle().clone(), move |engines| {
        let choices = read_choices(&data_dir());
        let chosen = choices.engine.as_deref().unwrap_or(DEFAULT_ENGINE);
        let engine = engine_for(chosen, &language);
        engines.speak(
            &|engine: &'static EngineInfo| engine.open(),
            engine,
            choices.voice.as_deref(),
            &language,
            what,
            &act,
            Instant::now(),
        )
    })
    .await
}

/// Runs `run` with the engines, off the main thread, one caller at a time.
async fn with_engines<T: Send + 'static>(
    app: AppHandle,
    run: impl FnOnce(&mut Engines) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mouth = app.state::<Mouth>();
        let mut engines = mouth.engines();
        engines.log = LineLog::at(&data_dir(), "speech.log");
        run(&mut engines)
    })
    .await
    .map_err(|error| error.to_string())?
}

impl Engines {
    /// Does `act` with `engine`'s voice, or with macOS's when it cannot be opened or has stopped.
    #[allow(clippy::too_many_arguments)]
    fn speak<T>(
        &mut self,
        open: Open,
        engine: &'static EngineInfo,
        chosen_voice: Option<&str>,
        language: &str,
        what: Option<&str>,
        act: Act<T>,
        now: Instant,
    ) -> Result<T, String> {
        if engine.may_be_unready() {
            let down = self
                .down
                .get(engine.id)
                .is_some_and(|at| now.duration_since(*at) < DOWN_FOR);
            if !down {
                match self.with_voice(open, engine, chosen_voice, language, what, act, now) {
                    Ok(done) => {
                        self.down.remove(engine.id);
                        return Ok(done);
                    }
                    // A speech.cpp model not downloaded, or its worker not starting or stopped: macOS reads it
                    // instead, and the engine is left alone for a while. One sentence it could not read is read by
                    // macOS, and the next goes back to it.
                    Err(failed) => {
                        if failed.down {
                            self.down.insert(engine.id, now);
                            self.log.line(&format!(
                                "{} is left for {} s; say reads meanwhile",
                                engine.id,
                                DOWN_FOR.as_secs()
                            ));
                        }
                    }
                }
            }
            let say = EngineInfo::get(DEFAULT_ENGINE).expect("say is on the menu");
            return self
                .with_voice(open, say, None, language, what, act, now)
                .map_err(|failed| failed.error.to_string());
        }
        self.with_voice(open, engine, chosen_voice, language, what, act, now)
            .map_err(|failed| failed.error.to_string())
    }

    /// Does `act` with `voice` of `engine`, for a sample: that engine and voice, or an error (never macOS's
    /// voice in its place, which is not what the owner asked to hear).
    fn sample<T>(
        &mut self,
        open: Open,
        engine: &'static EngineInfo,
        voice: &str,
        act: Act<T>,
        now: Instant,
    ) -> Result<T, Failed> {
        let opened = opened(&mut self.open, &self.log, open, engine, now)?;
        let result = ready(opened, engine, voice, &self.log).and_then(|()| {
            timed(&self.log, engine, Some("sample"), || {
                act(opened.speak.as_mut(), voice)
            })
        });
        let result = self.after(engine, result);
        if let Err(failed) = &result
            && failed.down
        {
            self.down.insert(engine.id, now);
        }
        result
    }

    #[allow(clippy::too_many_arguments)]
    fn with_voice<T>(
        &mut self,
        open: Open,
        engine: &'static EngineInfo,
        chosen_voice: Option<&str>,
        language: &str,
        what: Option<&str>,
        act: Act<T>,
        now: Instant,
    ) -> Result<T, Failed> {
        let opened = opened(&mut self.open, &self.log, open, engine, now)?;
        let result = read_with(
            opened,
            engine,
            chosen_voice,
            language,
            &self.log,
            what,
            act,
            now,
        );
        self.after(engine, result)
    }

    /// After `engine` was asked to read: one that failed is opened again next time (it may have stopped or lost the
    /// voice), and is left alone for a while when its worker stopped.
    fn after<T>(
        &mut self,
        engine: &'static EngineInfo,
        result: Result<T, Error>,
    ) -> Result<T, Failed> {
        let error = match result {
            Ok(done) => return Ok(done),
            Err(error) => error,
        };
        // A speech.cpp worker that is still up keeps its model loaded (a wrong voice, say); anything else is opened
        // anew next time.
        let alive = self
            .open
            .get_mut(engine.id)
            .map(|opened| opened.speak.alive());
        let stopped = alive == Some(false);
        if !(alive == Some(true) && engine.may_be_unready()) {
            self.open.remove(engine.id);
        }
        self.log.line(&format!(
            "{} failed{}: {}",
            engine.id,
            if stopped { " and stopped" } else { "" },
            cut(&error.0)
        ));
        Err(Failed {
            down: stopped,
            error,
        })
    }
}

/// The opened `engine`, opened now when it is not yet. Opening a speech.cpp engine closes the other one, so only
/// one worker with its model is kept.
fn opened<'a>(
    open_engines: &'a mut HashMap<&'static str, Opened>,
    log: &LineLog,
    open: Open,
    engine: &'static EngineInfo,
    now: Instant,
) -> Result<&'a mut Opened, Failed> {
    if !open_engines.contains_key(engine.id) {
        if engine.may_be_unready() {
            let others: Vec<&'static str> = open_engines
                .keys()
                .copied()
                .filter(|id| {
                    *id != engine.id && EngineInfo::get(id).is_some_and(EngineInfo::may_be_unready)
                })
                .collect();
            for id in others {
                open_engines.remove(id);
                log.line(&format!("{id} closed for {}", engine.id));
            }
        }
        let reached = open(engine).and_then(|mut speak| Ok((speak.voices()?, speak)));
        let (voices, speak) = reached.map_err(|error| {
            log.line(&format!("{} cannot open: {}", engine.id, cut(&error.0)));
            Failed { down: true, error }
        })?;
        open_engines.insert(
            engine.id,
            Opened {
                speak,
                voices,
                read_at: now,
                ready: None,
            },
        );
    }
    Ok(open_engines.get_mut(engine.id).expect("opened above"))
}

/// Why an engine did not read: it could not be opened or its worker stopped (`down`: left alone for a while), or
/// it failed this once.
struct Failed {
    down: bool,
    error: Error,
}

/// Does `act` with the voice of an opened engine.
#[allow(clippy::too_many_arguments)]
fn read_with<T>(
    opened: &mut Opened,
    engine: &'static EngineInfo,
    chosen_voice: Option<&str>,
    language: &str,
    log: &LineLog,
    what: Option<&str>,
    act: Act<T>,
    now: Instant,
) -> Result<T, Error> {
    // A voice the owner just added, or none for this language yet: the engine is asked again, now and then.
    let missing = voice_for(&opened.voices, chosen_voice, language).is_none()
        || chosen_voice.is_some_and(|id| !opened.voices.iter().any(|v| v.id == id));
    if missing && now.duration_since(opened.read_at) >= VOICES_FOR {
        opened.voices = opened.speak.voices()?;
        opened.read_at = now;
    }
    let voice = voice_for(&opened.voices, chosen_voice, language)
        .ok_or_else(|| Error(format!("{} has no voice for {language:?}", engine.name)))?
        .id
        .clone();
    // Loading ahead only saves time; if it fails, reading still tries and says why.
    let _ = ready(opened, engine, &voice, log);
    timed(log, engine, what, || act(opened.speak.as_mut(), &voice))
}

/// Loads `voice` ahead, once, noting how long it took (for a speech.cpp engine, starting its worker and loading
/// its model).
fn ready(
    opened: &mut Opened,
    engine: &EngineInfo,
    voice: &str,
    log: &LineLog,
) -> Result<(), Error> {
    if opened.ready.as_deref() == Some(voice) {
        return Ok(());
    }
    let started = Instant::now();
    let result = opened.speak.prepare(voice);
    let took = started.elapsed().as_millis();
    match &result {
        Ok(()) => log.line(&format!("{} loaded {voice} in {took} ms", engine.id)),
        Err(error) => log.line(&format!(
            "{} cannot load {voice} after {took} ms: {}",
            engine.id,
            cut(&error.0)
        )),
    }
    opened.ready = Some(voice.to_string());
    result
}

/// Runs `act`, noting how long it took when it is a reading (`what`).
fn timed<T>(
    log: &LineLog,
    engine: &EngineInfo,
    what: Option<&str>,
    act: impl FnOnce() -> Result<T, Error>,
) -> Result<T, Error> {
    let started = Instant::now();
    let result = act();
    if let (Some(what), Ok(_)) = (what, &result) {
        log.line(&format!(
            "{} {what} in {} ms",
            engine.id,
            started.elapsed().as_millis()
        ));
    }
    result
}

/// An error cut to a bounded length, for the log.
fn cut(text: &str) -> String {
    text.chars().take(LOG_ERROR_MAX).collect()
}

/// The text as one line, without control characters, cut to a bounded length.
fn clean(text: &str) -> String {
    let line: String = text
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(TEXT_MAX)
        .collect();
    line.trim().to_string()
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;

    #[test]
    fn reads_one_bounded_line() {
        assert_eq!(clean("  hello\nthere\u{7}  "), "hello there");
        assert_eq!(clean(&"あ".repeat(TEXT_MAX + 10)).chars().count(), TEXT_MAX);
        assert_eq!(clean("\n\t"), "");
    }

    /// What the fake engines were asked, in order.
    type Calls = Arc<Mutex<Vec<String>>>;

    struct Fake {
        id: &'static str,
        calls: Calls,
        voices: Vec<Voice>,
        works: bool,
        stopped: bool,
    }

    impl Speak for Fake {
        fn voices(&mut self) -> Result<Vec<Voice>, Error> {
            self.calls
                .lock()
                .unwrap()
                .push(format!("{} voices", self.id));
            if self.works {
                Ok(self.voices.clone())
            } else {
                Err(Error::new("not running"))
            }
        }

        fn synthesize(&mut self, text: &str, voice: &str) -> Result<Vec<u8>, Error> {
            // A sentence the engine refuses, and one its worker crashes on.
            if self.id != "say" && text == "×" {
                return Err(Error::new("cannot read it"));
            }
            if self.id != "say" && text == "crash" {
                self.stopped = true;
                return Err(Error::new("speech.cpp stopped"));
            }
            self.calls
                .lock()
                .unwrap()
                .push(format!("{} reads {text} as {voice}", self.id));
            Ok(text.as_bytes().to_vec())
        }

        fn prepare(&mut self, voice: &str) -> Result<(), Error> {
            self.calls
                .lock()
                .unwrap()
                .push(format!("{} loads {voice}", self.id));
            Ok(())
        }

        fn alive(&mut self) -> bool {
            !self.stopped
        }
    }

    fn voice(id: &str, language: &str) -> Voice {
        Voice {
            id: id.into(),
            name: id.into(),
            language: language.into(),
        }
    }

    /// Opens fakes that record into `calls`; Irodori-TTS opens only when `model_ready`.
    fn opener(
        calls: &Calls,
        model_ready: bool,
    ) -> impl Fn(&'static EngineInfo) -> Result<Box<dyn Speak>, Error> {
        let calls = calls.clone();
        move |engine| {
            calls.lock().unwrap().push(format!("open {}", engine.id));
            Ok(Box::new(Fake {
                id: engine.id,
                calls: calls.clone(),
                voices: if engine.id == "say" {
                    vec![voice("Kyoko", "ja"), voice("Samantha", "en")]
                } else {
                    vec![voice("calm-female", "ja")]
                },
                works: engine.id == "say" || model_ready,
                stopped: false,
            }))
        }
    }

    fn read(
        engines: &mut Engines,
        open: Open,
        engine: &str,
        text: &str,
        now: Instant,
    ) -> Result<Vec<u8>, String> {
        let engine = engine_for(engine, "ja");
        engines.speak(
            open,
            engine,
            None,
            "ja",
            Some("read"),
            &|speak: &mut dyn Speak, voice: &str| speak.synthesize(text, voice),
            now,
        )
    }

    #[test]
    fn an_engine_is_opened_and_its_voice_loaded_once() {
        let calls = Calls::default();
        let open = opener(&calls, true);
        let mut engines = Engines::default();
        let start = Instant::now();
        for (i, text) in ["一", "二"].iter().enumerate() {
            let later = start + Duration::from_secs(120 * i as u64);
            read(&mut engines, &open, "irodori-tts", text, later).unwrap();
        }
        assert_eq!(
            *calls.lock().unwrap(),
            [
                "open irodori-tts",
                "irodori-tts voices",
                "irodori-tts loads calm-female",
                "irodori-tts reads 一 as calm-female",
                "irodori-tts reads 二 as calm-female",
            ]
        );
    }

    #[test]
    fn an_engine_that_cannot_open_is_left_alone_for_a_while() {
        let calls = Calls::default();
        let open = opener(&calls, false);
        let mut engines = Engines::default();
        let start = Instant::now();
        read(&mut engines, &open, "irodori-tts", "一", start).unwrap();
        read(
            &mut engines,
            &open,
            "irodori-tts",
            "二",
            start + Duration::from_secs(1),
        )
        .unwrap();
        assert_eq!(
            *calls.lock().unwrap(),
            [
                "open irodori-tts",
                "irodori-tts voices",
                "open say",
                "say voices",
                "say loads Kyoko",
                "say reads 一 as Kyoko",
                "say reads 二 as Kyoko",
            ]
        );
        calls.lock().unwrap().clear();
        read(&mut engines, &open, "irodori-tts", "三", start + DOWN_FOR).unwrap();
        assert_eq!(
            *calls.lock().unwrap(),
            [
                "open irodori-tts",
                "irodori-tts voices",
                "say reads 三 as Kyoko"
            ]
        );
    }

    #[test]
    fn a_sentence_an_engine_cannot_read_does_not_leave_it_for_a_while() {
        let calls = Calls::default();
        let open = opener(&calls, true);
        let mut engines = Engines::default();
        let start = Instant::now();
        read(&mut engines, &open, "irodori-tts", "×", start).unwrap();
        read(&mut engines, &open, "irodori-tts", "二", start).unwrap();
        let read_by: Vec<String> = calls
            .lock()
            .unwrap()
            .iter()
            .filter(|call| call.contains(" reads "))
            .cloned()
            .collect();
        assert_eq!(
            read_by,
            [
                "say reads × as Kyoko",
                "irodori-tts reads 二 as calm-female"
            ]
        );
    }

    #[test]
    fn a_voice_the_owner_just_added_is_looked_for_now_and_then() {
        let calls = Calls::default();
        let open = opener(&calls, true);
        let mut engines = Engines::default();
        let start = Instant::now();
        let say = EngineInfo::get("say").unwrap();
        let mut speak_as = |chosen: &str, at: Instant| {
            engines.speak(
                &open,
                say,
                Some(chosen),
                "ja",
                None,
                &|_: &mut dyn Speak, voice: &str| Ok(voice.to_string()),
                at,
            )
        };
        assert_eq!(speak_as("Otoya", start).unwrap(), "Kyoko");
        assert_eq!(
            speak_as("Otoya", start + Duration::from_secs(1)).unwrap(),
            "Kyoko"
        );
        assert_eq!(speak_as("Otoya", start + VOICES_FOR).unwrap(), "Kyoko");
        let listed = calls
            .lock()
            .unwrap()
            .iter()
            .filter(|call| call.as_str() == "say voices")
            .count();
        assert_eq!(listed, 2);
    }

    fn sample(
        engines: &mut Engines,
        open: Open,
        engine: &str,
        voice: &str,
        text: &str,
    ) -> Result<Vec<u8>, String> {
        engines
            .sample(
                open,
                EngineInfo::get(engine).unwrap(),
                voice,
                &|speak: &mut dyn Speak, voice: &str| speak.synthesize(text, voice),
                Instant::now(),
            )
            .map_err(|failed| failed.error.to_string())
    }

    #[test]
    fn a_sample_reads_with_the_engine_the_panel_has_loaded() {
        let calls = Calls::default();
        let open = opener(&calls, true);
        let mut engines = Engines::default();
        read(&mut engines, &open, "irodori-tts", "一", Instant::now()).unwrap();
        sample(&mut engines, &open, "irodori-tts", "bright-female", "例").unwrap();
        sample(&mut engines, &open, "irodori-tts", "bright-female", "例").unwrap();
        let calls = calls.lock().unwrap();
        // One worker, opened and loaded once for the panel; the sample's voice is loaded once.
        assert_eq!(calls.iter().filter(|c| c.starts_with("open ")).count(), 1);
        assert_eq!(
            calls
                .iter()
                .filter(|c| c.as_str() == "irodori-tts loads bright-female")
                .count(),
            1
        );
        assert!(calls.contains(&"irodori-tts reads 例 as bright-female".to_string()));
    }

    #[test]
    fn a_sample_is_never_read_by_another_engine() {
        let calls = Calls::default();
        let open = opener(&calls, false);
        let mut engines = Engines::default();
        assert!(sample(&mut engines, &open, "irodori-tts", "calm-female", "例").is_err());
        assert!(!calls.lock().unwrap().iter().any(|c| c.starts_with("say ")));
    }

    #[test]
    fn only_one_speech_cpp_engine_is_kept_open() {
        let calls = Calls::default();
        let open = opener(&calls, true);
        let mut engines = Engines::default();
        let now = Instant::now();
        read(&mut engines, &open, "say", "一", now).unwrap();
        read(&mut engines, &open, "qwen3-tts", "二", now).unwrap();
        read(&mut engines, &open, "irodori-tts", "三", now).unwrap();
        let mut kept: Vec<&str> = engines.open.keys().copied().collect();
        kept.sort_unstable();
        assert_eq!(kept, ["irodori-tts", "say"]);
    }

    #[test]
    fn a_worker_that_is_still_up_keeps_its_model_after_a_failed_sample() {
        let calls = Calls::default();
        let open = opener(&calls, true);
        let mut engines = Engines::default();
        read(&mut engines, &open, "irodori-tts", "一", Instant::now()).unwrap();
        assert!(sample(&mut engines, &open, "irodori-tts", "calm-female", "×").is_err());
        read(&mut engines, &open, "irodori-tts", "二", Instant::now()).unwrap();
        let calls = calls.lock().unwrap();
        assert_eq!(calls.iter().filter(|c| c.starts_with("open ")).count(), 1);
        assert!(calls.contains(&"irodori-tts reads 二 as calm-female".to_string()));
    }

    #[test]
    fn a_worker_that_stopped_gives_way_to_say_for_a_while() {
        let calls = Calls::default();
        let open = opener(&calls, true);
        let mut engines = Engines::default();
        let start = Instant::now();
        assert_eq!(
            read(&mut engines, &open, "irodori-tts", "crash", start).unwrap(),
            b"crash"
        );
        read(
            &mut engines,
            &open,
            "irodori-tts",
            "二",
            start + Duration::from_secs(1),
        )
        .unwrap();
        let read_by: Vec<String> = calls
            .lock()
            .unwrap()
            .iter()
            .filter(|call| call.contains(" reads "))
            .cloned()
            .collect();
        assert_eq!(
            read_by,
            ["say reads crash as Kyoko", "say reads 二 as Kyoko"]
        );
        read(&mut engines, &open, "irodori-tts", "三", start + DOWN_FOR).unwrap();
        assert!(
            calls
                .lock()
                .unwrap()
                .contains(&"irodori-tts reads 三 as calm-female".to_string())
        );
    }

    #[test]
    fn the_speech_log_has_how_long_loading_and_reading_took_and_no_words() {
        let dir = std::env::temp_dir().join(format!("jarvis-speech-log-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let calls = Calls::default();
        let open = opener(&calls, true);
        let mut engines = Engines {
            log: LineLog::at(&dir, "speech.log"),
            ..Engines::default()
        };
        let now = Instant::now();
        read(&mut engines, &open, "qwen3-tts", "秘密の文", now).unwrap();
        read(&mut engines, &open, "irodori-tts", "crash", now).unwrap();
        let log = std::fs::read_to_string(dir.join("speech.log")).unwrap();
        for line in [
            "qwen3-tts loaded calm-female in ",
            "qwen3-tts read in ",
            "qwen3-tts closed for irodori-tts",
            "irodori-tts failed and stopped: speech.cpp stopped",
            "irodori-tts is left for 20 s; say reads meanwhile",
            "say read in ",
        ] {
            assert!(log.contains(line), "{line:?} not in {log}");
        }
        assert!(!log.contains("秘密"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
