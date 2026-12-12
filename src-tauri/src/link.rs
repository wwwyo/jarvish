use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};
use tauri::State;
use tauri::async_runtime::JoinHandle;
use tauri::ipc::Channel;

use crate::port;

const PASSED_HEADERS: &[&str] = &["authorization", "content-type", "accept"];
const METHODS: &[&str] = &["GET", "POST", "PUT", "PATCH", "DELETE"];

pub(crate) struct Link {
    client: reqwest::Client,
    follows: Mutex<HashMap<u64, JoinHandle<()>>>,
    next: AtomicU64,
}

impl Default for Link {
    fn default() -> Self {
        Self {
            client: reqwest::Client::builder()
                .no_proxy()
                .build()
                .unwrap_or_default(),
            follows: Mutex::new(HashMap::new()),
            next: AtomicU64::new(0),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Asked {
    method: String,
    url: String,
    #[serde(default)]
    headers: HashMap<String, String>,
    body: Option<String>,
    timeout_ms: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Answered {
    status: u16,
    content_type: Option<String>,
    body: String,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub(crate) enum Streamed {
    Event { id: Option<String>, data: String },
    End { error: Option<String> },
}

fn to_wrapper(url: &str) -> Result<String, String> {
    let base = format!("http://127.0.0.1:{}/", port());
    if url.starts_with(&base) {
        Ok(url.to_string())
    } else {
        Err("only the wrapper is reached".into())
    }
}

fn passed(headers: &HashMap<String, String>) -> Vec<(String, String)> {
    headers
        .iter()
        .filter(|(name, _)| PASSED_HEADERS.contains(&name.to_ascii_lowercase().as_str()))
        .map(|(name, value)| (name.clone(), value.clone()))
        .collect()
}

#[tauri::command]
pub(crate) async fn wrapper_fetch(link: State<'_, Link>, asked: Asked) -> Result<Answered, String> {
    let url = to_wrapper(&asked.url)?;
    let method = asked.method.to_ascii_uppercase();
    if !METHODS.contains(&method.as_str()) {
        return Err(format!("{method} is not sent to the wrapper"));
    }
    let method =
        reqwest::Method::from_bytes(method.as_bytes()).map_err(|error| error.to_string())?;
    let mut request = link.client.request(method, url);
    for (name, value) in passed(&asked.headers) {
        request = request.header(name, value);
    }
    if let Some(body) = asked.body {
        request = request.body(body);
    }
    if let Some(ms) = asked.timeout_ms {
        request = request.timeout(std::time::Duration::from_millis(ms));
    }
    let response = request.send().await.map_err(|error| error.to_string())?;
    let status = response.status().as_u16();
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let bytes = response.bytes().await.map_err(|error| error.to_string())?;
    Ok(Answered {
        status,
        content_type,
        body: String::from_utf8_lossy(&bytes).into_owned(),
    })
}

#[tauri::command]
pub(crate) fn follow_wrapper(
    link: State<'_, Link>,
    url: String,
    headers: HashMap<String, String>,
    on_event: Channel<Streamed>,
) -> Result<u64, String> {
    let url = to_wrapper(&url)?;
    let headers = passed(&headers);
    let client = link.client.clone();
    let id = link.next.fetch_add(1, Ordering::Relaxed) + 1;
    let handle = tauri::async_runtime::spawn(async move {
        let error = stream(&client, &url, &headers, &on_event).await.err();
        let _ = on_event.send(Streamed::End { error });
    });
    let mut follows = link.follows.lock().map_err(|error| error.to_string())?;
    follows.retain(|_, running| !running.inner().is_finished());
    follows.insert(id, handle);
    Ok(id)
}

#[tauri::command]
pub(crate) fn unfollow_wrapper(link: State<'_, Link>, id: u64) -> Result<(), String> {
    let running = link
        .follows
        .lock()
        .map_err(|error| error.to_string())?
        .remove(&id);
    if let Some(running) = running {
        running.abort();
    }
    Ok(())
}

async fn stream(
    client: &reqwest::Client,
    url: &str,
    headers: &[(String, String)],
    out: &Channel<Streamed>,
) -> Result<(), String> {
    let mut request = client.get(url);
    for (name, value) in headers {
        request = request.header(name, value);
    }
    let mut response = request.send().await.map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err(format!("HTTP {}", response.status().as_u16()));
    }
    let mut blocks = Blocks::default();
    while let Some(chunk) = response.chunk().await.map_err(|error| error.to_string())? {
        for event in blocks.push(&chunk) {
            out.send(event).map_err(|error| error.to_string())?;
        }
    }
    Ok(())
}

#[derive(Default)]
struct Blocks {
    buffer: Vec<u8>,
}

impl Blocks {
    fn push(&mut self, bytes: &[u8]) -> Vec<Streamed> {
        self.buffer.extend_from_slice(bytes);
        let mut events = Vec::new();
        while let Some(end) = self.buffer.windows(2).position(|pair| pair == b"\n\n") {
            let block: Vec<u8> = self.buffer.drain(..end + 2).collect();
            if let Some(event) = parse(&String::from_utf8_lossy(&block[..end])) {
                events.push(event);
            }
        }
        events
    }
}

fn parse(block: &str) -> Option<Streamed> {
    let mut id = None;
    let mut data: Vec<&str> = Vec::new();
    for line in block.split('\n').map(|line| line.trim_end_matches('\r')) {
        if let Some(value) = line.strip_prefix("id:") {
            id = Some(value.trim().to_string());
        } else if let Some(value) = line.strip_prefix("data:") {
            data.push(value.strip_prefix(' ').unwrap_or(value));
        }
    }
    if data.is_empty() {
        return None;
    }
    Some(Streamed::Event {
        id,
        data: data.join("\n"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(id: Option<&str>, data: &str) -> Streamed {
        Streamed::Event {
            id: id.map(str::to_string),
            data: data.into(),
        }
    }

    #[test]
    fn reads_events_split_anywhere_and_skips_keep_alives() {
        let mut blocks = Blocks::default();
        let whole = "event: turn-start\nid: 7\ndata: {\"text\":\"こんにちは\"}\n\n: keep-alive\n\nevent: mute\ndata: {}\n\n";
        let bytes = whole.as_bytes();
        let mut events = Vec::new();
        for piece in bytes.chunks(3) {
            events.extend(blocks.push(piece));
        }
        assert_eq!(
            events,
            vec![
                event(Some("7"), "{\"text\":\"こんにちは\"}"),
                event(None, "{}")
            ]
        );
    }

    #[test]
    fn joins_data_lines() {
        assert_eq!(
            parse("id: 3\ndata: a\ndata: b"),
            Some(event(Some("3"), "a\nb"))
        );
        assert_eq!(parse(": keep-alive"), None);
    }

    #[test]
    fn reaches_only_the_wrapper() {
        assert!(
            to_wrapper(&format!(
                "http://127.0.0.1:{}/conversations/main/events",
                port()
            ))
            .is_ok()
        );
        assert!(to_wrapper("http://example.com/").is_err());
        assert!(to_wrapper(&format!("http://127.0.0.1:{}.example.com/", port())).is_err());
    }

    #[test]
    fn passes_only_the_wrapper_headers() {
        let headers = HashMap::from([
            ("Authorization".to_string(), "Bearer x".to_string()),
            ("cookie".to_string(), "c".to_string()),
        ]);
        assert_eq!(
            passed(&headers),
            vec![("Authorization".to_string(), "Bearer x".to_string())]
        );
    }
}
