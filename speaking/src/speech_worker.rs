//! A `speech worker` process of speech.cpp, spoken to in JSON Lines on its
//! stdin and stdout (protocol 4).
//!
//! The worker runs apart from the app, so speech.cpp's ggml never shares a
//! process with another copy of ggml (whisper.cpp's). One worker serves one
//! model; requests run one at a time, so this side sends one and reads its
//! answers until the terminal message. A worker that falls silent for
//! [`IDLE`] is stopped.
//!
//! The same file is in the hearing crate (recognition) and the speaking crate
//! (synthesis), which depend on nothing else in their repository; keep the two
//! copies the same (the app's tests compare them).

#![allow(dead_code)]

use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{Receiver, RecvTimeoutError, channel};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde_json::{Map, Value, json};

/// The protocol this side speaks.
pub const PROTOCOL: u64 = 4;
/// The longest wait for the model to load and warm up.
pub const LOADING: Duration = Duration::from_secs(180);
/// The longest a running request may go without a line from the worker.
pub const IDLE: Duration = Duration::from_secs(120);
/// The log lines kept from stderr, for the message when the worker fails.
const LOG_LINES: usize = 12;

/// One running worker with its model loaded.
pub struct Worker {
    child: Child,
    stdin: Option<ChildStdin>,
    lines: Receiver<Result<Value, String>>,
    log: Arc<Mutex<VecDeque<String>>>,
    /// The model information of `ready`.
    pub model: Value,
    next: u64,
}

/// What the worker answered a request with.
#[derive(Debug, Default)]
pub struct Answer {
    /// The `end` message.
    pub end: Map<String, Value>,
    /// The audio of its `chunk` messages, joined.
    pub pcm: Vec<i16>,
}

impl Worker {
    /// Starts `program worker model` and waits until the model is ready.
    pub fn start(program: &Path, model: &Path) -> Result<Self, String> {
        let mut child = Command::new(program)
            .arg("worker")
            .arg(model)
            .env("NO_COLOR", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("cannot run {}: {e}", program.display()))?;
        let stdout = child.stdout.take().expect("piped stdout");
        let stderr = child.stderr.take().expect("piped stderr");
        let stdin = child.stdin.take();

        let (send, lines) = channel();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let message = match line {
                    Ok(line) => match serde_json::from_str::<Value>(&line) {
                        Ok(value) if value.get("type").is_some_and(Value::is_string) => Ok(value),
                        _ => Err("speech.cpp wrote a line that is not a message".to_string()),
                    },
                    Err(e) => Err(format!("cannot read speech.cpp: {e}")),
                };
                let stop = message.is_err();
                if send.send(message).is_err() || stop {
                    return;
                }
            }
        });
        let log = Arc::new(Mutex::new(VecDeque::new()));
        let kept = log.clone();
        thread::spawn(move || keep_log(stderr, &kept));

        let mut worker = Self {
            child,
            stdin,
            lines,
            log,
            model: Value::Null,
            next: 0,
        };
        let ready = worker.receive(LOADING)?;
        match ready["type"].as_str() {
            Some("ready") if ready["protocol"].as_u64() == Some(PROTOCOL) => {
                worker.model = ready["model"].clone();
                Ok(worker)
            }
            Some("ready") => Err(format!(
                "speech.cpp speaks protocol {}, not {PROTOCOL}",
                ready["protocol"]
            )),
            Some("fatal") => Err(format!("speech.cpp: {}", error_message(&ready))),
            _ => Err("speech.cpp did not say it was ready".into()),
        }
    }

    /// The model's options by name.
    pub fn takes(&self, option: &str) -> bool {
        self.model["options"]
            .as_array()
            .is_some_and(|options| options.iter().any(|o| o["name"] == option))
    }

    /// The model's sample rate.
    pub fn sample_rate(&self) -> u32 {
        self.model["sample_rate"].as_u64().unwrap_or(24_000) as u32
    }

    /// A new request id.
    pub fn id(&mut self) -> String {
        self.next += 1;
        self.next.to_string()
    }

    /// Writes one line.
    pub fn send(&mut self, message: &Value) -> Result<(), String> {
        let stdin = self
            .stdin
            .as_mut()
            .ok_or_else(|| "speech.cpp has stopped".to_string())?;
        let mut line = serde_json::to_vec(message).map_err(|e| e.to_string())?;
        line.push(b'\n');
        stdin
            .write_all(&line)
            .and_then(|()| stdin.flush())
            .map_err(|e| format!("cannot write to speech.cpp: {e}{}", self.log_tail()))
    }

    /// Sends `samples` as the `chunk` lines of request `id`, at whatever rate
    /// the request then names.
    pub fn send_audio(&mut self, id: &str, samples: &[f32]) -> Result<(), String> {
        // Four seconds of 16 kHz audio a line keeps each line short.
        for (seq, part) in samples.chunks(64_000).enumerate() {
            let pcm: Vec<u8> = part
                .iter()
                .flat_map(|x| {
                    let x = (x.clamp(-1.0, 1.0) * 32767.0).round() as i16;
                    x.to_le_bytes()
                })
                .collect();
            self.send(&json!({"type": "chunk", "id": id, "seq": seq, "pcm": base64_encode(&pcm)}))?;
        }
        Ok(())
    }

    /// Reads the answers to request `id` until its terminal message.
    pub fn answer(&mut self, id: &str) -> Result<Answer, String> {
        let mut answer = Answer::default();
        loop {
            let message = self.receive(IDLE)?;
            if message["id"].as_str() != Some(id) {
                if message["type"] == "error" {
                    return Err(format!("speech.cpp: {}", error_message(&message)));
                }
                continue;
            }
            match message["type"].as_str() {
                Some("chunk") => {
                    let bytes = message["pcm"]
                        .as_str()
                        .and_then(base64_decode)
                        .ok_or_else(|| "speech.cpp sent audio that is not base64".to_string())?;
                    answer.pcm.extend(
                        bytes
                            .chunks_exact(2)
                            .map(|b| i16::from_le_bytes([b[0], b[1]])),
                    );
                }
                Some("progress") => {}
                Some("end") => {
                    if let Value::Object(end) = message {
                        answer.end = end;
                    }
                    return Ok(answer);
                }
                Some("error") => return Err(format!("speech.cpp: {}", error_message(&message))),
                Some("cancelled") => return Err("speech.cpp cancelled the request".into()),
                _ => {}
            }
        }
    }

    fn receive(&mut self, within: Duration) -> Result<Value, String> {
        match self.lines.recv_timeout(within) {
            Ok(Ok(message)) => Ok(message),
            Ok(Err(error)) => {
                self.stop();
                Err(error)
            }
            Err(RecvTimeoutError::Timeout) => {
                self.stop();
                Err("speech.cpp did not answer in time".into())
            }
            Err(RecvTimeoutError::Disconnected) => {
                self.stop();
                Err(format!("speech.cpp stopped{}", self.log_tail()))
            }
        }
    }

    /// Whether the process is still there.
    pub fn alive(&mut self) -> bool {
        self.stdin.is_some() && matches!(self.child.try_wait(), Ok(None))
    }

    fn stop(&mut self) {
        self.stdin = None;
        let _ = self.child.kill();
        let _ = self.child.wait();
    }

    fn log_tail(&self) -> String {
        let log = self
            .log
            .lock()
            .map(|l| l.iter().cloned().collect::<Vec<_>>().join(" / "));
        match log {
            Ok(log) if !log.is_empty() => format!(": {log}"),
            _ => String::new(),
        }
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        // Closing stdin lets it finish and exit; it is stopped in any case.
        self.stop();
    }
}

fn keep_log(stderr: impl Read, log: &Mutex<VecDeque<String>>) {
    for line in BufReader::new(stderr).lines().map_while(Result::ok) {
        if let Ok(mut log) = log.lock() {
            if log.len() == LOG_LINES {
                log.pop_front();
            }
            log.push_back(line.chars().take(300).collect());
        }
    }
}

fn error_message(message: &Value) -> String {
    let error = &message["error"];
    let text = error["message"].as_str().unwrap_or("failed");
    match error["code"].as_str() {
        Some(code) => format!("{code}: {text}"),
        None => text.to_string(),
    }
}

const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub fn base64_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = (u32::from(chunk[0]) << 16)
            | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8)
            | u32::from(*chunk.get(2).unwrap_or(&0));
        for i in 0..4 {
            if i <= chunk.len() {
                out.push(ALPHABET[(n >> (18 - 6 * i) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

pub fn base64_decode(text: &str) -> Option<Vec<u8>> {
    let text = text.trim_end_matches('=');
    let mut out = Vec::with_capacity(text.len() * 3 / 4);
    let mut n = 0u32;
    let mut bits = 0;
    for c in text.bytes() {
        let value = ALPHABET.iter().position(|&a| a == c)? as u32;
        n = (n << 6) | value;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((n >> bits) as u8);
            n &= (1 << bits) - 1;
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_round_trips() {
        for text in [&b""[..], b"f", b"fo", b"foo", b"foob", b"fooba", b"foobar"] {
            let encoded = base64_encode(text);
            assert_eq!(base64_decode(&encoded).as_deref(), Some(text));
        }
        assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_decode("not base64!"), None);
    }
}
