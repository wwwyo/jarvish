//! An engine with VOICEVOX's API on this Mac: VOICEVOX itself, or
//! AivisSpeech, which speaks the same API. The owner runs the engine (its app);
//! this only talks to it on `127.0.0.1`.
//!
//! Speaking takes two calls: `/audio_query` turns the text into a query (the
//! readings and pitch), `/synthesis` turns the query into a WAV file. A voice is
//! one style of one speaker, by its style id. The engine loads a voice's model
//! the first time it is used, which can take seconds, so it is loaded ahead
//! (`/initialize_speaker`) when the voice is chosen.

use std::net::SocketAddr;

use serde_json::Value;

use crate::http::{self, encode};
use crate::{Error, Speak, Voice};

/// Where VOICEVOX Engine listens by default.
pub const ADDRESS: &str = "127.0.0.1:50021";

pub struct VoicevoxEngine {
    name: String,
    address: SocketAddr,
}

impl VoicevoxEngine {
    /// `name` is how errors call it (`AivisSpeech is not running ...`).
    pub fn new(name: &str, address: SocketAddr) -> Result<Self, Error> {
        http::check_local(address)?;
        Ok(Self {
            name: name.into(),
            address,
        })
    }

    pub fn address(&self) -> SocketAddr {
        self.address
    }

    pub(crate) fn call(
        &self,
        method: &str,
        target: &str,
        content_type: Option<&str>,
        body: &[u8],
    ) -> Result<Vec<u8>, Error> {
        http::request(&self.name, self.address, method, target, content_type, body)?.ok(&format!(
            "{} {}",
            self.name,
            target.split('?').next().unwrap_or(target)
        ))
    }

    pub(crate) fn json(&self, method: &str, target: &str) -> Result<Value, Error> {
        let body = self.call(method, target, None, b"")?;
        serde_json::from_slice(&body)
            .map_err(|e| Error(format!("{} sent JSON it cannot read: {e}", self.name)))
    }
}

/// Reads `/speakers`: each style of each speaker is a voice.
pub fn parse_speakers(speakers: &Value) -> Vec<Voice> {
    let mut voices = Vec::new();
    for speaker in speakers.as_array().into_iter().flatten() {
        let name = speaker["name"].as_str().unwrap_or("?");
        for style in speaker["styles"].as_array().into_iter().flatten() {
            // Some styles are for singing only.
            if style["type"].as_str().is_some_and(|t| t != "talk") {
                continue;
            }
            let Some(id) = style["id"].as_i64() else {
                continue;
            };
            let style_name = style["name"].as_str().unwrap_or("");
            voices.push(Voice {
                id: id.to_string(),
                name: if style_name.is_empty() {
                    name.to_string()
                } else {
                    format!("{name}（{style_name}）")
                },
                language: "ja".into(),
            });
        }
    }
    voices
}

fn style_of(name: &str, voice: &str) -> Result<u32, Error> {
    voice
        .parse()
        .map_err(|_| Error(format!("{voice:?} is not a {name} voice")))
}

impl Speak for VoicevoxEngine {
    fn voices(&mut self) -> Result<Vec<Voice>, Error> {
        Ok(parse_speakers(&self.json("GET", "/speakers")?))
    }

    fn prepare(&mut self, voice: &str) -> Result<(), Error> {
        let style = style_of(&self.name, voice)?;
        self.call(
            "POST",
            &format!("/initialize_speaker?speaker={style}&skip_reinit=true"),
            None,
            b"",
        )
        .map(|_| ())
    }

    fn synthesize(&mut self, text: &str, voice: &str) -> Result<Vec<u8>, Error> {
        let style = style_of(&self.name, voice)?;
        let query = self.call(
            "POST",
            &format!("/audio_query?text={}&speaker={style}", encode(text)),
            None,
            b"",
        )?;
        self.call(
            "POST",
            &format!("/synthesis?speaker={style}"),
            Some("application/json"),
            &query,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::http::tests::{FakeServer, answer};

    const SPEAKERS: &str = r#"[
        {"name": "まお", "speaker_uuid": "a", "styles": [
            {"name": "ノーマル", "id": 888753760, "type": "talk"},
            {"name": "歌", "id": 5, "type": "sing"}
        ]},
        {"name": "Anneli", "speaker_uuid": "b", "styles": [{"name": "", "id": 1}]}
    ]"#;

    #[test]
    fn speakers_become_voices() {
        let voices = parse_speakers(&serde_json::from_str(SPEAKERS).unwrap());
        let got: Vec<(&str, &str)> = voices
            .iter()
            .map(|v| (v.id.as_str(), v.name.as_str()))
            .collect();
        assert_eq!(got, [("888753760", "まお（ノーマル）"), ("1", "Anneli")]);
    }

    #[test]
    fn speaking_is_a_query_then_a_synthesis() {
        let server = FakeServer::start(vec![
            answer(200, br#"{"accent_phrases": []}"#),
            answer(200, b"RIFF....WAVE"),
        ]);
        let mut engine = VoicevoxEngine::new("AivisSpeech", server.address).unwrap();
        let wav = engine.synthesize("はい", "888753760").unwrap();
        assert_eq!(wav, b"RIFF....WAVE");
        assert!(
            server.request(0).starts_with(
                "POST /audio_query?text=%E3%81%AF%E3%81%84&speaker=888753760 HTTP/1.1"
            )
        );
        let second = server.request(1);
        assert!(second.starts_with("POST /synthesis?speaker=888753760 HTTP/1.1"));
        assert!(second.ends_with(r#"{"accent_phrases": []}"#));
    }

    #[test]
    fn a_voice_is_loaded_ahead() {
        let server = FakeServer::start(vec![answer(204, b"")]);
        let mut engine = VoicevoxEngine::new("AivisSpeech", server.address).unwrap();
        engine.prepare("888753760").unwrap();
        assert!(
            server.request(0).starts_with(
                "POST /initialize_speaker?speaker=888753760&skip_reinit=true HTTP/1.1"
            )
        );
        assert!(engine.prepare("not a number").is_err());
    }

    #[test]
    fn engine_errors_are_passed_on() {
        let server = FakeServer::start(vec![answer(422, br#"{"detail":"bad speaker"}"#)]);
        let mut engine = VoicevoxEngine::new("VOICEVOX", server.address).unwrap();
        let err = engine.synthesize("x", "9").err().unwrap();
        assert!(
            err.0.starts_with("VOICEVOX /audio_query failed (422)"),
            "{err}"
        );
        assert!(engine.synthesize("x", "not a number").is_err());
    }
}
