//! The transcription models the owner can choose from: a list, downloads,
//! and opening the chosen one.
//!
//! The list is fixed in the crate ([`CATALOG`]), like a curated menu: each
//! model says its engine, the languages it knows, how accurate and fast it is
//! (one to five stars) and how much disk it takes. A [`ModelStore`] keeps the
//! downloaded ones in one folder. Downloads go through [`Fetch`], which the app
//! supplies (it owns the network); the store checks every file against the
//! checksum written here before it counts the model as installed, so a
//! half-finished or altered download is never used.
//!
//! Which model is chosen, and the language, are the owner's settings and are
//! kept by the app; [`ModelStore::open`] loads the chosen model in that language.

use std::fs::{self, File};
use std::io::{self, BufReader, Write};
use std::path::{Path, PathBuf};

use sha1::Sha1;
use sha2::{Digest, Sha256};

use crate::Error;
use crate::transcribe::Transcribe;

/// The speech-to-text engines.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Engine {
    /// whisper.cpp (feature `whisper`, Metal with `metal`).
    Whisper,
    /// SenseVoice Small on ONNX Runtime (feature `onnx`).
    SenseVoice,
    /// Apple's SpeechAnalyzer, built into macOS 26 (feature `apple-speech`).
    SpeechAnalyzer,
    /// speech.cpp's recognition models, run by its `speech worker` program
    /// (feature `speech-cpp`).
    SpeechCpp,
}

/// The languages a model knows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Languages {
    /// Every language the engine knows (Whisper: about a hundred).
    Many,
    /// Only these codes.
    Only(&'static [&'static str]),
}

impl Languages {
    pub fn supports(&self, language: &str) -> bool {
        match self {
            Languages::Many => true,
            Languages::Only(codes) => codes.contains(&language),
        }
    }
}

/// A hash a download must match, as lowercase hex.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Checksum {
    Sha1(&'static str),
    Sha256(&'static str),
}

/// A file inside a downloaded archive that the model needs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Member {
    /// Its path inside the archive.
    pub path: &'static str,
    /// The name it is kept under in the model's folder.
    pub save_as: &'static str,
    /// SHA-256 of the file, as lowercase hex.
    pub sha256: &'static str,
}

/// What to download for a model.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Source {
    /// An `https` address.
    pub url: &'static str,
    pub checksum: Checksum,
    /// Empty: the download is the model file itself, kept as the model's
    /// first file. Otherwise a `.tar.bz2` holding these files.
    pub members: &'static [Member],
}

/// One model on the menu.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ModelInfo {
    /// Stable, for settings: `whisper-large-v3-turbo`.
    pub id: &'static str,
    /// For people: `Whisper Large v3 Turbo`.
    pub name: &'static str,
    pub engine: Engine,
    pub languages: Languages,
    /// One to five stars.
    pub accuracy: u8,
    /// One to five stars.
    pub speed: u8,
    /// About how much disk it takes once installed, in MB.
    pub disk_mb: u32,
    /// About how much is downloaded, in MB.
    pub download_mb: u32,
    /// The files in the model's folder; the first is the one the engine loads.
    /// None for a model built into the system.
    pub files: &'static [&'static str],
    /// What to download; `None` for a model built into the system, which is
    /// ready whenever the system can run it ([`ModelInfo::is_system`]).
    pub source: Option<Source>,
    /// Who made it and under what license.
    pub license: &'static str,
}

impl ModelInfo {
    pub fn get(id: &str) -> Option<&'static ModelInfo> {
        CATALOG.iter().find(|m| m.id == id)
    }

    /// Built into the system: nothing to download or remove.
    pub fn is_system(&self) -> bool {
        self.source.is_none()
    }

    /// For a system model: why it cannot run here, if it cannot.
    pub fn unavailable(&self) -> Option<crate::speech_analyzer::Unavailable> {
        match self.engine {
            Engine::SpeechAnalyzer => crate::speech_analyzer::status().err(),
            Engine::Whisper | Engine::SenseVoice | Engine::SpeechCpp => None,
        }
    }
}

/// The model chosen until the owner picks another.
pub const DEFAULT_MODEL: &str = "whisper-large-v3-turbo";

/// Every model on the menu, the default first.
pub const CATALOG: &[ModelInfo] = &[
    ModelInfo {
        id: "whisper-large-v3-turbo",
        name: "Whisper Large v3 Turbo",
        engine: Engine::Whisper,
        languages: Languages::Many,
        accuracy: 4,
        speed: 3,
        disk_mb: 1600,
        download_mb: 1600,
        files: &["ggml-large-v3-turbo.bin"],
        source: Some(Source {
            url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin",
            // From whisper.cpp's models/README.md.
            checksum: Checksum::Sha1("4af2b29d7ec73d781377bfd1758ca957a807e941"),
            members: &[],
        }),
        license: "OpenAI Whisper, MIT",
    },
    ModelInfo {
        id: "whisper-large-v3-turbo-q5_0",
        name: "Whisper Large v3 Turbo (small)",
        engine: Engine::Whisper,
        languages: Languages::Many,
        accuracy: 4,
        speed: 4,
        disk_mb: 574,
        download_mb: 574,
        files: &["ggml-large-v3-turbo-q5_0.bin"],
        source: Some(Source {
            url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin",
            checksum: Checksum::Sha1("e050f7970618a659205450ad97eb95a18d69c9ee"),
            members: &[],
        }),
        license: "OpenAI Whisper, MIT",
    },
    ModelInfo {
        id: "sense-voice-small",
        name: "SenseVoice Small",
        engine: Engine::SenseVoice,
        languages: Languages::Only(crate::SENSE_VOICE_LANGUAGES),
        accuracy: 3,
        speed: 5,
        disk_mb: 240,
        // The archive also holds the full-precision model, which is not kept.
        download_mb: 1050,
        files: &["model.int8.onnx", "tokens.txt"],
        source: Some(Source {
            url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17.tar.bz2",
            checksum: Checksum::Sha256(
                "f6b2a72ebcb1ac7a764d4cfccd886e6bcb2a95c4657c2199d0ba95ed4b9ea71a",
            ),
            members: &[
                Member {
                    path: "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/model.int8.onnx",
                    save_as: "model.int8.onnx",
                    sha256: "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51",
                },
                Member {
                    path: "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/tokens.txt",
                    save_as: "tokens.txt",
                    sha256: "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc",
                },
            ],
        }),
        license: "FunAudioLLM SenseVoice (model license), ONNX export by sherpa-onnx",
    },
    ModelInfo {
        id: "qwen3-asr-0.6b",
        name: "Qwen3-ASR 0.6B",
        engine: Engine::SpeechCpp,
        languages: Languages::Only(QWEN3_ASR_LANGUAGES),
        accuracy: 4,
        speed: 5,
        disk_mb: 842,
        download_mb: 842,
        files: &["Qwen3-ASR-0.6B-Q8_0.gguf"],
        source: Some(Source {
            // speech.cpp's GGUF conversion, at the revision its v0.11.4 catalog names.
            url: "https://huggingface.co/sakasegawa/Qwen3-ASR-0.6B-GGUF/resolve/e6744a19008a6296a361d58868077101e85d210b/Qwen3-ASR-0.6B-Q8_0.gguf",
            checksum: Checksum::Sha256(
                "416e10c15b4a3d9002bd337d18fc450233fdf68502b6e10d1379d2789838afd0",
            ),
            members: &[],
        }),
        license: "Qwen3-ASR by Qwen, Apache-2.0; GGUF by speech.cpp",
    },
    ModelInfo {
        id: "qwen3-asr-1.7b",
        name: "Qwen3-ASR 1.7B",
        engine: Engine::SpeechCpp,
        languages: Languages::Only(QWEN3_ASR_LANGUAGES),
        accuracy: 5,
        speed: 4,
        disk_mb: 2176,
        download_mb: 2176,
        files: &["Qwen3-ASR-1.7B-Q8_0.gguf"],
        source: Some(Source {
            url: "https://huggingface.co/sakasegawa/Qwen3-ASR-1.7B-GGUF/resolve/0403ffb5f8dd48f1e8b8dfc21544a9f4ae98dee5/Qwen3-ASR-1.7B-Q8_0.gguf",
            checksum: Checksum::Sha256(
                "5f219b78a1d9c3b9e97da27708b36f8a0bc1bfc1650b541c0a6dbaf87c9a62d0",
            ),
            members: &[],
        }),
        license: "Qwen3-ASR by Qwen, Apache-2.0; GGUF by speech.cpp",
    },
    ModelInfo {
        id: "nemotron-3.5-asr-streaming-0.6b-ja-dialogue",
        name: "Nemotron 3.5 ASR Streaming (Japanese dialogue)",
        engine: Engine::SpeechCpp,
        languages: Languages::Only(&["ja"]),
        accuracy: 3,
        speed: 5,
        disk_mb: 681,
        download_mb: 681,
        files: &["nemotron-3.5-asr-streaming-0.6B-ja-dialogue-Q8_0.gguf"],
        source: Some(Source {
            url: "https://huggingface.co/sakasegawa/nemotron-3.5-asr-streaming-0.6b-ja-dialogue-GGUF/resolve/d6290581d8269e623e10b8a7273016c4bc9e0dd7/nemotron-3.5-asr-streaming-0.6B-ja-dialogue-Q8_0.gguf",
            checksum: Checksum::Sha256(
                "af6c77031f1ae5d8e46a931bf5b5df1c6cf933a514316d55e40e10d3ec10c587",
            ),
            members: &[],
        }),
        license: "NVIDIA Nemotron 3.5 ASR Streaming, Japanese dialogue fine-tune by DeNA, OpenMDW License Agreement 1.1; GGUF by speech.cpp",
    },
    ModelInfo {
        id: "apple-speech-analyzer",
        name: "Apple SpeechAnalyzer",
        engine: Engine::SpeechAnalyzer,
        languages: Languages::Only(crate::speech_analyzer::LANGUAGES),
        accuracy: 3,
        speed: 5,
        // macOS keeps the language assets itself.
        disk_mb: 0,
        download_mb: 0,
        files: &[],
        source: None,
        license: "Apple, part of macOS",
    },
];

/// The languages Qwen3-ASR knows (it also knows 22 Chinese dialects, which
/// are not offered).
pub const QWEN3_ASR_LANGUAGES: &[&str] = &[
    "ar", "cs", "da", "de", "el", "en", "es", "fa", "fi", "fil", "fr", "hi", "hu", "id", "it",
    "ja", "ko", "mk", "ms", "nl", "pl", "pt", "ro", "ru", "sv", "th", "tr", "vi", "yue", "zh",
];

/// Downloads a URL for the store. The app implements it with its own HTTP
/// client.
pub trait Fetch {
    /// Writes the body of `url` into `out`, calling `progress(bytes so far,
    /// total if known)` as it goes. When `progress` returns `false`, stops and
    /// returns an error.
    fn fetch(
        &mut self,
        url: &str,
        out: &mut dyn Write,
        progress: &mut dyn FnMut(u64, Option<u64>) -> bool,
    ) -> Result<(), Error>;
}

/// How a download is going.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Progress {
    pub bytes: u64,
    pub total: Option<u64>,
}

impl Progress {
    /// 0 to 1, when the total is known.
    pub fn fraction(&self) -> Option<f64> {
        self.total
            .filter(|&t| t > 0)
            .map(|t| (self.bytes as f64 / t as f64).min(1.0))
    }
}

/// One model on the menu and whether it is on disk.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ModelStatus {
    pub info: &'static ModelInfo,
    pub installed: bool,
}

/// The folder of downloaded models: one folder per model, named by its id.
#[derive(Debug, Clone)]
pub struct ModelStore {
    dir: PathBuf,
}

/// Written last into a model's folder: the model is complete.
const COMPLETE: &str = ".complete";

fn io_error(what: &str, path: &Path, e: io::Error) -> Error {
    Error(format!("cannot {what} {}: {e}", path.display()))
}

impl ModelStore {
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Self { dir: dir.into() }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// Every model on the menu, with whether it is installed.
    pub fn list(&self) -> Vec<ModelStatus> {
        CATALOG
            .iter()
            .map(|info| ModelStatus {
                info,
                installed: self.is_installed(info.id),
            })
            .collect()
    }

    /// Downloaded and complete; for a system model, whether the system can
    /// run it.
    pub fn is_installed(&self, id: &str) -> bool {
        match ModelInfo::get(id) {
            Some(info) if info.is_system() => info.unavailable().is_none(),
            Some(_) => self.folder(id).is_some_and(|f| f.join(COMPLETE).is_file()),
            None => false,
        }
    }

    /// The model's folder, installed or not, for a known id.
    pub fn folder(&self, id: &str) -> Option<PathBuf> {
        ModelInfo::get(id).map(|m| self.dir.join(m.id))
    }

    /// The file the engine loads, when the model is installed.
    pub fn model_file(&self, id: &str) -> Option<PathBuf> {
        let info = ModelInfo::get(id).filter(|m| !m.is_system())?;
        self.is_installed(id)
            .then(|| self.dir.join(info.id).join(info.files[0]))
    }

    /// Downloads and checks a model. `progress` is told how it goes and can
    /// cancel by returning `false`. Nothing is left behind when it fails.
    pub fn download(
        &self,
        id: &str,
        fetch: &mut dyn Fetch,
        progress: &mut dyn FnMut(Progress) -> bool,
    ) -> Result<(), Error> {
        let info = ModelInfo::get(id).ok_or_else(|| Error(format!("no model {id:?}")))?;
        if info.is_system() {
            return Err(Error(format!(
                "{} is built into the system; there is nothing to download",
                info.name
            )));
        }
        if self.is_installed(id) {
            return Ok(());
        }
        self.download_model(info, fetch, progress)
    }

    fn download_model(
        &self,
        info: &ModelInfo,
        fetch: &mut dyn Fetch,
        progress: &mut dyn FnMut(Progress) -> bool,
    ) -> Result<(), Error> {
        let Some(source) = info.source else {
            return Err(Error(format!("{} has nothing to download", info.name)));
        };
        if !source.url.starts_with("https://") {
            return Err(Error(format!("{} is not https", source.url)));
        }
        fs::create_dir_all(&self.dir).map_err(|e| io_error("create", &self.dir, e))?;
        let partial = self.dir.join(format!(".{}.partial", info.id));
        let _ = fs::remove_dir_all(&partial);
        fs::create_dir_all(&partial).map_err(|e| io_error("create", &partial, e))?;
        let result = self.download_into(info, &partial, fetch, progress);
        if result.is_err() {
            let _ = fs::remove_dir_all(&partial);
        }
        result
    }

    fn download_into(
        &self,
        info: &ModelInfo,
        partial: &Path,
        fetch: &mut dyn Fetch,
        progress: &mut dyn FnMut(Progress) -> bool,
    ) -> Result<(), Error> {
        let source = info.source.expect("checked in download_model");
        let download = partial.join(if source.members.is_empty() {
            info.files[0]
        } else {
            "download.tar.bz2"
        });
        let file = File::create(&download).map_err(|e| io_error("create", &download, e))?;
        let mut out = Hashing::new(source.checksum, file);
        fetch.fetch(source.url, &mut out, &mut |bytes, total| {
            progress(Progress { bytes, total })
        })?;
        let (file, hash) = out.finish();
        file.sync_all()
            .map_err(|e| io_error("write", &download, e))?;
        let expected = match source.checksum {
            Checksum::Sha1(h) | Checksum::Sha256(h) => h,
        };
        if hash != expected {
            return Err(Error(format!(
                "the download of {} does not match its checksum",
                info.name
            )));
        }

        if !source.members.is_empty() {
            unpack(&download, partial, source.members)?;
            fs::remove_file(&download).map_err(|e| io_error("remove", &download, e))?;
        }
        for name in info.files {
            if !partial.join(name).is_file() {
                return Err(Error(format!("{} is missing {name}", info.name)));
            }
        }
        fs::write(partial.join(COMPLETE), expected).map_err(|e| io_error("write", partial, e))?;
        let folder = self.dir.join(info.id);
        let _ = fs::remove_dir_all(&folder);
        fs::rename(partial, &folder).map_err(|e| io_error("move", partial, e))
    }

    /// Removes a downloaded model. A system model has nothing to remove.
    pub fn remove(&self, id: &str) -> Result<(), Error> {
        let folder = self
            .folder(id)
            .ok_or_else(|| Error(format!("no model {id:?}")))?;
        match fs::remove_dir_all(&folder) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(io_error("remove", &folder, e)),
        }
    }

    /// Loads an installed model to transcribe `language`. The engine must be
    /// built in (features `whisper`, `onnx`, `apple-speech`, `speech-cpp`), and for
    /// SenseVoice ONNX Runtime must be loaded ([`crate::onnx::load_runtime`]).
    /// SpeechAnalyzer may first download the language's assets through macOS.
    pub fn open(
        &self,
        id: &str,
        language: &str,
        options: &OpenOptions,
    ) -> Result<Box<dyn Transcribe>, Error> {
        let info = ModelInfo::get(id).ok_or_else(|| Error(format!("no model {id:?}")))?;
        if !info.languages.supports(language) {
            return Err(Error(format!(
                "{} does not know the language {language:?}",
                info.name
            )));
        }
        if info.engine == Engine::SpeechAnalyzer {
            return Ok(Box::new(crate::speech_analyzer::SpeechAnalyzer::open(
                language,
            )?));
        }
        let file = self
            .model_file(id)
            .ok_or_else(|| Error(format!("{} is not downloaded", info.name)))?;
        let _ = (&file, options);
        match info.engine {
            #[cfg(feature = "whisper")]
            Engine::Whisper => {
                let whisper = crate::whisper::TranscriberOptions {
                    gpu: options.gpu,
                    language: language.into(),
                    ..Default::default()
                };
                Ok(Box::new(crate::whisper::Transcriber::new(file, whisper)?))
            }
            #[cfg(feature = "onnx")]
            Engine::SenseVoice => {
                let tokens = file.with_file_name(info.files[1]);
                Ok(Box::new(crate::sense_voice::SenseVoice::new(
                    file,
                    tokens,
                    language,
                    options.provider,
                )?))
            }
            #[cfg(feature = "speech-cpp")]
            Engine::SpeechCpp => {
                let program = options.speech_program.as_deref().ok_or_else(|| {
                    Error(format!("{} needs speech.cpp, which is missing", info.name))
                })?;
                Ok(Box::new(crate::speech_cpp::SpeechCpp::new(
                    program, &file, language,
                )?))
            }
            #[allow(unreachable_patterns)]
            engine => Err(Error(format!("{engine:?} is not built into this app"))),
        }
    }
}

/// How to run a model once it is opened.
#[derive(Debug, Clone, Default)]
pub struct OpenOptions {
    /// Whisper on the GPU (Metal).
    pub gpu: bool,
    /// Where ONNX models run.
    #[cfg(feature = "onnx")]
    pub provider: crate::onnx::Provider,
    /// speech.cpp's `speech` program, which runs its models.
    pub speech_program: Option<PathBuf>,
}

/// Writes through and hashes what it writes.
struct Hashing<W> {
    inner: W,
    hasher: Hasher,
}

enum Hasher {
    Sha1(Sha1),
    Sha256(Sha256),
}

impl<W: Write> Hashing<W> {
    fn new(checksum: Checksum, inner: W) -> Self {
        let hasher = match checksum {
            Checksum::Sha1(_) => Hasher::Sha1(Sha1::new()),
            Checksum::Sha256(_) => Hasher::Sha256(Sha256::new()),
        };
        Self { inner, hasher }
    }

    fn finish(self) -> (W, String) {
        let hash = match self.hasher {
            Hasher::Sha1(h) => hex(&h.finalize()),
            Hasher::Sha256(h) => hex(&h.finalize()),
        };
        (self.inner, hash)
    }
}

impl<W: Write> Write for Hashing<W> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let n = self.inner.write(buf)?;
        match &mut self.hasher {
            Hasher::Sha1(h) => h.update(&buf[..n]),
            Hasher::Sha256(h) => h.update(&buf[..n]),
        }
        Ok(n)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Takes `members` out of a `.tar.bz2`, checking each, and nothing else.
fn unpack(archive: &Path, into: &Path, members: &[Member]) -> Result<(), Error> {
    let file = File::open(archive).map_err(|e| io_error("open", archive, e))?;
    let mut tar = tar::Archive::new(bzip2::read::BzDecoder::new(BufReader::new(file)));
    let mut found = vec![false; members.len()];
    let entries = tar.entries().map_err(|e| io_error("read", archive, e))?;
    for entry in entries {
        let mut entry = entry.map_err(|e| io_error("read", archive, e))?;
        let path = entry
            .path()
            .map_err(|e| io_error("read", archive, e))?
            .to_string_lossy()
            .into_owned();
        let Some(i) = members.iter().position(|m| m.path == path) else {
            continue;
        };
        let member = members[i];
        let target = into.join(member.save_as);
        let file = File::create(&target).map_err(|e| io_error("create", &target, e))?;
        let mut out = Hashing::new(Checksum::Sha256(member.sha256), file);
        io::copy(&mut entry, &mut out).map_err(|e| io_error("unpack", &target, e))?;
        let (_, hash) = out.finish();
        if hash != member.sha256 {
            return Err(Error(format!(
                "{} in the download does not match its checksum",
                member.save_as
            )));
        }
        found[i] = true;
    }
    match members.iter().zip(&found).find(|(_, f)| !**f) {
        Some((m, _)) => Err(Error(format!("the download has no {}", m.path))),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Serves fixed bytes for any URL, in pieces.
    struct Fake {
        body: Vec<u8>,
        urls: Vec<String>,
    }

    impl Fetch for Fake {
        fn fetch(
            &mut self,
            url: &str,
            out: &mut dyn Write,
            progress: &mut dyn FnMut(u64, Option<u64>) -> bool,
        ) -> Result<(), Error> {
            self.urls.push(url.into());
            let total = self.body.len() as u64;
            let mut done = 0;
            for piece in self.body.chunks(4) {
                out.write_all(piece).map_err(|e| Error(e.to_string()))?;
                done += piece.len() as u64;
                if !progress(done, Some(total)) {
                    return Err(Error::new("cancelled"));
                }
            }
            Ok(())
        }
    }

    fn temp(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("hearing-models-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn the_catalog_is_well_formed() {
        assert!(ModelInfo::get(DEFAULT_MODEL).is_some());
        assert_eq!(CATALOG[0].id, DEFAULT_MODEL);
        for m in CATALOG {
            assert!((1..=5).contains(&m.accuracy) && (1..=5).contains(&m.speed));
            let Some(source) = m.source else {
                assert!(m.files.is_empty() && m.download_mb == 0, "{}", m.id);
                continue;
            };
            assert!(!m.files.is_empty(), "{}", m.id);
            assert!(source.url.starts_with("https://"), "{}", m.id);
            let hash = match source.checksum {
                Checksum::Sha1(h) => {
                    assert_eq!(h.len(), 40);
                    h
                }
                Checksum::Sha256(h) => {
                    assert_eq!(h.len(), 64);
                    h
                }
            };
            assert!(
                hash.chars()
                    .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
            );
            for member in source.members {
                assert!(m.files.contains(&member.save_as));
            }
        }
        assert!(
            ModelInfo::get("sense-voice-small")
                .unwrap()
                .languages
                .supports("ja")
        );
        assert!(
            !ModelInfo::get("sense-voice-small")
                .unwrap()
                .languages
                .supports("fr")
        );
    }

    #[test]
    fn a_wrong_download_leaves_nothing() {
        let store = ModelStore::new(temp("wrong"));
        let mut fetch = Fake {
            body: b"not the model".to_vec(),
            urls: vec![],
        };
        let err = store
            .download("whisper-large-v3-turbo-q5_0", &mut fetch, &mut |_| true)
            .unwrap_err();
        assert!(err.0.contains("checksum"), "{err}");
        assert!(!store.is_installed("whisper-large-v3-turbo-q5_0"));
        assert_eq!(fs::read_dir(store.dir()).unwrap().count(), 0);
        assert_eq!(
            fetch.urls,
            [
                "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin"
            ]
        );
    }

    #[test]
    fn a_download_can_be_cancelled() {
        let store = ModelStore::new(temp("cancel"));
        let mut fetch = Fake {
            body: vec![0; 64],
            urls: vec![],
        };
        let mut seen = vec![];
        let err = store
            .download("sense-voice-small", &mut fetch, &mut |p| {
                seen.push(p.fraction().unwrap());
                seen.len() < 3
            })
            .unwrap_err();
        assert_eq!(err.0, "cancelled");
        assert_eq!(seen, [4.0 / 64.0, 8.0 / 64.0, 12.0 / 64.0]);
        assert_eq!(fs::read_dir(store.dir()).unwrap().count(), 0);
    }

    #[test]
    fn unknown_and_missing_models_are_refused() {
        let store = ModelStore::new(temp("missing"));
        assert!(store.open("nope", "en", &OpenOptions::default()).is_err());
        let err = store
            .open("whisper-large-v3-turbo", "en", &OpenOptions::default())
            .err()
            .unwrap();
        assert!(err.0.contains("not downloaded"), "{err}");
        let err = store
            .open("sense-voice-small", "fr", &OpenOptions::default())
            .err()
            .unwrap();
        assert!(err.0.contains("does not know"), "{err}");
        assert!(
            store
                .list()
                .iter()
                .all(|s| !s.installed || s.info.is_system())
        );
        store.remove("sense-voice-small").unwrap();
    }

    #[test]
    fn a_system_model_has_nothing_to_download() {
        let store = ModelStore::new(temp("system"));
        let info = ModelInfo::get("apple-speech-analyzer").unwrap();
        assert!(info.is_system());
        assert_eq!(store.is_installed(info.id), info.unavailable().is_none());
        assert_eq!(store.model_file(info.id), None);
        let mut fetch = Fake {
            body: vec![],
            urls: vec![],
        };
        let err = store
            .download(info.id, &mut fetch, &mut |_| true)
            .unwrap_err();
        assert!(err.0.contains("nothing to download"), "{err}");
        assert!(fetch.urls.is_empty());
        store.remove(info.id).unwrap();
        if let Some(why) = info.unavailable() {
            assert!(
                store.open(info.id, "ja", &OpenOptions::default()).is_err(),
                "{why:?}"
            );
        }
        assert!(store.open(info.id, "fr", &OpenOptions::default()).is_err());
    }

    fn sha256(bytes: &[u8]) -> String {
        hex(&Sha256::digest(bytes))
    }

    #[test]
    fn an_archive_download_keeps_only_its_files() {
        let model = b"weights".to_vec();
        let tokens = b"<blk> 0\n".to_vec();
        let mut tar = tar::Builder::new(Vec::new());
        for (name, body) in [
            ("m/model.onnx", &model),
            ("m/big.onnx", &model),
            ("m/tokens.txt", &tokens),
        ] {
            let mut header = tar::Header::new_gnu();
            header.set_size(body.len() as u64);
            header.set_mode(0o644);
            header.set_cksum();
            tar.append_data(&mut header, name, &body[..]).unwrap();
        }
        let tar = tar.into_inner().unwrap();
        let mut bz = bzip2::write::BzEncoder::new(Vec::new(), bzip2::Compression::fast());
        bz.write_all(&tar).unwrap();
        let archive = bz.finish().unwrap();

        let archive_hash: &'static str = Box::leak(sha256(&archive).into_boxed_str());
        let model_hash: &'static str = Box::leak(sha256(&model).into_boxed_str());
        let tokens_hash: &'static str = Box::leak(sha256(&tokens).into_boxed_str());
        let members: &'static [Member] = Box::leak(Box::new([
            Member {
                path: "m/model.onnx",
                save_as: "model.onnx",
                sha256: model_hash,
            },
            Member {
                path: "m/tokens.txt",
                save_as: "tokens.txt",
                sha256: tokens_hash,
            },
        ]));
        let info = ModelInfo {
            id: "test-model",
            files: &["model.onnx", "tokens.txt"],
            source: Some(Source {
                url: "https://example.invalid/m.tar.bz2",
                checksum: Checksum::Sha256(archive_hash),
                members,
            }),
            ..*ModelInfo::get("sense-voice-small").unwrap()
        };
        let store = ModelStore::new(temp("archive"));
        let mut fetch = Fake {
            body: archive,
            urls: vec![],
        };
        store
            .download_model(&info, &mut fetch, &mut |_| true)
            .unwrap();

        let folder = store.dir().join("test-model");
        let mut names: Vec<String> = fs::read_dir(&folder)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        assert_eq!(names, [".complete", "model.onnx", "tokens.txt"]);
        assert_eq!(fs::read(folder.join("model.onnx")).unwrap(), model);
        // Nothing else was left in the store.
        assert_eq!(fs::read_dir(store.dir()).unwrap().count(), 1);
    }

    #[test]
    fn hashes_are_hex() {
        let mut h = Hashing::new(Checksum::Sha256(""), Vec::new());
        h.write_all(b"abc").unwrap();
        let (bytes, hash) = h.finish();
        assert_eq!(bytes, b"abc");
        assert_eq!(
            hash,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }
}
