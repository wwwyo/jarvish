use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::RwLock;

use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::speech_worker::Worker;
use crate::{Error, Speak, Voice};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Qwen3Tts,
    Irodori,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Model {
    pub engine: &'static str,
    pub id: &'static str,
    pub kind: Kind,
    pub file: &'static str,
    pub url: &'static str,
    pub sha256: &'static str,
    pub download_mb: u32,
    pub license: &'static str,
}

pub const MODELS: &[Model] = &[
    Model {
        engine: "qwen3-tts",
        id: "qwen3-tts-0.6b",
        kind: Kind::Qwen3Tts,
        file: "Qwen3-TTS-12Hz-0.6B-CustomVoice-Q8_0.gguf",
        url: "https://huggingface.co/sakasegawa/Qwen3-TTS-12Hz-0.6B-CustomVoice-GGUF/resolve/fd9df9364613a92a86b4137074bc281204823033/Qwen3-TTS-12Hz-0.6B-CustomVoice-Q8_0.gguf",
        sha256: "f606ea3981aa42762b16db9a94826d2d560eb60f0b102001618f40d5a2f78cc6",
        download_mb: 1214,
        license: "Qwen3-TTS by Qwen, Apache-2.0; GGUF by speech.cpp",
    },
    Model {
        engine: "irodori-tts",
        id: "irodori-tts-mf",
        kind: Kind::Irodori,
        file: "Irodori-TTS-866M-MF-v4.1-F16.gguf",
        url: "https://huggingface.co/sakasegawa/Irodori-TTS-v4.1-Small-MF-GGUF/resolve/9db7da1bec3d1069ef8e29732e0497be60c7b047/Irodori-TTS-866M-MF-v4.1-F16.gguf",
        sha256: "e237dc3eefe469b8bba87872beacf12fb7fe00dbdf85767edca8ec04ab910d13",
        download_mb: 1920,
        license: "Irodori-TTS by Aratako, MIT with ethical restrictions (no voice cloning without consent, no deepfakes); GGUF by speech.cpp",
    },
];

pub fn model(engine: &str) -> Option<&'static Model> {
    MODELS.iter().find(|m| m.engine == engine)
}

pub const QWEN3_TTS_LANGUAGES: &[&str] =
    &["de", "en", "es", "fr", "it", "ja", "ko", "pt", "ru", "zh"];

const QWEN3_TTS_SPEAKERS: &[(&str, &str, &str)] = &[
    ("ryan", "Ryan", "en"),
    ("aiden", "Aiden", "en"),
    ("ono_anna", "Ono Anna", "ja"),
    ("sohee", "Sohee", "ko"),
    ("vivian", "Vivian", "zh"),
    ("serena", "Serena", "zh"),
    ("uncle_fu", "Uncle Fu", "zh"),
    ("dylan", "Dylan", "zh"),
    ("eric", "Eric", "zh"),
];

const IRODORI_VOICES: &[(&str, &str, &str, u64)] = &[
    (
        "calm-female",
        "落ち着いた女性",
        "落ち着いた大人の女性の声で、はっきりと自然に読み上げてください。",
        1,
    ),
    (
        "bright-female",
        "明るい女性",
        "明るく親しみやすい若い女性の声で、軽やかに読み上げてください。",
        2,
    ),
    (
        "calm-male",
        "落ち着いた男性",
        "低く落ち着いた男性の声で、はっきりと読み上げてください。",
        3,
    ),
    (
        "gentle-male",
        "やさしい男性",
        "やわらかく穏やかな若い男性の声で、ゆっくりと読み上げてください。",
        4,
    ),
];

const QWEN3_TTS_SEED: u64 = 1;

const IRODORI_REFERENCE: &str =
    "こんにちは。今日もよろしくお願いします。気になることがあれば、いつでも声をかけてくださいね。";

fn irodori_voice(
    voice: &str,
) -> Result<&'static (&'static str, &'static str, &'static str, u64), Error> {
    IRODORI_VOICES
        .iter()
        .find(|v| v.0 == voice)
        .ok_or_else(|| Error(format!("no voice {voice:?}")))
}

fn reference_file(voice: &str) -> Result<String, Error> {
    let &(id, _, instructions, seed) = irodori_voice(voice)?;
    let hash: String = Sha256::digest(format!("{instructions}\n{seed}\n{IRODORI_REFERENCE}"))
        .iter()
        .take(6)
        .map(|b| format!("{b:02x}"))
        .collect();
    Ok(format!("{id}-{hash}.wav"))
}

fn reference_request(id: &str, voice: &str) -> Result<Value, Error> {
    let &(_, _, instructions, seed) = irodori_voice(voice)?;
    Ok(json!({
        "type": "synthesize",
        "id": id,
        "text": IRODORI_REFERENCE,
        "voice": "none",
        "instructions": instructions,
        "seed": seed,
    }))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Places {
    pub program: PathBuf,
    pub models: PathBuf,
}

static PLACES: RwLock<Option<Places>> = RwLock::new(None);

pub fn set_places(places: Places) {
    if let Ok(mut set) = PLACES.write() {
        *set = Some(places);
    }
}

pub fn places() -> Result<Places, Error> {
    PLACES
        .read()
        .ok()
        .and_then(|places| places.clone())
        .ok_or_else(|| Error::new("speech.cpp is not set up in this app"))
}

pub fn voices(model: &Model) -> Vec<Voice> {
    match model.kind {
        Kind::Qwen3Tts => QWEN3_TTS_LANGUAGES
            .iter()
            .flat_map(|&language| {
                let native = QWEN3_TTS_SPEAKERS.iter().filter(move |s| s.2 == language);
                let others = QWEN3_TTS_SPEAKERS.iter().filter(move |s| s.2 != language);
                native.chain(others).map(move |&(id, name, _)| Voice {
                    id: format!("{language}/{id}"),
                    name: name.into(),
                    language: language.into(),
                })
            })
            .collect(),
        Kind::Irodori => IRODORI_VOICES
            .iter()
            .map(|&(id, name, _, _)| Voice {
                id: id.into(),
                name: name.into(),
                language: "ja".into(),
            })
            .collect(),
    }
}

fn request(model: &Model, id: &str, text: &str, voice: &str, speed: f32) -> Result<Value, Error> {
    let unknown = || Error(format!("no voice {voice:?}"));
    match model.kind {
        Kind::Qwen3Tts => {
            let (language, speaker) = voice.split_once('/').ok_or_else(unknown)?;
            if !QWEN3_TTS_LANGUAGES.contains(&language)
                || !QWEN3_TTS_SPEAKERS.iter().any(|s| s.0 == speaker)
            {
                return Err(unknown());
            }
            Ok(json!({
                "type": "synthesize",
                "id": id,
                "text": text,
                "voice": speaker,
                "language": language,
                "seed": QWEN3_TTS_SEED,
            }))
        }
        Kind::Irodori => {
            let &(_, _, instructions, seed) = irodori_voice(voice)?;
            Ok(json!({
                "type": "synthesize",
                "id": id,
                "text": text,
                "voice": voice,
                "instructions": instructions,
                "seed": seed,
                "speed": crate::clamp_speed(speed),
            }))
        }
    }
}

pub struct SpeechCpp {
    model: &'static Model,
    program: PathBuf,
    file: PathBuf,
    references: PathBuf,
    worker: Option<Worker>,
    added: Vec<String>,
    start_failed: bool,
    speed: f32,
}

impl SpeechCpp {
    pub fn open(model: &'static Model, places: &Places) -> Result<Self, Error> {
        let store = Store::new(&places.models);
        if !store.is_installed(model) {
            return Err(Error(format!("{} is not downloaded", model.id)));
        }
        if !places.program.is_file() {
            return Err(Error(format!(
                "speech.cpp is missing: {}",
                places.program.display()
            )));
        }
        Ok(Self {
            model,
            program: places.program.clone(),
            file: store.file(model),
            references: store.references(model),
            worker: None,
            added: Vec::new(),
            start_failed: false,
            speed: 1.0,
        })
    }

    fn worker(&mut self) -> Result<&mut Worker, Error> {
        if !self.worker.as_mut().is_some_and(Worker::alive) {
            self.worker = None;
            self.added.clear();
            let worker = Worker::start(&self.program, &self.file).map_err(|error| {
                self.start_failed = true;
                Error(error)
            })?;
            self.start_failed = false;
            if worker.model["task"] != "synthesis" {
                return Err(Error(format!("{} is not a voice model", self.model.id)));
            }
            self.worker = Some(worker);
        }
        Ok(self.worker.as_mut().expect("started above"))
    }

    fn run(
        &mut self,
        request: impl FnOnce(&str) -> Result<Value, Error>,
    ) -> Result<Vec<u8>, Error> {
        let worker = self.worker()?;
        let id = worker.id();
        worker.send(&request(&id)?).map_err(Error)?;
        let answer = worker.answer(&id).map_err(Error)?;
        Ok(wav(&answer.pcm, worker.sample_rate()))
    }

    fn keep_voice(&mut self, voice: &str) -> Result<(), Error> {
        if self.model.kind != Kind::Irodori {
            return Ok(());
        }
        let path = self.references.join(reference_file(voice)?);
        self.worker()?;
        if self.added.iter().any(|added| added == voice) {
            return Ok(());
        }
        if !path.is_file() {
            let reference = self.run(|id| reference_request(id, voice))?;
            fs::create_dir_all(&self.references)
                .map_err(|e| io_error("create", &self.references, e))?;
            let partial = self.references.join(format!(".{voice}.partial"));
            fs::write(&partial, reference).map_err(|e| io_error("write", &partial, e))?;
            fs::rename(&partial, &path).map_err(|e| io_error("move", &partial, e))?;
        }
        let worker = self.worker()?;
        let id = worker.id();
        let added = worker
            .send(&json!({"type": "add_voice", "id": id, "name": voice, "path": path}))
            .and_then(|()| worker.answer(&id));
        if let Err(error) = added {
            let _ = fs::remove_file(&path);
            return Err(Error(error));
        }
        self.added.push(voice.to_string());
        Ok(())
    }
}

impl Speak for SpeechCpp {
    fn voices(&mut self) -> Result<Vec<Voice>, Error> {
        Ok(voices(self.model))
    }

    fn synthesize(&mut self, text: &str, voice: &str) -> Result<Vec<u8>, Error> {
        let (model, speed) = (self.model, self.speed);
        self.keep_voice(voice)?;
        self.run(|id| request(model, id, text, voice, speed))
    }

    fn prepare(&mut self, voice: &str) -> Result<(), Error> {
        self.worker()?;
        self.keep_voice(voice)
    }

    fn set_speed(&mut self, speed: f32) {
        self.speed = crate::clamp_speed(speed);
    }

    fn alive(&mut self) -> bool {
        !self.start_failed && self.worker.as_mut().is_none_or(Worker::alive)
    }
}

pub fn wav(samples: &[i16], sample_rate: u32) -> Vec<u8> {
    let data = (samples.len() * 2) as u32;
    let mut out = Vec::with_capacity(44 + data as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&(sample_rate * 2).to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data.to_le_bytes());
    for sample in samples {
        out.extend_from_slice(&sample.to_le_bytes());
    }
    out
}

pub trait Fetch {
    fn fetch(
        &mut self,
        url: &str,
        out: &mut dyn Write,
        progress: &mut dyn FnMut(u64, Option<u64>) -> bool,
    ) -> Result<(), Error>;
}

#[derive(Debug, Clone)]
pub struct Store {
    dir: PathBuf,
}

const COMPLETE: &str = ".complete";

fn io_error(what: &str, path: &Path, e: io::Error) -> Error {
    Error(format!("cannot {what} {}: {e}", path.display()))
}

impl Store {
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Self { dir: dir.into() }
    }

    pub fn is_installed(&self, model: &Model) -> bool {
        self.dir.join(model.id).join(COMPLETE).is_file()
    }

    pub fn file(&self, model: &Model) -> PathBuf {
        self.dir.join(model.id).join(model.file)
    }

    pub fn references(&self, model: &Model) -> PathBuf {
        self.dir.join(model.id).join("voices")
    }

    pub fn download(
        &self,
        model: &Model,
        fetch: &mut dyn Fetch,
        progress: &mut dyn FnMut(u64, Option<u64>) -> bool,
    ) -> Result<(), Error> {
        if self.is_installed(model) {
            return Ok(());
        }
        if !model.url.starts_with("https://") {
            return Err(Error(format!("{} is not https", model.url)));
        }
        fs::create_dir_all(&self.dir).map_err(|e| io_error("create", &self.dir, e))?;
        let partial = self.dir.join(format!(".{}.partial", model.id));
        let _ = fs::remove_dir_all(&partial);
        fs::create_dir_all(&partial).map_err(|e| io_error("create", &partial, e))?;
        let result = self.download_into(model, &partial, fetch, progress);
        if result.is_err() {
            let _ = fs::remove_dir_all(&partial);
        }
        result
    }

    fn download_into(
        &self,
        model: &Model,
        partial: &Path,
        fetch: &mut dyn Fetch,
        progress: &mut dyn FnMut(u64, Option<u64>) -> bool,
    ) -> Result<(), Error> {
        let path = partial.join(model.file);
        let file = File::create(&path).map_err(|e| io_error("create", &path, e))?;
        let mut out = Hashing {
            file,
            hasher: Sha256::new(),
        };
        fetch.fetch(model.url, &mut out, progress)?;
        out.file
            .sync_all()
            .map_err(|e| io_error("write", &path, e))?;
        let hash: String = out
            .hasher
            .finalize()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        if hash != model.sha256 {
            return Err(Error(format!(
                "the download of {} does not match its checksum",
                model.id
            )));
        }
        fs::write(partial.join(COMPLETE), model.sha256)
            .map_err(|e| io_error("write", partial, e))?;
        let folder = self.dir.join(model.id);
        let _ = fs::remove_dir_all(&folder);
        fs::rename(partial, &folder).map_err(|e| io_error("move", partial, e))
    }

    pub fn remove(&self, model: &Model) -> Result<(), Error> {
        let folder = self.dir.join(model.id);
        match fs::remove_dir_all(&folder) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(io_error("remove", &folder, e)),
        }
    }
}

struct Hashing {
    file: File,
    hasher: Sha256,
}

impl Write for Hashing {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let n = self.file.write(buf)?;
        self.hasher.update(&buf[..n]);
        Ok(n)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.file.flush()
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn temp(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("speaking-speech-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn fake_worker(dir: &Path, model: &str) -> PathBuf {
        let program = dir.join("speech");
        let log = dir.join("requests.log");
        let script = format!(
            r#"#!/bin/sh
printf '%s\n' '{{"type":"ready","protocol":4,"version":"test","defaults":{{}},"model":{model}}}'
while IFS= read -r line; do
  printf '%s\n' "$line" >> '{log}'
  id=$(printf '%s' "$line" | sed 's/.*"id":"\([^"]*\)".*/\1/')
  case "$line" in
    *'"text":"crash"'*)
      echo 'GGML_ASSERT failed' >&2
      exit 134 ;;
    *'"type":"add_voice"'*)
      path=$(printf '%s' "$line" | sed 's/.*"path":"\([^"]*\)".*/\1/')
      if [ -f "$path" ]; then
        printf '%s\n' "{{\"type\":\"end\",\"id\":\"$id\"}}"
      else
        printf '%s\n' "{{\"type\":\"error\",\"id\":\"$id\",\"error\":{{\"code\":\"file\",\"option\":\"path\",\"message\":\"no file\"}}}}"
      fi ;;
    *'"voice":"nobody"'*)
      printf '%s\n' "{{\"type\":\"error\",\"id\":\"$id\",\"error\":{{\"code\":\"invalid_argument\",\"option\":\"voice\",\"message\":\"no voice\"}}}}" ;;
    *)
      printf '%s\n' "{{\"type\":\"chunk\",\"id\":\"$id\",\"seq\":0,\"pcm\":\"AQD+/w==\"}}"
      printf '%s\n' "{{\"type\":\"chunk\",\"id\":\"$id\",\"seq\":1,\"pcm\":\"AwA=\"}}"
      printf '%s\n' "{{\"type\":\"end\",\"id\":\"$id\",\"seed\":1,\"samples\":3,\"stop\":\"complete\"}}" ;;
  esac
done
"#,
            log = log.display()
        );
        fs::write(&program, script).unwrap();
        fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
        // Another test starting a process while this file was open for writing can leave it busy for a moment
        // (ETXTBSY): wait until it runs.
        for _ in 0..100 {
            match std::process::Command::new(&program)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .status()
            {
                Err(e) if e.raw_os_error() == Some(26) => {
                    std::thread::sleep(std::time::Duration::from_millis(20))
                }
                _ => break,
            }
        }
        program
    }

    fn installed(dir: &Path, model: &Model) -> Places {
        let folder = dir.join("models").join(model.id);
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join(model.file), b"gguf").unwrap();
        fs::write(folder.join(COMPLETE), model.sha256).unwrap();
        Places {
            program: dir.join("speech"),
            models: dir.join("models"),
        }
    }

    #[test]
    fn qwen_reads_a_sentence_into_a_wav_file() {
        let dir = temp("qwen");
        let model = model("qwen3-tts").unwrap();
        fake_worker(&dir, r#"{"task":"synthesis","sample_rate":24000}"#);
        let places = installed(&dir, model);
        let mut engine = SpeechCpp::open(model, &places).unwrap();
        engine.set_speed(1.5);
        let wav = engine.synthesize("こんにちは", "ja/ono_anna").unwrap();
        assert_eq!(&wav[..4], b"RIFF");
        assert_eq!(u32::from_le_bytes(wav[24..28].try_into().unwrap()), 24_000);
        assert_eq!(&wav[44..], &[1, 0, 0xfe, 0xff, 3, 0]);
        let sent = fs::read_to_string(dir.join("requests.log")).unwrap();
        let sent: Value = serde_json::from_str(sent.lines().next().unwrap()).unwrap();
        assert_eq!(sent["voice"], "ono_anna");
        assert_eq!(sent["language"], "ja");
        assert_eq!(sent["seed"], QWEN3_TTS_SEED);
        assert!(sent.get("speed").is_none());
    }

    fn requests(dir: &Path) -> Vec<Value> {
        fs::read_to_string(dir.join("requests.log"))
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }

    #[test]
    fn irodori_speaks_every_sentence_in_one_kept_voice() {
        let dir = temp("irodori");
        let model = model("irodori-tts").unwrap();
        fake_worker(&dir, r#"{"task":"synthesis","sample_rate":48000}"#);
        let places = installed(&dir, model);
        let mut engine = SpeechCpp::open(model, &places).unwrap();
        engine.prepare("calm-female").unwrap();
        engine.set_speed(1.2);
        engine
            .synthesize("今日は晴れです。", "calm-female")
            .unwrap();
        engine.synthesize("明日は雨です。", "calm-female").unwrap();
        let sent = requests(&dir);
        assert_eq!(sent.len(), 4, "{sent:?}");
        assert_eq!(sent[0]["voice"], "none");
        assert_eq!(sent[0]["text"], IRODORI_REFERENCE);
        assert!(sent[0]["instructions"].as_str().unwrap().contains("女性"));
        assert!(sent[0].get("speed").is_none());
        assert_eq!(sent[1]["type"], "add_voice");
        assert_eq!(sent[1]["name"], "calm-female");
        let reference = PathBuf::from(sent[1]["path"].as_str().unwrap());
        assert_eq!(&fs::read(&reference).unwrap()[..4], b"RIFF");
        for said in &sent[2..] {
            assert_eq!(said["voice"], "calm-female");
            assert_eq!(said["seed"], 1);
            assert!((said["speed"].as_f64().unwrap() - 1.2).abs() < 1e-6);
        }
        assert!(engine.synthesize("今日は", "nobody").is_err());

        drop(engine);
        fs::remove_file(dir.join("requests.log")).unwrap();
        let mut engine = SpeechCpp::open(model, &places).unwrap();
        engine.synthesize("また明日。", "calm-female").unwrap();
        let sent = requests(&dir);
        assert_eq!(sent.len(), 2, "the reference is made once: {sent:?}");
        assert_eq!(sent[0]["type"], "add_voice");
        assert_eq!(sent[0]["path"], reference.to_str().unwrap());
        assert_eq!(sent[1]["voice"], "calm-female");
    }

    #[test]
    fn another_irodori_voice_gets_a_reference_of_its_own() {
        let dir = temp("irodori-two");
        let model = model("irodori-tts").unwrap();
        fake_worker(&dir, r#"{"task":"synthesis","sample_rate":48000}"#);
        let places = installed(&dir, model);
        let mut engine = SpeechCpp::open(model, &places).unwrap();
        engine.synthesize("一", "calm-female").unwrap();
        engine.synthesize("二", "calm-male").unwrap();
        engine.synthesize("三", "calm-female").unwrap();
        let added: Vec<_> = requests(&dir)
            .into_iter()
            .filter(|s| s["type"] == "add_voice")
            .map(|s| s["name"].as_str().unwrap().to_string())
            .collect();
        assert_eq!(added, ["calm-female", "calm-male"]);
        assert_ne!(
            reference_file("calm-female").unwrap(),
            reference_file("calm-male").unwrap()
        );
    }

    #[test]
    fn the_worker_says_when_a_request_fails() {
        let dir = temp("refused");
        let model = model("qwen3-tts").unwrap();
        fake_worker(&dir, r#"{"task":"synthesis","sample_rate":24000}"#);
        let places = installed(&dir, model);
        let mut engine = SpeechCpp::open(model, &places).unwrap();
        let mut worker = Worker::start(&places.program, &engine.file).unwrap();
        let id = worker.id();
        worker
            .send(&json!({"type": "synthesize", "id": id, "text": "x", "voice": "nobody"}))
            .unwrap();
        let error = worker.answer(&id).unwrap_err();
        assert_eq!(error, "speech.cpp: invalid_argument: no voice");
        assert!(engine.synthesize("x", "ja/nobody").is_err());
        assert!(engine.synthesize("x", "ono_anna").is_err());
    }

    #[test]
    fn a_worker_that_crashes_says_so_and_is_no_longer_up() {
        let dir = temp("crash");
        let model = model("irodori-tts").unwrap();
        fake_worker(&dir, r#"{"task":"synthesis","sample_rate":48000}"#);
        let places = installed(&dir, model);
        let mut engine = SpeechCpp::open(model, &places).unwrap();
        assert!(engine.alive(), "not started yet counts as up");
        engine.synthesize("一", "calm-female").unwrap();
        assert!(engine.alive());
        let error = engine.synthesize("crash", "calm-female").unwrap_err();
        assert!(error.0.contains("speech.cpp stopped"), "{error}");
        assert!(!engine.alive());
        engine.synthesize("二", "calm-female").unwrap();
        assert!(engine.alive());
        let added = requests(&dir)
            .iter()
            .filter(|s| s["type"] == "add_voice")
            .count();
        assert_eq!(added, 2, "a new worker is given the voice again");
    }

    #[test]
    fn an_engine_without_its_model_does_not_open() {
        let dir = temp("missing");
        let model = model("qwen3-tts").unwrap();
        let places = Places {
            program: dir.join("speech"),
            models: dir.join("models"),
        };
        let error = SpeechCpp::open(model, &places).err().unwrap();
        assert_eq!(error.0, "qwen3-tts-0.6b is not downloaded");
        installed(&dir, model);
        let error = SpeechCpp::open(model, &places).err().unwrap();
        assert!(error.0.starts_with("speech.cpp is missing"));
    }

    #[test]
    fn voices_put_the_native_speakers_first() {
        let voices = voices(model("qwen3-tts").unwrap());
        let ja: Vec<_> = voices.iter().filter(|v| v.language == "ja").collect();
        assert_eq!(ja.len(), 9);
        assert_eq!(ja[0].id, "ja/ono_anna");
        let en: Vec<_> = voices.iter().filter(|v| v.language == "en").collect();
        assert_eq!(en[0].id, "en/ryan");
        assert_eq!(voices.len(), 90);
        let irodori = super::voices(model("irodori-tts").unwrap());
        assert!(irodori.iter().all(|v| v.language == "ja"));
        assert_eq!(irodori[0].id, "calm-female");
    }

    struct Fake(Vec<u8>);

    impl Fetch for Fake {
        fn fetch(
            &mut self,
            _url: &str,
            out: &mut dyn Write,
            progress: &mut dyn FnMut(u64, Option<u64>) -> bool,
        ) -> Result<(), Error> {
            for (i, chunk) in self.0.chunks(2).enumerate() {
                out.write_all(chunk).unwrap();
                if !progress(((i + 1) * 2) as u64, Some(self.0.len() as u64)) {
                    return Err(Error::new("cancelled"));
                }
            }
            Ok(())
        }
    }

    #[test]
    fn a_download_must_match_its_checksum() {
        let dir = temp("download");
        let store = Store::new(&dir);
        let body = b"not the model".to_vec();
        let mut model = *model("qwen3-tts").unwrap();
        let error = store
            .download(&model, &mut Fake(body.clone()), &mut |_, _| true)
            .unwrap_err();
        assert!(error.0.contains("does not match"));
        assert!(!store.is_installed(&model));
        assert_eq!(
            fs::read_dir(&dir).unwrap().count(),
            0,
            "nothing is left behind"
        );

        let hash: String = Sha256::digest(&body)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        model.sha256 = Box::leak(hash.into_boxed_str());
        let error = store
            .download(&model, &mut Fake(body.clone()), &mut |_, _| false)
            .unwrap_err();
        assert_eq!(error.0, "cancelled");
        store
            .download(&model, &mut Fake(body.clone()), &mut |_, _| true)
            .unwrap();
        assert!(store.is_installed(&model));
        assert_eq!(fs::read(store.file(&model)).unwrap(), body);
        store.remove(&model).unwrap();
        assert!(!store.is_installed(&model));
        store.remove(&model).unwrap();
    }

    #[test]
    fn wav_has_its_header() {
        let wav = wav(&[0, 1], 48_000);
        assert_eq!(wav.len(), 48);
        assert_eq!(&wav[8..16], b"WAVEfmt ");
        assert_eq!(u32::from_le_bytes(wav[40..44].try_into().unwrap()), 4);
    }
}
