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
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::Error;
use crate::transcribe::Transcribe;

/// The speech-to-text engines.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Engine {
    /// Apple's SpeechAnalyzer, built into macOS 26 (feature `apple-speech`).
    SpeechAnalyzer,
    /// speech.cpp's recognition models (Haas, Parakeet), run by its `speech
    /// worker` program (feature `speech-cpp`).
    SpeechCpp,
}

/// The languages a model knows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Languages {
    /// Only these codes.
    Only(&'static [&'static str]),
}

impl Languages {
    pub fn supports(&self, language: &str) -> bool {
        match self {
            Languages::Only(codes) => codes.contains(&language),
        }
    }
}

/// A hash a download must match, as lowercase hex.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Checksum {
    Sha256(&'static str),
}

/// What to download for a model.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Source {
    /// An `https` address.
    pub url: &'static str,
    /// The download is the model file itself, kept as the model's first file.
    pub checksum: Checksum,
}

/// One model on the menu.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ModelInfo {
    /// Stable, for settings: `haas-ja-v1.0`.
    pub id: &'static str,
    /// For people: `Haas ja v1.0`.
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
            Engine::SpeechCpp => None,
        }
    }
}

/// The model chosen in `language` until the owner picks another: the first
/// model on the menu to download that knows the language (Haas for Japanese,
/// Parakeet v3 for English), else the first on the menu.
pub fn default_model(language: &str) -> &'static str {
    CATALOG
        .iter()
        .find(|m| !m.is_system() && m.languages.supports(language))
        .unwrap_or(&CATALOG[0])
        .id
}

/// Every model on the menu. All of them are quick enough to read a turn again
/// and again while it is spoken, so the words show as the owner talks; a model
/// that is not (Whisper, Qwen3-ASR) is not offered. The CERs below are
/// speech.cpp's on asr-ja-bench, with the one that accepts other spellings of
/// the same words in parentheses.
pub const CATALOG: &[ModelInfo] = &[
    ModelInfo {
        id: "haas-ja-v1.0",
        name: "Haas ja v1.0",
        engine: Engine::SpeechCpp,
        languages: Languages::Only(&["ja"]),
        accuracy: 5,
        speed: 5,
        disk_mb: 656,
        download_mb: 656,
        files: &["Haas-616M-ja-v1.0-Q8_0.gguf"],
        source: Some(Source {
            // speech.cpp's GGUF conversions, at the revisions its v0.11.4 catalog names. CER 6.1 % (3.9 %).
            url: "https://huggingface.co/sakasegawa/Haas-ja-v1.0-GGUF/resolve/8cd7a68b89e6e602a8dbad980d0e048cdd998169/Haas-616M-ja-v1.0-Q8_0.gguf",
            checksum: Checksum::Sha256(
                "cd5f60b2f1c411404b83fca4a65e3ce30a26d9e951b6a346529e65f22758afeb",
            ),
        }),
        license: "Third Intelligence, Apache License 2.0; GGUF by speech.cpp",
    },
    ModelInfo {
        id: "parakeet-tdt-0.6b-v3",
        name: "Parakeet TDT 0.6B v3",
        engine: Engine::SpeechCpp,
        languages: Languages::Only(PARAKEET_V3_LANGUAGES),
        accuracy: 4,
        speed: 5,
        disk_mb: 1255,
        download_mb: 1255,
        files: &["parakeet-tdt-0.6B-v3-F16.gguf"],
        source: Some(Source {
            // WER 8.8 % on FLEURS English, in F16 as speech.cpp offers it.
            url: "https://huggingface.co/sakasegawa/parakeet-tdt-0.6b-v3-GGUF/resolve/b7ed82dbfba6e63da0ef9cf5104f5fc67da44414/parakeet-tdt-0.6B-v3-F16.gguf",
            checksum: Checksum::Sha256(
                "7b74de31ac48427934104f0d074613f8d759d7d108777c114476346789d94426",
            ),
        }),
        license: "NVIDIA, CC-BY-4.0; GGUF by speech.cpp",
    },
    ModelInfo {
        id: "haas-ja-v1.0-dialogue",
        name: "Haas ja v1.0 (dialogue)",
        engine: Engine::SpeechCpp,
        languages: Languages::Only(&["ja"]),
        accuracy: 4,
        speed: 5,
        disk_mb: 656,
        download_mb: 656,
        files: &["Haas-616M-ja-dialogue-v1.0-Q8_0.gguf"],
        source: Some(Source {
            // CER 6.7 % (4.5 %); writes backchannels and numbers better, and nothing for noise alone.
            url: "https://huggingface.co/sakasegawa/Haas-ja-v1.0-dialogue-GGUF/resolve/9bae5028027c100f1541400de0d6c5c0ed30d2e5/Haas-616M-ja-dialogue-v1.0-Q8_0.gguf",
            checksum: Checksum::Sha256(
                "6869ab9ecabf62709041282ddf4602531e16462f5377bb9ece1f5e01de4a0cdf",
            ),
        }),
        license: "Third Intelligence's model fine-tuned for voice dialogue by DeNA, Apache License 2.0; GGUF by speech.cpp",
    },
    ModelInfo {
        id: "parakeet-tdt_ctc-0.6b-ja-dialogue",
        name: "Parakeet TDT-CTC 0.6B ja (dialogue)",
        engine: Engine::SpeechCpp,
        languages: Languages::Only(&["ja"]),
        accuracy: 4,
        speed: 5,
        disk_mb: 661,
        download_mb: 661,
        files: &["parakeet-tdt_ctc-0.6B-ja-dialogue-Q8_0.gguf"],
        source: Some(Source {
            // CER 6.6 % (3.9 %).
            url: "https://huggingface.co/sakasegawa/parakeet-tdt_ctc-0.6b-ja-dialogue-GGUF/resolve/e61a8410766c464040e5c03bdafa75e39f885548/parakeet-tdt_ctc-0.6B-ja-dialogue-Q8_0.gguf",
            checksum: Checksum::Sha256(
                "d0239343a9148010e54e55e24b703395a356a06d50980494b3f2d15ac26d3ab3",
            ),
        }),
        license: "NVIDIA's model fine-tuned for voice dialogue by DeNA, CC-BY-4.0; GGUF by speech.cpp",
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

/// The languages Parakeet TDT 0.6B v3 knows (those of its model card).
pub const PARAKEET_V3_LANGUAGES: &[&str] = &[
    "bg", "cs", "da", "de", "el", "en", "es", "et", "fi", "fr", "hr", "hu", "it", "lt", "lv", "mt",
    "nl", "pl", "pt", "ro", "ru", "sk", "sl", "sv", "uk",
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
        let download = partial.join(info.files[0]);
        let file = File::create(&download).map_err(|e| io_error("create", &download, e))?;
        let mut out = Hashing::new(source.checksum, file);
        fetch.fetch(source.url, &mut out, &mut |bytes, total| {
            progress(Progress { bytes, total })
        })?;
        let (file, hash) = out.finish();
        file.sync_all()
            .map_err(|e| io_error("write", &download, e))?;
        let Checksum::Sha256(expected) = source.checksum;
        if hash != expected {
            return Err(Error(format!(
                "the download of {} does not match its checksum",
                info.name
            )));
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
    /// built in (features `apple-speech`, `speech-cpp`).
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
    /// speech.cpp's `speech` program, which runs its models.
    pub speech_program: Option<PathBuf>,
}

/// Writes through and hashes what it writes.
struct Hashing<W> {
    inner: W,
    hasher: Hasher,
}

enum Hasher {
    Sha256(Sha256),
}

impl<W: Write> Hashing<W> {
    fn new(checksum: Checksum, inner: W) -> Self {
        let hasher = match checksum {
            Checksum::Sha256(_) => Hasher::Sha256(Sha256::new()),
        };
        Self { inner, hasher }
    }

    fn finish(self) -> (W, String) {
        let hash = match self.hasher {
            Hasher::Sha256(h) => hex(&h.finalize()),
        };
        (self.inner, hash)
    }
}

impl<W: Write> Write for Hashing<W> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let n = self.inner.write(buf)?;
        match &mut self.hasher {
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
        for m in CATALOG {
            assert!((1..=5).contains(&m.accuracy) && (1..=5).contains(&m.speed));
            let Some(source) = m.source else {
                assert!(m.files.is_empty() && m.download_mb == 0, "{}", m.id);
                continue;
            };
            assert!(!m.files.is_empty(), "{}", m.id);
            assert!(source.url.starts_with("https://"), "{}", m.id);
            let hash = match source.checksum {
                Checksum::Sha256(h) => {
                    assert_eq!(h.len(), 64);
                    h
                }
            };
            assert!(
                hash.chars()
                    .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
            );
        }
        let ids: Vec<&str> = CATALOG.iter().map(|m| m.id).collect();
        assert!(ids.iter().enumerate().all(|(i, id)| !ids[..i].contains(id)));
        let ja = ModelInfo::get("haas-ja-v1.0").unwrap();
        assert!(ja.languages.supports("ja") && !ja.languages.supports("en"));
    }

    #[test]
    fn the_default_follows_the_language() {
        assert_eq!(default_model("ja"), "haas-ja-v1.0");
        assert_eq!(default_model("en"), "parakeet-tdt-0.6b-v3");
        assert_eq!(default_model("xx"), CATALOG[0].id);
        for language in ["ja", "en"] {
            let info = ModelInfo::get(default_model(language)).unwrap();
            assert!(info.languages.supports(language) && !info.is_system());
        }
    }

    #[test]
    fn a_wrong_download_leaves_nothing() {
        let store = ModelStore::new(temp("wrong"));
        let mut fetch = Fake {
            body: b"not the model".to_vec(),
            urls: vec![],
        };
        let err = store
            .download("haas-ja-v1.0", &mut fetch, &mut |_| true)
            .unwrap_err();
        assert!(err.0.contains("checksum"), "{err}");
        assert!(!store.is_installed("haas-ja-v1.0"));
        assert_eq!(fs::read_dir(store.dir()).unwrap().count(), 0);
        assert_eq!(
            fetch.urls,
            [
                "https://huggingface.co/sakasegawa/Haas-ja-v1.0-GGUF/resolve/8cd7a68b89e6e602a8dbad980d0e048cdd998169/Haas-616M-ja-v1.0-Q8_0.gguf"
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
            .download("haas-ja-v1.0-dialogue", &mut fetch, &mut |p| {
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
            .open("haas-ja-v1.0", "ja", &OpenOptions::default())
            .err()
            .unwrap();
        assert!(err.0.contains("not downloaded"), "{err}");
        let err = store
            .open("haas-ja-v1.0-dialogue", "en", &OpenOptions::default())
            .err()
            .unwrap();
        assert!(err.0.contains("does not know"), "{err}");
        assert!(
            store
                .list()
                .iter()
                .all(|s| !s.installed || s.info.is_system())
        );
        store.remove("haas-ja-v1.0-dialogue").unwrap();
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
