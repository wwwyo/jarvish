use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::Error;
use crate::transcribe::Transcribe;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Engine {
    SpeechAnalyzer,
    SpeechCpp,
    FluidAudio,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Languages {
    Only(&'static [&'static str]),
}

impl Languages {
    pub fn supports(&self, language: &str) -> bool {
        match self {
            Languages::Only(codes) => codes.contains(&language),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ModelFile {
    pub path: &'static str,
    pub url: &'static str,
    pub sha256: &'static str,
    pub bytes: u64,
}

macro_rules! hugging_face {
    ($repo:literal @ $revision:literal / $folder:literal, [$(($path:literal, $sha256:literal, $bytes:literal)),+ $(,)?]) => {
        &[$(ModelFile {
            path: $path,
            url: concat!("https://huggingface.co/", $repo, "/resolve/", $revision, "/", $folder, $path),
            sha256: $sha256,
            bytes: $bytes,
        }),+]
    };
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ModelInfo {
    pub id: &'static str,
    pub name: &'static str,
    pub engine: Engine,
    pub languages: Languages,
    pub accuracy: u8,
    pub speed: u8,
    pub disk_mb: u32,
    pub download_mb: u32,
    pub files: &'static [ModelFile],
    pub license: &'static str,
}

impl ModelInfo {
    pub fn get(id: &str) -> Option<&'static ModelInfo> {
        CATALOG.iter().find(|m| m.id == id)
    }

    pub fn is_system(&self) -> bool {
        self.files.is_empty()
    }

    pub fn unavailable(&self) -> Option<crate::speech_analyzer::Unavailable> {
        match self.engine {
            Engine::SpeechAnalyzer => crate::speech_analyzer::status().err(),
            Engine::SpeechCpp | Engine::FluidAudio => None,
        }
    }
}

pub fn default_model(language: &str) -> &'static str {
    CATALOG
        .iter()
        .find(|m| !m.is_system() && m.languages.supports(language))
        .unwrap_or(&CATALOG[0])
        .id
}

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
        files: hugging_face!(
            "sakasegawa/Haas-ja-v1.0-GGUF" @ "8cd7a68b89e6e602a8dbad980d0e048cdd998169" / "",
            [(
                "Haas-616M-ja-v1.0-Q8_0.gguf",
                "cd5f60b2f1c411404b83fca4a65e3ce30a26d9e951b6a346529e65f22758afeb",
                656_381_472
            )]
        ),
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
        files: hugging_face!(
            "sakasegawa/parakeet-tdt-0.6b-v3-GGUF" @ "b7ed82dbfba6e63da0ef9cf5104f5fc67da44414" / "",
            [(
                "parakeet-tdt-0.6B-v3-F16.gguf",
                "7b74de31ac48427934104f0d074613f8d759d7d108777c114476346789d94426",
                1_255_370_688
            )]
        ),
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
        files: hugging_face!(
            "sakasegawa/Haas-ja-v1.0-dialogue-GGUF" @ "9bae5028027c100f1541400de0d6c5c0ed30d2e5" / "",
            [(
                "Haas-616M-ja-dialogue-v1.0-Q8_0.gguf",
                "6869ab9ecabf62709041282ddf4602531e16462f5377bb9ece1f5e01de4a0cdf",
                656_381_472
            )]
        ),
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
        files: hugging_face!(
            "sakasegawa/parakeet-tdt_ctc-0.6b-ja-dialogue-GGUF" @ "e61a8410766c464040e5c03bdafa75e39f885548" / "",
            [(
                "parakeet-tdt_ctc-0.6B-ja-dialogue-Q8_0.gguf",
                "d0239343a9148010e54e55e24b703395a356a06d50980494b3f2d15ac26d3ab3",
                661_012_608
            )]
        ),
        license: "NVIDIA's model fine-tuned for voice dialogue by DeNA, CC-BY-4.0; GGUF by speech.cpp",
    },
    ModelInfo {
        id: "cohere-transcribe-2.0-nano",
        name: "Cohere Transcribe 2.0 Nano",
        engine: Engine::FluidAudio,
        languages: Languages::Only(COHERE_LANGUAGES),
        accuracy: 4,
        speed: 5,
        disk_mb: 530,
        download_mb: 530,
        files: hugging_face!(
            "FluidInference/cohere-transcribe-2.0-nano-coreml" @ "79acae34e5ca9a7f6c21615788db8fd67305423e" / "q8/",
            [
                ("cohere_encoder_v3.mlmodelc/analytics/coremldata.bin", "c467108ec9242bedfdc18019cd433fd7af1aeaeee579b1ca7282f7cb78cc0287", 243),
                ("cohere_encoder_v3.mlmodelc/coremldata.bin", "a8a91233101c67e7cf5b20651960075b78cb84ddfefe5ddcbf2ff364c1505192", 758),
                ("cohere_encoder_v3.mlmodelc/metadata.json", "35483b73da322692e7900ed793e8aa8430a89da6bc436f021fee4d32a2e4a5ab", 3_600),
                ("cohere_encoder_v3.mlmodelc/model.mil", "f3e39a468d1056b3aaab655dc1d4a56fc51052c50f5ca75c647e4e72e7b1461a", 1_276_775),
                ("cohere_encoder_v3.mlmodelc/weights/weight.bin", "6c7432dab450c7ada136c3b7efaceaac68cbddfba32c0cf664b07e79c8229475", 359_977_728),
                ("cohere_decoder_cache_external_v4.mlmodelc/analytics/coremldata.bin", "a41164899ccfa5303fe62d87796f4bf5df43bb415d72abc46f7b88c8b9d0cb08", 243),
                ("cohere_decoder_cache_external_v4.mlmodelc/coremldata.bin", "00c43be36ed504cc3a3b32c1e7b16e8ed41c9d8e55fdcf4a16f7def5a191cbba", 1_127),
                ("cohere_decoder_cache_external_v4.mlmodelc/metadata.json", "75d4b5b4eaa8b5f590ec34092cb14fbf9b48de09f726930c09ddceb14c357008", 8_703),
                ("cohere_decoder_cache_external_v4.mlmodelc/model.mil", "e01bc229146924fb5a8f5aa72f104dfd263ebe360189cc4a99815296ce29d386", 193_766),
                ("cohere_decoder_cache_external_v4.mlmodelc/weights/weight.bin", "466109cd7329c4c821a9dcd6fe100280aa07a64c7f2882a40788243d6403417f", 167_981_120),
                ("vocab.json", "43439bf10b6818ed8df748a119abd0c8bd8d4d783baf5fa470d3a16903311076", 322_131),
            ]
        ),
        license: "Cohere, Apache License 2.0; Core ML by FluidInference",
    },
    ModelInfo {
        id: "cohere-transcribe-2.0",
        name: "Cohere Transcribe 2.0",
        engine: Engine::FluidAudio,
        languages: Languages::Only(COHERE_LANGUAGES),
        accuracy: 5,
        speed: 3,
        disk_mb: 4255,
        download_mb: 4255,
        files: hugging_face!(
            "FluidInference/cohere-transcribe-2.0-coreml" @ "3f6bb6d6f043ce1b3f642a1e879f3aea01ece01c" / "f16/",
            [
                ("cohere_encoder_v3.mlmodelc/analytics/coremldata.bin", "699b1f2afbe09908a18ef8687ef5a1eeb1cee9904fe6cb2a8a703e8e82168c0c", 243),
                ("cohere_encoder_v3.mlmodelc/coremldata.bin", "cf06615b0fd4142d70ad106540b98c46118774275a802baa4276d3ee1e16df14", 758),
                ("cohere_encoder_v3.mlmodelc/metadata.json", "14acc0ede98484a08d9a41ebae8251a156cf6ed187ab6ce73167db42152c5a53", 3_548),
                ("cohere_encoder_v3.mlmodelc/model.mil", "fa911ab22e2bd70f261a1ed79114acce9f7dea8184dcde4b22316ecec6dcd6c1", 2_272_105),
                ("cohere_encoder_v3.mlmodelc/weights/weight.bin", "60d281eac35b82692881902d0bdb6cb2eeadd0ccd9d56268f69a350f764fac25", 3_949_896_320),
                ("cohere_decoder_cache_external_v4.mlmodelc/analytics/coremldata.bin", "7814dded2fa1a5524e30dd2e87934ec579a8c0b5fb3341d291a5f90503e48330", 243),
                ("cohere_decoder_cache_external_v4.mlmodelc/coremldata.bin", "2461fb31228666b2549d11e941bee7ce44c573ea67d35d9edf1d27d129b615ba", 1_623),
                ("cohere_decoder_cache_external_v4.mlmodelc/metadata.json", "a198213d7a1073798dc459314c8e88659749b090f3caff2efee2b46baefefc1e", 13_796),
                ("cohere_decoder_cache_external_v4.mlmodelc/model.mil", "bd8c92dc04b7ec56b48af6f34590939ac11b424853c1db406d408357d7703394", 375_594),
                ("cohere_decoder_cache_external_v4.mlmodelc/weights/weight.bin", "d71006f19f7e9cd97f866df295583a691e7613a2de032f30d108628291e433b0", 302_232_128),
                ("vocab.json", "43439bf10b6818ed8df748a119abd0c8bd8d4d783baf5fa470d3a16903311076", 322_131),
            ]
        ),
        license: "Cohere, Apache License 2.0; Core ML by FluidInference",
    },
    ModelInfo {
        id: "apple-speech-analyzer",
        name: "Apple SpeechAnalyzer",
        engine: Engine::SpeechAnalyzer,
        languages: Languages::Only(crate::speech_analyzer::LANGUAGES),
        accuracy: 3,
        speed: 5,
        disk_mb: 0,
        download_mb: 0,
        files: &[],
        license: "Apple, part of macOS",
    },
];

pub const COHERE_LANGUAGES: &[&str] = &[
    "ar", "de", "el", "en", "es", "fr", "it", "ja", "ko", "nl", "pl", "pt", "vi", "zh",
];

pub const PARAKEET_V3_LANGUAGES: &[&str] = &[
    "bg", "cs", "da", "de", "el", "en", "es", "et", "fi", "fr", "hr", "hu", "it", "lt", "lv", "mt",
    "nl", "pl", "pt", "ro", "ru", "sk", "sl", "sv", "uk",
];

pub trait Fetch {
    fn fetch(
        &mut self,
        url: &str,
        out: &mut dyn Write,
        progress: &mut dyn FnMut(u64, Option<u64>) -> bool,
    ) -> Result<(), Error>;
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Progress {
    pub bytes: u64,
    pub total: Option<u64>,
}

impl Progress {
    pub fn fraction(&self) -> Option<f64> {
        self.total
            .filter(|&t| t > 0)
            .map(|t| (self.bytes as f64 / t as f64).min(1.0))
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ModelStatus {
    pub info: &'static ModelInfo,
    pub installed: bool,
}

#[derive(Debug, Clone)]
pub struct ModelStore {
    dir: PathBuf,
}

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

    pub fn list(&self) -> Vec<ModelStatus> {
        CATALOG
            .iter()
            .map(|info| ModelStatus {
                info,
                installed: self.is_installed(info.id),
            })
            .collect()
    }

    pub fn is_installed(&self, id: &str) -> bool {
        match ModelInfo::get(id) {
            Some(info) if info.is_system() => info.unavailable().is_none(),
            Some(_) => self.folder(id).is_some_and(|f| f.join(COMPLETE).is_file()),
            None => false,
        }
    }

    pub fn folder(&self, id: &str) -> Option<PathBuf> {
        ModelInfo::get(id).map(|m| self.dir.join(m.id))
    }

    pub fn model_path(&self, id: &str) -> Option<PathBuf> {
        let info = ModelInfo::get(id).filter(|m| !m.is_system())?;
        let folder = self.dir.join(info.id);
        self.is_installed(id).then(|| match info.engine {
            Engine::FluidAudio => folder,
            Engine::SpeechCpp | Engine::SpeechAnalyzer => folder.join(info.files[0].path),
        })
    }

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
        if let Some(file) = info.files.iter().find(|f| !f.url.starts_with("https://")) {
            return Err(Error(format!("{} is not https", file.url)));
        }
        fs::create_dir_all(&self.dir).map_err(|e| io_error("create", &self.dir, e))?;
        let partial = self.dir.join(format!(".{}.partial", info.id));
        let _ = fs::remove_dir_all(&partial);
        fs::create_dir_all(&partial).map_err(|e| io_error("create", &partial, e))?;
        let result = self.download_into(info.id, info.name, info.files, &partial, fetch, progress);
        if result.is_err() {
            let _ = fs::remove_dir_all(&partial);
        }
        result
    }

    fn download_into(
        &self,
        id: &str,
        name: &str,
        files: &[ModelFile],
        partial: &Path,
        fetch: &mut dyn Fetch,
        progress: &mut dyn FnMut(Progress) -> bool,
    ) -> Result<(), Error> {
        let total = files.iter().map(|f| f.bytes).sum();
        let mut before = 0;
        for model_file in files {
            let download = partial.join(model_file.path);
            if let Some(parent) = download.parent() {
                fs::create_dir_all(parent).map_err(|e| io_error("create", parent, e))?;
            }
            let file = File::create(&download).map_err(|e| io_error("create", &download, e))?;
            let mut out = Hashing::new(file);
            fetch.fetch(model_file.url, &mut out, &mut |bytes, _| {
                progress(Progress {
                    bytes: before + bytes,
                    total: Some(total),
                })
            })?;
            let (file, hash) = out.finish();
            file.sync_all()
                .map_err(|e| io_error("write", &download, e))?;
            if hash != model_file.sha256 {
                return Err(Error(format!(
                    "the download of {name} does not match its checksum"
                )));
            }
            before += model_file.bytes;
        }
        fs::write(partial.join(COMPLETE), id).map_err(|e| io_error("write", partial, e))?;
        let folder = self.dir.join(id);
        let _ = fs::remove_dir_all(&folder);
        fs::rename(partial, &folder).map_err(|e| io_error("move", partial, e))
    }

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
        let path = self
            .model_path(id)
            .ok_or_else(|| Error(format!("{} is not downloaded", info.name)))?;
        let _ = (&path, options);
        match info.engine {
            #[cfg(feature = "speech-cpp")]
            Engine::SpeechCpp => {
                let program = options.speech_program.as_deref().ok_or_else(|| {
                    Error(format!("{} needs speech.cpp, which is missing", info.name))
                })?;
                Ok(Box::new(crate::speech_cpp::SpeechCpp::new(
                    program, &path, language,
                )?))
            }
            #[cfg(feature = "speech-cpp")]
            Engine::FluidAudio => {
                let program = options.fluid_program.as_deref().ok_or_else(|| {
                    Error(format!("{} needs FluidAudio, which is missing", info.name))
                })?;
                Ok(Box::new(crate::speech_cpp::SpeechCpp::named(
                    "FluidAudio",
                    program,
                    &path,
                    language,
                )?))
            }
            #[allow(unreachable_patterns)]
            engine => Err(Error(format!("{engine:?} is not built into this app"))),
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct OpenOptions {
    pub speech_program: Option<PathBuf>,
    pub fluid_program: Option<PathBuf>,
}

struct Hashing<W> {
    inner: W,
    hasher: Sha256,
}

impl<W: Write> Hashing<W> {
    fn new(inner: W) -> Self {
        Self {
            inner,
            hasher: Sha256::new(),
        }
    }

    fn finish(self) -> (W, String) {
        (self.inner, hex(&self.hasher.finalize()))
    }
}

impl<W: Write> Write for Hashing<W> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let n = self.inner.write(buf)?;
        self.hasher.update(&buf[..n]);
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
            if m.is_system() {
                assert_eq!(m.download_mb, 0, "{}", m.id);
                continue;
            }
            let bytes: u64 = m.files.iter().map(|f| f.bytes).sum();
            assert_eq!(
                u64::from(m.download_mb),
                (bytes + 500_000) / 1_000_000,
                "{}",
                m.id
            );
            for f in m.files {
                assert!(f.url.starts_with("https://huggingface.co/"), "{}", f.url);
                assert!(f.url.ends_with(&format!("/{}", f.path)), "{}", f.url);
                assert!(
                    !f.path.starts_with('/')
                        && f.path
                            .split('/')
                            .all(|part| !part.is_empty() && part != ".." && part != "."),
                    "{}",
                    f.path
                );
                assert_eq!(f.sha256.len(), 64);
                assert!(
                    f.sha256
                        .chars()
                        .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
                );
            }
            let paths: Vec<&str> = m.files.iter().map(|f| f.path).collect();
            assert!(
                paths
                    .iter()
                    .enumerate()
                    .all(|(i, p)| !paths[..i].contains(p))
            );
        }
        let ids: Vec<&str> = CATALOG.iter().map(|m| m.id).collect();
        assert!(ids.iter().enumerate().all(|(i, id)| !ids[..i].contains(id)));
        let ja = ModelInfo::get("haas-ja-v1.0").unwrap();
        assert!(ja.languages.supports("ja") && !ja.languages.supports("en"));
        for id in ["cohere-transcribe-2.0-nano", "cohere-transcribe-2.0"] {
            let cohere = ModelInfo::get(id).unwrap();
            assert_eq!(cohere.engine, Engine::FluidAudio);
            assert!(cohere.languages.supports("ja") && cohere.languages.supports("en"));
        }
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
        let total = 656_381_472.0;
        assert_eq!(seen, [4.0 / total, 8.0 / total, 12.0 / total]);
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
        assert_eq!(store.model_path(info.id), None);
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
    fn every_file_of_a_model_is_downloaded_and_checked() {
        let store = ModelStore::new(temp("files"));
        let body = vec![7u8; 10];
        let mut hash = Hashing::new(Vec::new());
        hash.write_all(&body).unwrap();
        let (_, sha) = hash.finish();
        let sha: &'static str = Box::leak(sha.into_boxed_str());
        let files = [
            ModelFile {
                path: "a.mlmodelc/weights/weight.bin",
                url: "https://example.com/a",
                sha256: sha,
                bytes: 10,
            },
            ModelFile {
                path: "vocab.json",
                url: "https://example.com/b",
                sha256: sha,
                bytes: 10,
            },
        ];
        let partial = store.dir().join(".two.partial");
        fs::create_dir_all(&partial).unwrap();
        let mut fetch = Fake { body, urls: vec![] };
        let mut seen = vec![];
        store
            .download_into("two", "Two", &files, &partial, &mut fetch, &mut |p| {
                seen.push((p.bytes, p.total));
                true
            })
            .unwrap();
        assert_eq!(
            fetch.urls,
            ["https://example.com/a", "https://example.com/b"]
        );
        assert_eq!(seen, [4, 8, 10, 14, 18, 20].map(|bytes| (bytes, Some(20))));
        let folder = store.dir().join("two");
        assert!(folder.join("a.mlmodelc/weights/weight.bin").is_file());
        assert!(folder.join("vocab.json").is_file() && folder.join(COMPLETE).is_file());
        assert!(!partial.exists());
    }

    #[test]
    fn a_wrong_file_stops_a_model_of_many_files() {
        let store = ModelStore::new(temp("many"));
        let mut fetch = Fake {
            body: b"not the model".to_vec(),
            urls: vec![],
        };
        let id = "cohere-transcribe-2.0-nano";
        let err = store.download(id, &mut fetch, &mut |_| true).unwrap_err();
        assert!(err.0.contains("checksum"), "{err}");
        assert_eq!(fetch.urls.len(), 1);
        assert!(fetch.urls[0].ends_with("/q8/cohere_encoder_v3.mlmodelc/analytics/coremldata.bin"));
        assert!(!store.is_installed(id));
        assert_eq!(fs::read_dir(store.dir()).unwrap().count(), 0);
    }

    #[test]
    fn a_fluid_audio_model_opens_its_folder() {
        let store = ModelStore::new(temp("path"));
        for id in ["cohere-transcribe-2.0-nano", "haas-ja-v1.0"] {
            assert_eq!(store.model_path(id), None);
            let folder = store.dir().join(id);
            fs::create_dir_all(&folder).unwrap();
            fs::write(folder.join(COMPLETE), id).unwrap();
        }
        assert_eq!(
            store.model_path("cohere-transcribe-2.0-nano"),
            Some(store.dir().join("cohere-transcribe-2.0-nano"))
        );
        assert_eq!(
            store.model_path("haas-ja-v1.0"),
            Some(store.dir().join("haas-ja-v1.0/Haas-616M-ja-v1.0-Q8_0.gguf"))
        );
    }

    #[test]
    fn hashes_are_hex() {
        let mut h = Hashing::new(Vec::new());
        h.write_all(b"abc").unwrap();
        let (bytes, hash) = h.finish();
        assert_eq!(bytes, b"abc");
        assert_eq!(
            hash,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }
}
