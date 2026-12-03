// The panel's voice: Jarvis's words read aloud by the engine and voice the owner chose in the settings window
// (voice.rs keeps the choices), in the owner's language. Each call reads one sentence into a WAV file the panel
// plays, so the web view's echo cancelling knows what is playing and stopping Jarvis is stopping that playback.
// A local engine that is not running (AivisSpeech, VOICEVOX) gives way to macOS's own voice, so Jarvis is never
// silent. Only the panel calls this.
use std::sync::Mutex;
use std::time::{Duration, Instant};

use speaking::{DEFAULT_ENGINE, EngineInfo, Speak, Voice, engine_for, voice_for};
use tauri::ipc::Response;
use tauri::{Manager, WebviewWindow};

use crate::voice::read_choices;
use crate::{PANEL, data_dir};

/// The longest text read in one call; the panel sends a sentence at a time.
const TEXT_MAX: usize = 2_000;
/// How long a voice list is kept before the engine is asked again (voices can be added while the app runs).
const VOICES_FOR: Duration = Duration::from_secs(60);

/// The engine last used and its voices.
#[derive(Default)]
pub struct Mouth(Mutex<Option<Opened>>);

struct Opened {
    engine: &'static str,
    speak: Box<dyn Speak>,
    voices: Vec<Voice>,
    read_at: Instant,
    /// Set when a call failed: the engine is asked again next time.
    failed: bool,
}

/// `text` read aloud in `language`, as a WAV file.
#[tauri::command]
pub async fn voice_speak(
    window: WebviewWindow,
    text: String,
    language: String,
) -> Result<Response, String> {
    if window.label() != PANEL {
        return Err("only the panel speaks".into());
    }
    let text = clean(&text);
    if text.is_empty() {
        return Err("nothing to read".into());
    }
    let app = window.app_handle().clone();
    let wav = tauri::async_runtime::spawn_blocking(move || {
        let mouth = app.state::<Mouth>();
        let choices = read_choices(&data_dir());
        let chosen = choices.engine.as_deref().unwrap_or(DEFAULT_ENGINE);
        let engine = engine_for(chosen, &language);
        match speak(&mouth, engine, choices.voice.as_deref(), &text, &language) {
            Ok(wav) => Ok(wav),
            // AivisSpeech or VOICEVOX not running: macOS reads it instead.
            Err(_) if engine.address.is_some() => {
                let say = EngineInfo::get(DEFAULT_ENGINE).expect("say is on the menu");
                speak(&mouth, say, None, &text, &language)
            }
            Err(error) => Err(error),
        }
    })
    .await
    .map_err(|error| error.to_string())??;
    Ok(Response::new(wav))
}

fn speak(
    mouth: &Mouth,
    engine: &'static EngineInfo,
    chosen_voice: Option<&str>,
    text: &str,
    language: &str,
) -> Result<Vec<u8>, String> {
    let mut opened = mouth.0.lock().map_err(|error| error.to_string())?;
    let stale = opened
        .as_ref()
        .is_none_or(|o| o.engine != engine.id || o.failed || o.read_at.elapsed() > VOICES_FOR);
    if stale {
        *opened = None;
        let mut speak = engine.open().map_err(|error| error.to_string())?;
        let voices = speak.voices().map_err(|error| error.to_string())?;
        *opened = Some(Opened {
            engine: engine.id,
            speak,
            voices,
            read_at: Instant::now(),
            failed: false,
        });
    }
    let opened = opened.as_mut().expect("opened above");
    let voice = voice_for(&opened.voices, chosen_voice, language)
        .ok_or_else(|| format!("{} has no voice for {language:?}", engine.name))?
        .id
        .clone();
    let result = opened.speak.synthesize(text, &voice);
    // Asked again next time: the engine may have stopped or lost the voice.
    opened.failed = result.is_err();
    result.map_err(|error| error.to_string())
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
    use super::*;

    #[test]
    fn reads_one_bounded_line() {
        assert_eq!(clean("  hello\nthere\u{7}  "), "hello there");
        assert_eq!(clean(&"あ".repeat(TEXT_MAX + 10)).chars().count(), TEXT_MAX);
        assert_eq!(clean("\n\t"), "");
    }
}
