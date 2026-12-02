//! AivisSpeech's own voice models (`.aivmx`): list, install and remove them.
//!
//! The owner downloads a model they like (for example from AivisHub) and picks
//! the file; [`AivisModels::install_file`] hands it to AivisSpeech Engine,
//! which keeps it. Its voices then show up in [`crate::Speak::voices`].

use std::net::SocketAddr;
use std::path::Path;

use crate::Error;
use crate::voicevox::VoicevoxEngine;

/// Where AivisSpeech Engine listens by default.
pub const ADDRESS: &str = "127.0.0.1:10101";

/// One installed model.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AivisModel {
    pub uuid: String,
    pub name: String,
    /// Bytes on disk.
    pub size: u64,
}

pub struct AivisModels {
    engine: VoicevoxEngine,
}

/// Model ids are UUIDs; anything else is refused before it reaches a URL.
fn check_uuid(uuid: &str) -> Result<(), Error> {
    if !uuid.is_empty()
        && uuid.len() <= 64
        && uuid.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
    {
        Ok(())
    } else {
        Err(Error(format!("{uuid:?} is not a model id")))
    }
}

const BOUNDARY: &str = "speaking-aivmx-7d1f0c";

fn multipart(field: &str, filename: Option<&str>, content: &[u8]) -> Vec<u8> {
    let mut body = format!("--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"{field}\"");
    if let Some(name) = filename {
        // The engine only needs some name; keep it plain.
        let name: String = name
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        body.push_str(&format!(
            "; filename=\"{name}\"\r\nContent-Type: application/octet-stream"
        ));
    }
    body.push_str("\r\n\r\n");
    let mut body = body.into_bytes();
    body.extend_from_slice(content);
    body.extend_from_slice(format!("\r\n--{BOUNDARY}--\r\n").as_bytes());
    body
}

impl AivisModels {
    pub fn new(address: SocketAddr) -> Result<Self, Error> {
        Ok(Self {
            engine: VoicevoxEngine::new("AivisSpeech", address)?,
        })
    }

    /// At the default address.
    pub fn local() -> Result<Self, Error> {
        Self::new(ADDRESS.parse().expect("a valid address"))
    }

    pub fn installed(&self) -> Result<Vec<AivisModel>, Error> {
        let models = self.engine.json("GET", "/aivm_models")?;
        let mut out: Vec<AivisModel> = models
            .as_object()
            .into_iter()
            .flatten()
            .map(|(uuid, info)| AivisModel {
                uuid: uuid.clone(),
                name: info["manifest"]["name"]
                    .as_str()
                    .unwrap_or(uuid)
                    .to_string(),
                size: info["file_size"].as_u64().unwrap_or(0),
            })
            .collect();
        out.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(out)
    }

    /// Installs a `.aivmx` file the owner picked.
    pub fn install_file(&self, path: &Path) -> Result<(), Error> {
        if path.extension().and_then(|e| e.to_str()) != Some("aivmx") {
            return Err(Error(format!("{} is not an .aivmx file", path.display())));
        }
        let content = std::fs::read(path)
            .map_err(|e| Error(format!("cannot read {}: {e}", path.display())))?;
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("model.aivmx");
        let body = multipart("file", Some(name), &content);
        self.engine
            .call(
                "POST",
                "/aivm_models/install",
                Some(&format!("multipart/form-data; boundary={BOUNDARY}")),
                &body,
            )
            .map(|_| ())
    }

    /// Asks the engine to download and install a model from an `https` address
    /// the owner gave.
    pub fn install_url(&self, url: &str) -> Result<(), Error> {
        if !url.starts_with("https://") {
            return Err(Error(format!("{url} is not https")));
        }
        let body = multipart("url", None, url.as_bytes());
        self.engine
            .call(
                "POST",
                "/aivm_models/install",
                Some(&format!("multipart/form-data; boundary={BOUNDARY}")),
                &body,
            )
            .map(|_| ())
    }

    pub fn uninstall(&self, uuid: &str) -> Result<(), Error> {
        check_uuid(uuid)?;
        self.engine
            .call(
                "DELETE",
                &format!("/aivm_models/{uuid}/uninstall"),
                None,
                b"",
            )
            .map(|_| ())
    }

    pub fn engine_address(&self) -> SocketAddr {
        self.engine.address()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::http::tests::{FakeServer, answer};

    #[test]
    fn installed_models_are_listed_by_name() {
        let server = FakeServer::start(vec![answer(
            200,
            r#"{"b2c3":{"manifest":{"name":"花音"},"file_size":250000000},"a1f0":{"manifest":{"name":"まお"},"file_size":1}}"#.as_bytes(),
        )]);
        let models = AivisModels::new(server.address)
            .unwrap()
            .installed()
            .unwrap();
        let names: Vec<&str> = models.iter().map(|m| m.name.as_str()).collect();
        assert_eq!(names, ["まお", "花音"]);
        assert!(server.request(0).starts_with("GET /aivm_models HTTP/1.1"));
    }

    #[test]
    fn a_file_is_sent_as_a_form() {
        let dir = std::env::temp_dir().join(format!("speaking-aivis-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("my voice.aivmx");
        std::fs::write(&file, b"MODEL").unwrap();
        let server = FakeServer::start(vec![answer(204, b"")]);
        AivisModels::new(server.address)
            .unwrap()
            .install_file(&file)
            .unwrap();
        let sent = server.request(0);
        assert!(sent.starts_with("POST /aivm_models/install HTTP/1.1"));
        assert!(sent.contains(&format!(
            "Content-Type: multipart/form-data; boundary={BOUNDARY}"
        )));
        assert!(sent.contains("name=\"file\"; filename=\"my_voice.aivmx\""));
        assert!(sent.contains("\r\n\r\nMODEL\r\n"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn only_aivmx_files_https_urls_and_uuids() {
        let models = AivisModels::new("127.0.0.1:9".parse().unwrap()).unwrap();
        assert!(models.install_file(Path::new("/tmp/x.zip")).is_err());
        assert!(models.install_url("http://example.com/x.aivmx").is_err());
        assert!(models.uninstall("../setting").is_err());
    }
}
