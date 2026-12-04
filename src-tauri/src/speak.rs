// The panel's voice: Jarvis's words read aloud by the engine and voice the owner chose in the settings window
// (voice.rs keeps the choices), in the owner's language. Each call reads one sentence into a WAV file the panel
// plays, so the web view's echo cancelling knows what is playing and stopping Jarvis is stopping that playback.
// An engine that cannot read (AivisSpeech or VOICEVOX not running, a Style-Bert-VITS2 voice not downloaded) gives
// way to macOS's own voice, so Jarvis is never silent. Only the panel calls this.
//
// Nothing but the reading itself stands between Jarvis's words and its voice: each engine is opened once and
// kept, its voices are listed again only when the chosen one is not among them, the voice is loaded ahead
// (voice_speak_ready, when the voice starts), and a local engine that is not running is not tried again for a
// while, so each sentence does not wait on it.
use std::collections::HashMap;
use std::collections::hash_map::Entry;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use speaking::{DEFAULT_ENGINE, EngineInfo, Error, Speak, Voice, engine_for, voice_for};
use tauri::ipc::Response;
use tauri::{Manager, WebviewWindow};

use crate::voice::{open_engine, read_choices};
use crate::{PANEL, data_dir};

/// The longest text read in one call; the panel sends a sentence at a time.
const TEXT_MAX: usize = 2_000;
/// The least time between two listings of an engine's voices when the chosen one is missing (voices can be added
/// while the app runs).
const VOICES_FOR: Duration = Duration::from_secs(60);
/// How long a local engine that could not be reached is left alone before it is tried again.
const DOWN_FOR: Duration = Duration::from_secs(20);

/// The engines opened so far, and the local ones that could not be reached.
#[derive(Default)]
pub struct Mouth(Mutex<Engines>);

impl Mouth {
    /// Opens `engine` again next time (its voices changed).
    pub fn forget(&self, engine: &str) {
        if let Ok(mut engines) = self.0.lock() {
            engines.open.remove(engine);
            engines.down.remove(engine);
        }
    }
}

#[derive(Default)]
struct Engines {
    open: HashMap<&'static str, Opened>,
    down: HashMap<&'static str, Instant>,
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
    let wav = with_mouth(window, language, move |speak, voice| {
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
    with_mouth(window, language, |_, _| Ok(())).await
}

async fn with_mouth<T: Send + 'static>(
    window: WebviewWindow,
    language: String,
    act: impl Fn(&mut dyn Speak, &str) -> Result<T, Error> + Send + 'static,
) -> Result<T, String> {
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mouth = app.state::<Mouth>();
        let mut engines = mouth.0.lock().map_err(|error| error.to_string())?;
        let choices = read_choices(&data_dir());
        let chosen = choices.engine.as_deref().unwrap_or(DEFAULT_ENGINE);
        let engine = engine_for(chosen, &language);
        engines.speak(
            &open_engine,
            engine,
            choices.voice.as_deref(),
            &language,
            &act,
            Instant::now(),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

impl Engines {
    /// Does `act` with `engine`'s voice, or with macOS's when another engine cannot read.
    fn speak<T>(
        &mut self,
        open: Open,
        engine: &'static EngineInfo,
        chosen_voice: Option<&str>,
        language: &str,
        act: Act<T>,
        now: Instant,
    ) -> Result<T, String> {
        if engine.id != DEFAULT_ENGINE {
            let down = self
                .down
                .get(engine.id)
                .is_some_and(|at| now.duration_since(*at) < DOWN_FOR);
            if !down {
                match self.with_voice(open, engine, chosen_voice, language, act, now) {
                    Ok(done) => {
                        self.down.remove(engine.id);
                        return Ok(done);
                    }
                    // AivisSpeech or VOICEVOX not running, or no Style-Bert-VITS2 voice yet: macOS reads it
                    // instead, and the engine is left alone for a while. One sentence it could not read is read by macOS, and the next goes back to it.
                    Err(failed) => {
                        if !failed.reached {
                            self.down.insert(engine.id, now);
                        }
                    }
                }
            }
            let say = EngineInfo::get(DEFAULT_ENGINE).expect("say is on the menu");
            return self
                .with_voice(open, say, None, language, act, now)
                .map_err(|failed| failed.error.to_string());
        }
        self.with_voice(open, engine, chosen_voice, language, act, now)
            .map_err(|failed| failed.error.to_string())
    }

    fn with_voice<T>(
        &mut self,
        open: Open,
        engine: &'static EngineInfo,
        chosen_voice: Option<&str>,
        language: &str,
        act: Act<T>,
        now: Instant,
    ) -> Result<T, Failed> {
        let opened = match self.open.entry(engine.id) {
            Entry::Occupied(entry) => entry.into_mut(),
            Entry::Vacant(entry) => {
                let reached = open(engine).and_then(|mut speak| Ok((speak.voices()?, speak)));
                let (voices, speak) = reached.map_err(|error| Failed {
                    reached: false,
                    error,
                })?;
                entry.insert(Opened {
                    speak,
                    voices,
                    read_at: now,
                    ready: None,
                })
            }
        };
        let result = read_with(opened, engine, chosen_voice, language, act, now);
        // Opened again next time: the engine may have stopped or lost the voice.
        if result.is_err() {
            self.open.remove(engine.id);
        }
        result.map_err(|error| Failed {
            reached: true,
            error,
        })
    }
}

/// Why an engine did not read: it could not be reached (opened, its voices listed), or it was and then failed.
struct Failed {
    reached: bool,
    error: Error,
}

/// Does `act` with the voice of an opened engine.
fn read_with<T>(
    opened: &mut Opened,
    engine: &'static EngineInfo,
    chosen_voice: Option<&str>,
    language: &str,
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
    if opened.ready.as_deref() != Some(voice.as_str()) {
        // Loading ahead only saves time; if it fails, reading still tries and says why.
        let _ = opened.speak.prepare(&voice);
        opened.ready = Some(voice.clone());
    }
    act(opened.speak.as_mut(), &voice)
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
            // A sentence the engine refuses.
            if self.id != "say" && text == "×" {
                return Err(Error::new("cannot read it"));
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
    }

    fn voice(id: &str, language: &str) -> Voice {
        Voice {
            id: id.into(),
            name: id.into(),
            language: language.into(),
        }
    }

    /// Opens fakes that record into `calls`; AivisSpeech runs only when `aivis_runs`.
    fn opener(
        calls: &Calls,
        aivis_runs: bool,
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
                    vec![voice("888753760", "ja")]
                },
                works: engine.id == "say" || aivis_runs,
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
            read(&mut engines, &open, "aivisspeech", text, later).unwrap();
        }
        assert_eq!(
            *calls.lock().unwrap(),
            [
                "open aivisspeech",
                "aivisspeech voices",
                "aivisspeech loads 888753760",
                "aivisspeech reads 一 as 888753760",
                "aivisspeech reads 二 as 888753760",
            ]
        );
    }

    #[test]
    fn an_engine_that_is_not_running_is_left_alone_for_a_while() {
        let calls = Calls::default();
        let open = opener(&calls, false);
        let mut engines = Engines::default();
        let start = Instant::now();
        read(&mut engines, &open, "aivisspeech", "一", start).unwrap();
        read(
            &mut engines,
            &open,
            "aivisspeech",
            "二",
            start + Duration::from_secs(1),
        )
        .unwrap();
        assert_eq!(
            *calls.lock().unwrap(),
            [
                "open aivisspeech",
                "aivisspeech voices",
                "open say",
                "say voices",
                "say loads Kyoko",
                "say reads 一 as Kyoko",
                "say reads 二 as Kyoko",
            ]
        );
        calls.lock().unwrap().clear();
        read(&mut engines, &open, "aivisspeech", "三", start + DOWN_FOR).unwrap();
        assert_eq!(
            *calls.lock().unwrap(),
            [
                "open aivisspeech",
                "aivisspeech voices",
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
        read(&mut engines, &open, "aivisspeech", "×", start).unwrap();
        read(&mut engines, &open, "aivisspeech", "二", start).unwrap();
        let read_by: Vec<String> = calls
            .lock()
            .unwrap()
            .iter()
            .filter(|call| call.contains(" reads "))
            .cloned()
            .collect();
        assert_eq!(
            read_by,
            ["say reads × as Kyoko", "aivisspeech reads 二 as 888753760"]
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
}
