// What the panel's voice needs before it can listen, besides the transcription model: ONNX Runtime (the library the
// hearing crate loads at run time), Silero VAD and Smart Turn v3.2. They come from the same pinned Python wheels the
// hearing crate's tests use, downloaded once into the data folder. Each wheel and each file taken out of it is
// checked against its SHA-256 before it is kept, and the kit counts as installed only once every file is in place.
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use hearing::Fetch;
use sha2::{Digest, Sha256};

/// One file taken out of a wheel.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Member {
    /// Its path inside the wheel.
    pub path: &'static str,
    /// The name it is kept under in the kit's folder.
    pub save_as: &'static str,
    pub sha256: &'static str,
}

/// A wheel to download and the files the kit takes from it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Wheel {
    pub url: &'static str,
    pub sha256: &'static str,
    /// About how much is downloaded, in MB.
    pub download_mb: u32,
    pub members: &'static [Member],
}

/// The ONNX Runtime library, kept under the name the listener loads.
pub const RUNTIME: &str = "libonnxruntime";
pub const SILERO: &str = "silero_vad.onnx";
pub const SMART_TURN: &str = "smart-turn-v3.2-cpu.onnx";

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
const RUNTIME_WHEEL: Option<Wheel> = Some(Wheel {
    url: "https://files.pythonhosted.org/packages/f1/0c/97eb4ac42266545d7630e8231f8cc969f5c3f144d2ee6cb568ef45f81360/onnxruntime-1.32.0-cp313-cp313-macosx_14_0_arm64.whl",
    sha256: "27bf5dad46355a8a435c9c4e1556464d99ca834ea44e0f452909712068b8821b",
    download_mb: 23,
    members: &[Member {
        path: "onnxruntime/capi/libonnxruntime.1.32.0.dylib",
        save_as: RUNTIME,
        sha256: "fa585fabbea65b823b9a8f7e27d46aee3989d1be7e36b528203d3a1fd613aae7",
    }],
});

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
const RUNTIME_WHEEL: Option<Wheel> = Some(Wheel {
    url: "https://files.pythonhosted.org/packages/92/74/1f7c51522822e93aa91f633ebcd75688e2deebeca5901b2e6da8a8c5ad7c/onnxruntime-1.32.0-cp313-cp313-manylinux_2_28_x86_64.whl",
    sha256: "02ea12a28c069ea8510093d95a7f6ff8126bfd9fc5c0d3381c03b80fb2b424ba",
    download_mb: 28,
    members: &[Member {
        path: "onnxruntime/capi/libonnxruntime.so.1.32.0",
        save_as: RUNTIME,
        sha256: "6c1585d1bbf45b0712ea4a21b705c5fcb4ba04ff2e30f1fbf81a49faf658638f",
    }],
});

/// No ONNX Runtime is pinned for this machine, so the voice cannot listen here.
#[cfg(not(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "linux", target_arch = "x86_64")
)))]
const RUNTIME_WHEEL: Option<Wheel> = None;

/// The two models the Python prototype runs, from Pipecat's wheel.
const MODELS_WHEEL: Wheel = Wheel {
    url: "https://files.pythonhosted.org/packages/67/9d/0d1c0bad8e1726cf76e4ef250954b5dea4a1c9fa7510e3330c1213996312/pipecat_ai-1.17.0-py3-none-any.whl",
    sha256: "28dacb0729ceee4650d3d503ee1eb68bd15e01f861e3deae6f14a13d665a4200",
    download_mb: 13,
    members: &[
        Member {
            path: "pipecat/audio/vad/data/silero_vad.onnx",
            save_as: SILERO,
            sha256: "1a153a22f4509e292a94e67d6f9b85e8deb25b4988682b7e174c65279d8788e3",
        },
        Member {
            path: "pipecat/audio/turn/smart_turn/data/smart-turn-v3.2-cpu.onnx",
            save_as: SMART_TURN,
            sha256: "2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f",
        },
    ],
};

/// Every wheel the kit needs on this machine, or `None` where it cannot be had.
pub fn wheels() -> Option<[Wheel; 2]> {
    RUNTIME_WHEEL.map(|runtime| [runtime, MODELS_WHEEL])
}

/// Written last into the kit's folder: every file is in place.
const COMPLETE: &str = ".complete";

/// Takes one file out of a downloaded wheel (a zip), writing it to `out`.
pub trait Unpack {
    fn unpack(&mut self, wheel: &Path, member: &str, out: &mut dyn Write) -> Result<(), String>;
}

/// The Mac's own unzip.
pub struct Unzip;

impl Unpack for Unzip {
    fn unpack(&mut self, wheel: &Path, member: &str, out: &mut dyn Write) -> Result<(), String> {
        let mut child = Command::new("unzip")
            .arg("-p")
            .arg(wheel)
            .arg(member)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| format!("cannot run unzip: {error}"))?;
        let mut body = child.stdout.take().expect("piped stdout");
        let copied = io::copy(&mut body, out);
        let status = child.wait().map_err(|error| error.to_string())?;
        copied.map_err(|error| format!("cannot unpack {member}: {error}"))?;
        if status.success() {
            Ok(())
        } else {
            Err(format!("cannot unpack {member}"))
        }
    }
}

/// The kit's folder in the data folder.
#[derive(Debug, Clone)]
pub struct Kit {
    dir: PathBuf,
}

impl Kit {
    pub fn new(data_dir: &Path) -> Self {
        Self {
            dir: data_dir.join("voice-kit"),
        }
    }

    pub fn is_installed(&self) -> bool {
        self.dir.join(COMPLETE).is_file()
    }

    pub fn file(&self, name: &str) -> PathBuf {
        self.dir.join(name)
    }

    /// About how much the kit downloads, in MB.
    pub fn download_mb(wheels: &[Wheel]) -> u32 {
        wheels.iter().map(|w| w.download_mb).sum()
    }

    /// Downloads the wheels and keeps the checked files. `progress` is told the bytes so far, across every wheel,
    /// and cancels by returning false. Nothing is left behind when it fails.
    pub fn install(
        &self,
        wheels: &[Wheel],
        fetch: &mut dyn Fetch,
        unpack: &mut dyn Unpack,
        progress: &mut dyn FnMut(u64) -> bool,
    ) -> Result<(), String> {
        if self.is_installed() {
            return Ok(());
        }
        let parent = self.dir.parent().unwrap_or(Path::new("."));
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        let partial = parent.join(".voice-kit.partial");
        let _ = fs::remove_dir_all(&partial);
        fs::create_dir_all(&partial).map_err(|error| error.to_string())?;
        let result = install_into(&partial, wheels, fetch, unpack, progress).and_then(|()| {
            File::create(partial.join(COMPLETE)).map_err(|error| error.to_string())?;
            let _ = fs::remove_dir_all(&self.dir);
            fs::rename(&partial, &self.dir).map_err(|error| error.to_string())
        });
        if result.is_err() {
            let _ = fs::remove_dir_all(&partial);
        }
        result
    }
}

fn install_into(
    partial: &Path,
    wheels: &[Wheel],
    fetch: &mut dyn Fetch,
    unpack: &mut dyn Unpack,
    progress: &mut dyn FnMut(u64) -> bool,
) -> Result<(), String> {
    let mut before = 0u64;
    for wheel in wheels {
        if !wheel.url.starts_with("https://") {
            return Err(format!("{} is not https", wheel.url));
        }
        let download = partial.join("download.whl");
        let file = File::create(&download).map_err(|error| error.to_string())?;
        let mut out = Hashing::new(file);
        let mut so_far = 0u64;
        fetch
            .fetch(wheel.url, &mut out, &mut |bytes, _| {
                so_far = bytes;
                progress(before + bytes)
            })
            .map_err(|error| error.to_string())?;
        before += so_far;
        let (file, hash) = out.finish();
        file.sync_all().map_err(|error| error.to_string())?;
        if hash != wheel.sha256 {
            return Err(format!("{} did not match its checksum", wheel.url));
        }
        for member in wheel.members {
            let path = partial.join(member.save_as);
            let file = File::create(&path).map_err(|error| error.to_string())?;
            let mut out = Hashing::new(file);
            unpack.unpack(&download, member.path, &mut out)?;
            let (file, hash) = out.finish();
            file.sync_all().map_err(|error| error.to_string())?;
            if hash != member.sha256 {
                return Err(format!("{} did not match its checksum", member.path));
            }
        }
        fs::remove_file(&download).map_err(|error| error.to_string())?;
    }
    Ok(())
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
        let hash = self.hasher.finalize();
        (
            self.inner,
            hash.iter().map(|byte| format!("{byte:02x}")).collect(),
        )
    }
}

impl<W: Write> Write for Hashing<W> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let written = self.inner.write(buf)?;
        self.hasher.update(&buf[..written]);
        Ok(written)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn sha256(bytes: &[u8]) -> String {
        Sha256::digest(bytes)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }

    /// Serves fixed bodies by URL.
    struct Served(HashMap<&'static str, Vec<u8>>);

    impl Fetch for Served {
        fn fetch(
            &mut self,
            url: &str,
            out: &mut dyn Write,
            progress: &mut dyn FnMut(u64, Option<u64>) -> bool,
        ) -> Result<(), hearing::Error> {
            let body = self
                .0
                .get(url)
                .ok_or_else(|| hearing::Error::new("not found"))?;
            out.write_all(body)
                .map_err(|error| hearing::Error(error.to_string()))?;
            if progress(body.len() as u64, None) {
                Ok(())
            } else {
                Err(hearing::Error::new("cancelled"))
            }
        }
    }

    /// A "wheel" whose members are lines `path=contents`.
    struct Lines;

    impl Unpack for Lines {
        fn unpack(
            &mut self,
            wheel: &Path,
            member: &str,
            out: &mut dyn Write,
        ) -> Result<(), String> {
            let text = fs::read_to_string(wheel).map_err(|error| error.to_string())?;
            let line = text
                .lines()
                .find_map(|line| line.strip_prefix(&format!("{member}=")))
                .ok_or_else(|| format!("no {member}"))?;
            out.write_all(line.as_bytes())
                .map_err(|error| error.to_string())
        }
    }

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("jarvis-kit-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    const BODY: &str = "lib/runtime=RUNTIME\nmodels/vad=VAD\n";

    fn fake_wheels(runtime_sha: &'static str) -> Vec<Wheel> {
        let members: &'static [Member] = Box::leak(Box::new([
            Member {
                path: "lib/runtime",
                save_as: RUNTIME,
                sha256: runtime_sha,
            },
            Member {
                path: "models/vad",
                save_as: SILERO,
                sha256: Box::leak(sha256(b"VAD").into_boxed_str()),
            },
        ]));
        vec![Wheel {
            url: "https://example.com/kit.whl",
            sha256: Box::leak(sha256(BODY.as_bytes()).into_boxed_str()),
            download_mb: 1,
            members,
        }]
    }

    fn served() -> Served {
        Served(HashMap::from([(
            "https://example.com/kit.whl",
            BODY.as_bytes().to_vec(),
        )]))
    }

    #[test]
    fn keeps_the_checked_files() {
        let dir = temp_dir("ok");
        let kit = Kit::new(&dir);
        assert!(!kit.is_installed());
        let runtime = Box::leak(sha256(b"RUNTIME").into_boxed_str());
        let mut seen = 0;
        kit.install(
            &fake_wheels(runtime),
            &mut served(),
            &mut Lines,
            &mut |bytes| {
                seen = bytes;
                true
            },
        )
        .unwrap();
        assert!(kit.is_installed());
        assert_eq!(fs::read(kit.file(RUNTIME)).unwrap(), b"RUNTIME");
        assert_eq!(fs::read(kit.file(SILERO)).unwrap(), b"VAD");
        assert!(!kit.file("download.whl").exists());
        assert_eq!(seen, BODY.len() as u64);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn keeps_nothing_when_a_file_does_not_match() {
        let dir = temp_dir("bad");
        let kit = Kit::new(&dir);
        let error = kit
            .install(&fake_wheels("00"), &mut served(), &mut Lines, &mut |_| true)
            .unwrap_err();
        assert!(error.contains("lib/runtime"), "{error}");
        assert!(!kit.is_installed());
        assert!(!dir.join("voice-kit").exists());
        assert!(!dir.join(".voice-kit.partial").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn keeps_nothing_when_cancelled() {
        let dir = temp_dir("cancel");
        let kit = Kit::new(&dir);
        let runtime = Box::leak(sha256(b"RUNTIME").into_boxed_str());
        assert!(
            kit.install(
                &fake_wheels(runtime),
                &mut served(),
                &mut Lines,
                &mut |_| false
            )
            .is_err()
        );
        assert!(!kit.is_installed());
        assert!(!dir.join(".voice-kit.partial").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn pins_every_wheel_and_file() {
        let hex = |s: &str| s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit());
        let all = wheels_for_check();
        for wheel in &all {
            assert!(wheel.url.starts_with("https://files.pythonhosted.org/"));
            assert!(hex(wheel.sha256));
            for member in wheel.members {
                assert!(hex(member.sha256));
            }
        }
        let names: Vec<_> = all
            .iter()
            .flat_map(|w| w.members.iter().map(|m| m.save_as))
            .collect();
        for name in [SILERO, SMART_TURN] {
            assert!(names.contains(&name), "{name}");
        }
        assert_eq!(wheels().is_some(), names.contains(&RUNTIME));
    }

    fn wheels_for_check() -> Vec<Wheel> {
        wheels()
            .map(Vec::from)
            .unwrap_or_else(|| vec![MODELS_WHEEL])
    }
}
