//! The Style-Bert-VITS2 voices the owner can download, and what every voice needs beside it (the kit): the BERT
//! model that reads the text's meaning, its vocabulary, and the Japanese dictionary.
//!
//! The menu is fixed in the crate ([`VOICES`], [`KIT`]), each file with its size, checksum and license, like the
//! hearing crate's transcription models. A [`VoiceStore`] keeps them in one folder; downloads go through
//! [`Fetch`], which the app supplies, and a file is kept only once it matches its checksum. Downloading the first
//! voice also downloads the kit; removing the last voice removes it.

use std::fs::{self, File};
use std::io::{self, BufReader, Write};
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::Error;

/// One file to download.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Download {
    /// An `https` address, at a fixed revision.
    pub url: &'static str,
    /// SHA-256 of the file, as lowercase hex.
    pub sha256: &'static str,
    pub bytes: u64,
}

/// One part of the kit.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KitPart {
    /// What it is kept as in the kit's folder: a file, or for an archive the folder unpacked from it.
    pub name: &'static str,
    pub download: Download,
    /// For a `.tar.gz`, the files taken out of its folder of the same name; empty for a plain file.
    pub members: &'static [&'static str],
    /// Who made it and under what license.
    pub license: &'static str,
}

/// The BERT model, kept in the kit's folder.
pub const BERT: &str = "deberta-v2-large-japanese-char-wwm.fp16.onnx";
/// BERT's vocabulary, a token a line.
pub const VOCABULARY: &str = "vocab.txt";
/// jpreprocess's build of the NAIST Japanese dictionary.
pub const DICTIONARY: &str = "naist-jdic";

/// What every voice needs, in the order it is downloaded.
pub const KIT: &[KitPart] = &[
    KitPart {
        name: VOCABULARY,
        download: Download {
            url: "https://huggingface.co/tsukumijima/deberta-v2-large-japanese-char-wwm-onnx/resolve/5e5cc2b628d083d0a815c4d4a4c3fe84a414f8ed/vocab.txt",
            sha256: "902cbd7e218aaf23a72955533293ceac12fcc4e010ad98c0c14757b94ce7abb6",
            bytes: 88_151,
        },
        members: &[],
        license: "deberta-v2-large-japanese-char-wwm (ku-nlp), CC BY-SA 4.0",
    },
    KitPart {
        name: DICTIONARY,
        download: Download {
            url: "https://github.com/jpreprocess/jpreprocess/releases/download/v0.17.0/naist-jdic-jpreprocess.tar.gz",
            sha256: "d4eeca55d17830325c8d837f12dd003c60d9ccc2ed89dabbbe6fb02c1e275a74",
            bytes: 16_484_063,
        },
        members: &[
            "char_def.bin",
            "dict.trie",
            "dict.vals",
            "dict.valsidx",
            "dict.words",
            "dict.wordsidx",
            "matrix.mtx",
            "metadata.json",
            "unk.bin",
        ],
        license: "NAIST Japanese Dictionary, BSD (built by jpreprocess)",
    },
    KitPart {
        name: BERT,
        download: Download {
            url: "https://huggingface.co/tsukumijima/deberta-v2-large-japanese-char-wwm-onnx/resolve/5e5cc2b628d083d0a815c4d4a4c3fe84a414f8ed/model_fp16.onnx",
            sha256: "23f633ae7c5900ff82b35a428b67a54e7e7911d5d6a6dcfc77967be8f1c94dc6",
            bytes: 653_075_699,
        },
        members: &[],
        license: "deberta-v2-large-japanese-char-wwm (ku-nlp), CC BY-SA 4.0; ONNX by tsukumijima",
    },
];

/// One voice on the menu.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VoiceInfo {
    /// Stable, for settings: `jvnv-f2`.
    pub id: &'static str,
    /// For people.
    pub name: &'static str,
    /// The file it is kept as.
    pub file: &'static str,
    pub download: Download,
    /// Who made it and under what license, shown where the owner picks it.
    pub license: &'static str,
}

impl VoiceInfo {
    pub fn get(id: &str) -> Option<&'static VoiceInfo> {
        VOICES.iter().find(|v| v.id == id)
    }
}

/// The JVNV voices: Style-Bert-VITS2's own models, trained on the JVNV corpus (made for research and sharing), as
/// int8 ONNX files with their styles inside (AIVMX).
pub const VOICES: &[VoiceInfo] = &[
    VoiceInfo {
        id: "jvnv-f2",
        name: "JVNV F2",
        file: "jvnv-F2-jp-int8.aivmx",
        download: Download {
            url: "https://huggingface.co/AiMu1215/sbv2-jvnv-f2-int8/resolve/6a0b70304b109c14f5df5c68cf8ffe74b66fe2e2/jvnv-F2-jp-int8.aivmx",
            sha256: "fd6275871ec612a9f5f539577bc56f0469ce448f602e3f53300b50ff670ddf65",
            bytes: 75_657_062,
        },
        license: "CC BY-SA 4.0 · JVNV corpus, Style-Bert-VITS2 (litagin)",
    },
    VoiceInfo {
        id: "jvnv-f1",
        name: "JVNV F1",
        file: "jvnv-F1-jp-int8.aivmx",
        download: Download {
            url: "https://huggingface.co/AiMu1215/sbv2-jvnv-f1-int8/resolve/908d5957e119eda14ea1cba155bfc2a4606437a4/jvnv-F1-jp-int8.aivmx",
            sha256: "1bdccb8f69072434bcafc522c792a4764d103940ff63368db10a9b3ac834f0da",
            bytes: 75_657_068,
        },
        license: "CC BY-SA 4.0 · JVNV corpus, Style-Bert-VITS2 (litagin)",
    },
    VoiceInfo {
        id: "jvnv-m2",
        name: "JVNV M2",
        file: "jvnv-M2-jp-int8.aivmx",
        download: Download {
            url: "https://huggingface.co/AiMu1215/sbv2-jvnv-m2-int8/resolve/3f65a270a1d3c66660d91fdab957ae524fb9857f/jvnv-M2-jp-int8.aivmx",
            sha256: "e20175306fd181304f44e238c382a4819fe63fcaa7186c17feae3a0484d943d2",
            bytes: 75_657_057,
        },
        license: "CC BY-SA 4.0 · JVNV corpus, Style-Bert-VITS2 (litagin)",
    },
];

/// Downloads a URL for the store. The app implements it with its own HTTP client.
pub trait Fetch {
    /// Writes the body of `url` into `out`, calling `progress(bytes so far, total if known)` as it goes. When
    /// `progress` returns `false`, stops and returns an error.
    fn fetch(
        &mut self,
        url: &str,
        out: &mut dyn Write,
        progress: &mut dyn FnMut(u64, Option<u64>) -> bool,
    ) -> Result<(), Error>;
}

/// How a download is going, over everything it fetches.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Progress {
    pub bytes: u64,
    pub total: u64,
}

/// One voice on the menu and whether it is ready to speak.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VoiceStatus {
    pub info: &'static VoiceInfo,
    pub installed: bool,
}

/// The folder of voices, with the kit in `kit/`.
#[derive(Debug, Clone)]
pub struct VoiceStore {
    dir: PathBuf,
}

fn io_error(what: &str, path: &Path, e: io::Error) -> Error {
    Error(format!("cannot {what} {}: {e}", path.display()))
}

impl VoiceStore {
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Self { dir: dir.into() }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    pub fn kit_dir(&self) -> PathBuf {
        self.dir.join("kit")
    }

    /// A part of the kit, where it is kept.
    pub fn kit_file(&self, name: &str) -> PathBuf {
        self.kit_dir().join(name)
    }

    /// Every part of the kit is in place.
    pub fn kit_installed(&self) -> bool {
        KIT.iter().all(|part| self.part_installed(part))
    }

    fn part_installed(&self, part: &KitPart) -> bool {
        let path = self.kit_file(part.name);
        if part.members.is_empty() {
            path.is_file()
        } else {
            part.members.iter().all(|m| path.join(m).is_file())
        }
    }

    /// The voice's file, when it is downloaded.
    pub fn voice_file(&self, id: &str) -> Option<PathBuf> {
        let info = VoiceInfo::get(id)?;
        let path = self.dir.join(info.file);
        path.is_file().then_some(path)
    }

    /// The voice and the kit are downloaded.
    pub fn is_installed(&self, id: &str) -> bool {
        self.voice_file(id).is_some() && self.kit_installed()
    }

    /// Every voice on the menu, with whether it can speak.
    pub fn list(&self) -> Vec<VoiceStatus> {
        let kit = self.kit_installed();
        VOICES
            .iter()
            .map(|info| VoiceStatus {
                info,
                installed: kit && self.dir.join(info.file).is_file(),
            })
            .collect()
    }

    /// How many bytes downloading the voice would fetch: the voice and whatever of the kit is missing.
    pub fn download_bytes(&self, id: &str) -> u64 {
        let Some(info) = VoiceInfo::get(id) else {
            return 0;
        };
        let voice = if self.dir.join(info.file).is_file() {
            0
        } else {
            info.download.bytes
        };
        voice
            + KIT
                .iter()
                .filter(|part| !self.part_installed(part))
                .map(|part| part.download.bytes)
                .sum::<u64>()
    }

    /// Downloads and checks a voice, with whatever of the kit is missing. `progress` is told how it goes, over
    /// everything fetched, and can cancel by returning `false`. A file that did not finish is not kept.
    pub fn download(
        &self,
        id: &str,
        fetch: &mut dyn Fetch,
        progress: &mut dyn FnMut(Progress) -> bool,
    ) -> Result<(), Error> {
        let info = VoiceInfo::get(id).ok_or_else(|| Error(format!("no voice {id:?}")))?;
        let total = self.download_bytes(id);
        let mut done = 0;
        let mut step = |download: &Download, into: &Path, done: &mut u64| -> Result<(), Error> {
            let before = *done;
            fetch_checked(download, into, fetch, &mut |bytes| {
                progress(Progress {
                    bytes: before + bytes,
                    total,
                })
            })?;
            *done += download.bytes;
            Ok(())
        };
        for part in KIT.iter().filter(|part| !self.part_installed(part)) {
            let kit = self.kit_dir();
            fs::create_dir_all(&kit).map_err(|e| io_error("create", &kit, e))?;
            let target = self.kit_file(part.name);
            if part.members.is_empty() {
                step(&part.download, &target, &mut done)?;
            } else {
                let archive = kit.join(format!(".{}.tar.gz", part.name));
                step(&part.download, &archive, &mut done)?;
                let unpacked = unpack(&archive, part, &kit);
                let _ = fs::remove_file(&archive);
                unpacked?;
            }
        }
        if self.dir.join(info.file).is_file() {
            return Ok(());
        }
        fs::create_dir_all(&self.dir).map_err(|e| io_error("create", &self.dir, e))?;
        step(&info.download, &self.dir.join(info.file), &mut done)
    }

    /// Removes a voice; with it the kit, when no other voice is left.
    pub fn remove(&self, id: &str) -> Result<(), Error> {
        let info = VoiceInfo::get(id).ok_or_else(|| Error(format!("no voice {id:?}")))?;
        remove_file(&self.dir.join(info.file))?;
        if VOICES.iter().all(|v| !self.dir.join(v.file).is_file()) {
            let kit = self.kit_dir();
            match fs::remove_dir_all(&kit) {
                Ok(()) => {}
                Err(e) if e.kind() == io::ErrorKind::NotFound => {}
                Err(e) => return Err(io_error("remove", &kit, e)),
            }
        }
        Ok(())
    }
}

fn remove_file(path: &Path) -> Result<(), Error> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(io_error("remove", path, e)),
    }
}

/// Fetches `download` to `target`, through a partial file that becomes `target` only once it matches its checksum.
fn fetch_checked(
    download: &Download,
    target: &Path,
    fetch: &mut dyn Fetch,
    progress: &mut dyn FnMut(u64) -> bool,
) -> Result<(), Error> {
    if !download.url.starts_with("https://") {
        return Err(Error(format!("{} is not https", download.url)));
    }
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let partial = target.with_file_name(format!(".{name}.partial"));
    let result = (|| {
        let file = File::create(&partial).map_err(|e| io_error("create", &partial, e))?;
        let mut out = Hashing::new(file);
        fetch.fetch(download.url, &mut out, &mut |bytes, _| progress(bytes))?;
        let (file, hash) = out.finish();
        file.sync_all()
            .map_err(|e| io_error("write", &partial, e))?;
        if hash != download.sha256 {
            return Err(Error(format!(
                "the download of {name} does not match its checksum"
            )));
        }
        fs::rename(&partial, target).map_err(|e| io_error("move", &partial, e))
    })();
    if result.is_err() {
        let _ = fs::remove_file(&partial);
    }
    result
}

/// Takes the part's files out of its folder in a `.tar.gz` into a folder of its name in `kit`, and nothing else.
fn unpack(archive: &Path, part: &KitPart, kit: &Path) -> Result<(), Error> {
    let partial = kit.join(format!(".{}.partial", part.name));
    let _ = fs::remove_dir_all(&partial);
    fs::create_dir_all(&partial).map_err(|e| io_error("create", &partial, e))?;
    let result = (|| {
        let file = File::open(archive).map_err(|e| io_error("open", archive, e))?;
        let mut tar = tar::Archive::new(flate2::read::GzDecoder::new(BufReader::new(file)));
        let entries = tar.entries().map_err(|e| io_error("read", archive, e))?;
        for entry in entries {
            let mut entry = entry.map_err(|e| io_error("read", archive, e))?;
            if !entry.header().entry_type().is_file() {
                continue;
            }
            let path = entry
                .path()
                .map_err(|e| io_error("read", archive, e))?
                .to_string_lossy()
                .into_owned();
            let Some(member) = part
                .members
                .iter()
                .find(|m| path == format!("{}/{m}", part.name))
            else {
                continue;
            };
            let target = partial.join(member);
            let mut out = File::create(&target).map_err(|e| io_error("create", &target, e))?;
            io::copy(&mut entry, &mut out).map_err(|e| io_error("unpack", &target, e))?;
        }
        if let Some(missing) = part.members.iter().find(|m| !partial.join(m).is_file()) {
            return Err(Error(format!(
                "the download has no {}/{missing}",
                part.name
            )));
        }
        let folder = kit.join(part.name);
        let _ = fs::remove_dir_all(&folder);
        fs::rename(&partial, &folder).map_err(|e| io_error("move", &partial, e))
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&partial);
    }
    result
}

/// Writes through and hashes what it writes.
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
        let hash = self
            .hasher
            .finalize()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        (self.inner, hash)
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

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    /// Serves fixed bodies by URL, in pieces, and counts the requests.
    struct Served {
        bodies: HashMap<&'static str, Vec<u8>>,
        asked: Vec<String>,
    }

    impl Fetch for Served {
        fn fetch(
            &mut self,
            url: &str,
            out: &mut dyn Write,
            progress: &mut dyn FnMut(u64, Option<u64>) -> bool,
        ) -> Result<(), Error> {
            self.asked.push(url.into());
            let body = self
                .bodies
                .get(url)
                .ok_or_else(|| Error::new("not found"))?;
            let mut sent = 0;
            for piece in body.chunks(7) {
                out.write_all(piece).map_err(|e| Error(e.to_string()))?;
                sent += piece.len() as u64;
                if !progress(sent, Some(body.len() as u64)) {
                    return Err(Error::new("cancelled"));
                }
            }
            Ok(())
        }
    }

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("speaking-sbv2-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn the_menu_is_well_formed() {
        for download in KIT
            .iter()
            .map(|p| &p.download)
            .chain(VOICES.iter().map(|v| &v.download))
        {
            assert!(download.url.starts_with("https://"), "{}", download.url);
            assert_eq!(download.sha256.len(), 64);
            assert!(
                download
                    .sha256
                    .chars()
                    .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
            );
            assert!(download.bytes > 0);
        }
        for (i, voice) in VOICES.iter().enumerate() {
            assert!(
                VOICES[..i]
                    .iter()
                    .all(|v| v.id != voice.id && v.file != voice.file)
            );
            assert!(!voice.license.is_empty());
        }
    }

    #[test]
    fn a_wrong_download_keeps_nothing() {
        let dir = temp("wrong");
        let store = VoiceStore::new(&dir);
        let mut served = Served {
            bodies: KIT
                .iter()
                .map(|p| (p.download.url, b"not the file".to_vec()))
                .collect(),
            asked: Vec::new(),
        };
        let result = store.download("jvnv-f2", &mut served, &mut |_| true);
        assert!(result.unwrap_err().0.contains("checksum"));
        assert!(!store.kit_installed());
        let left: Vec<_> = fs::read_dir(store.kit_dir()).unwrap().collect();
        assert!(left.is_empty(), "{left:?}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_download_can_be_cancelled_and_unknown_voices_are_refused() {
        let dir = temp("cancel");
        let store = VoiceStore::new(&dir);
        let mut served = Served {
            bodies: [(KIT[0].download.url, vec![0; 100])].into(),
            asked: Vec::new(),
        };
        let mut seen = Vec::new();
        let result = store.download("jvnv-f2", &mut served, &mut |p| {
            seen.push(p);
            false
        });
        assert!(result.is_err());
        assert_eq!(seen[0].total, store.download_bytes("jvnv-f2"));
        assert!(!store.kit_installed());
        assert!(
            store
                .download("nobody", &mut served, &mut |_| true)
                .is_err()
        );
        assert!(store.remove("nobody").is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_last_voice_removed_takes_the_kit() {
        let dir = temp("remove");
        let store = VoiceStore::new(&dir);
        for part in KIT {
            let path = store.kit_file(part.name);
            if part.members.is_empty() {
                fs::create_dir_all(path.parent().unwrap()).unwrap();
                fs::write(&path, b"x").unwrap();
            } else {
                fs::create_dir_all(&path).unwrap();
                for m in part.members {
                    fs::write(path.join(m), b"x").unwrap();
                }
            }
        }
        fs::write(dir.join(VOICES[0].file), b"x").unwrap();
        fs::write(dir.join(VOICES[1].file), b"x").unwrap();
        assert!(store.is_installed(VOICES[0].id));
        assert_eq!(store.download_bytes(VOICES[0].id), 0);
        assert_eq!(store.download_bytes(VOICES[2].id), VOICES[2].download.bytes);
        assert_eq!(store.list().iter().filter(|v| v.installed).count(), 2);

        store.remove(VOICES[0].id).unwrap();
        assert!(store.kit_installed());
        store.remove(VOICES[1].id).unwrap();
        assert!(!store.kit_dir().exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_archive_gives_only_its_files() {
        let dir = temp("archive");
        let kit = dir.join("kit");
        fs::create_dir_all(&kit).unwrap();
        let part = KIT.iter().find(|p| !p.members.is_empty()).unwrap();
        let archive = kit.join("a.tar.gz");
        {
            let file = File::create(&archive).unwrap();
            let gz = flate2::write::GzEncoder::new(file, flate2::Compression::fast());
            let mut tar = tar::Builder::new(gz);
            let mut add = |path: &str| {
                let mut header = tar::Header::new_gnu();
                header.set_size(3);
                header.set_mode(0o644);
                header.set_cksum();
                tar.append_data(&mut header, path, &b"abc"[..]).unwrap();
            };
            for m in part.members {
                add(&format!("{}/{m}", part.name));
            }
            add(&format!("{}/extra", part.name));
            tar.into_inner().unwrap().finish().unwrap();
        }
        unpack(&archive, part, &kit).unwrap();
        let mut kept: Vec<String> = fs::read_dir(kit.join(part.name))
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        kept.sort();
        assert_eq!(kept, part.members);
        let _ = fs::remove_dir_all(&dir);
    }
}
