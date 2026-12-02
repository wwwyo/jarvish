//! Just enough HTTP/1.1 to talk to an engine on this Mac. Only loopback
//! addresses are allowed, so nothing here leaves the machine.

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::Duration;

use crate::Error;

pub struct Response {
    pub status: u16,
    pub body: Vec<u8>,
}

impl Response {
    pub fn ok(self, what: &str) -> Result<Vec<u8>, Error> {
        if (200..300).contains(&self.status) {
            Ok(self.body)
        } else {
            let detail = String::from_utf8_lossy(&self.body);
            let detail: String = detail.chars().take(200).collect();
            Err(Error(format!("{what} failed ({}): {detail}", self.status)))
        }
    }
}

/// Refuses anything but this machine.
pub fn check_local(address: SocketAddr) -> Result<(), Error> {
    if address.ip().is_loopback() {
        Ok(())
    } else {
        Err(Error(format!("{address} is not on this machine")))
    }
}

pub fn request(
    name: &str,
    address: SocketAddr,
    method: &str,
    target: &str,
    content_type: Option<&str>,
    body: &[u8],
) -> Result<Response, Error> {
    check_local(address)?;
    let mut stream = TcpStream::connect_timeout(&address, Duration::from_secs(2))
        .map_err(|e| Error(format!("{name} is not running at {address} ({e})")))?;
    stream
        .set_read_timeout(Some(Duration::from_secs(120)))
        .and_then(|()| stream.set_write_timeout(Some(Duration::from_secs(30))))
        .map_err(|e| Error(format!("{name}: {e}")))?;
    let mut head = format!(
        "{method} {target} HTTP/1.1\r\nHost: {address}\r\nConnection: close\r\nContent-Length: {}\r\n",
        body.len()
    );
    if let Some(t) = content_type {
        head.push_str(&format!("Content-Type: {t}\r\n"));
    }
    head.push_str("\r\n");
    let io = |e: std::io::Error| Error(format!("{name}: {e}"));
    stream.write_all(head.as_bytes()).map_err(io)?;
    stream.write_all(body).map_err(io)?;
    let mut raw = Vec::new();
    stream.read_to_end(&mut raw).map_err(io)?;
    parse(&raw).ok_or_else(|| Error(format!("{name} sent an answer that is not HTTP")))
}

fn parse(raw: &[u8]) -> Option<Response> {
    let end = raw.windows(4).position(|w| w == b"\r\n\r\n")?;
    let head = std::str::from_utf8(&raw[..end]).ok()?;
    let mut lines = head.split("\r\n");
    let status: u16 = lines.next()?.split(' ').nth(1)?.parse().ok()?;
    let mut length = None;
    let mut chunked = false;
    for line in lines {
        let (k, v) = line.split_once(':')?;
        let v = v.trim();
        if k.eq_ignore_ascii_case("content-length") {
            length = v.parse::<usize>().ok();
        } else if k.eq_ignore_ascii_case("transfer-encoding") && v.eq_ignore_ascii_case("chunked") {
            chunked = true;
        }
    }
    let rest = &raw[end + 4..];
    let body = if chunked {
        dechunk(rest)?
    } else if let Some(n) = length {
        rest.get(..n)?.to_vec()
    } else {
        rest.to_vec()
    };
    Some(Response { status, body })
}

fn dechunk(mut data: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    loop {
        let line_end = data.windows(2).position(|w| w == b"\r\n")?;
        let size = std::str::from_utf8(&data[..line_end]).ok()?;
        let size = usize::from_str_radix(size.split(';').next()?.trim(), 16).ok()?;
        data = &data[line_end + 2..];
        if size == 0 {
            return Some(out);
        }
        out.extend_from_slice(data.get(..size)?);
        data = data.get(size + 2..)?;
    }
}

/// Percent-encodes a query value.
pub fn encode(value: &str) -> String {
    value
        .bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};
    use std::thread;

    /// A local server that answers each connection with the next canned answer
    /// and keeps what it was sent.
    pub struct FakeServer {
        pub address: SocketAddr,
        pub requests: Arc<Mutex<Vec<Vec<u8>>>>,
    }

    impl FakeServer {
        pub fn start(answers: Vec<Vec<u8>>) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let address = listener.local_addr().unwrap();
            let requests = Arc::new(Mutex::new(Vec::new()));
            let seen = requests.clone();
            thread::spawn(move || {
                for answer in answers {
                    let (mut s, _) = listener.accept().unwrap();
                    let mut got = Vec::new();
                    let mut buf = [0; 65536];
                    // Read the head, then the body by its length.
                    loop {
                        let n = s.read(&mut buf).unwrap();
                        got.extend_from_slice(&buf[..n]);
                        if let Some(end) = got.windows(4).position(|w| w == b"\r\n\r\n") {
                            let head = String::from_utf8_lossy(&got[..end]).to_lowercase();
                            let len: usize = head
                                .lines()
                                .find_map(|l| l.strip_prefix("content-length:"))
                                .map(|v| v.trim().parse().unwrap())
                                .unwrap_or(0);
                            while got.len() < end + 4 + len {
                                let n = s.read(&mut buf).unwrap();
                                got.extend_from_slice(&buf[..n]);
                            }
                            break;
                        }
                    }
                    seen.lock().unwrap().push(got);
                    s.write_all(&answer).unwrap();
                }
            });
            Self { address, requests }
        }

        pub fn request(&self, i: usize) -> String {
            String::from_utf8_lossy(&self.requests.lock().unwrap()[i]).into_owned()
        }
    }

    pub fn answer(status: u16, body: &[u8]) -> Vec<u8> {
        let mut a = format!(
            "HTTP/1.1 {status} X\r\ncontent-length: {}\r\n\r\n",
            body.len()
        )
        .into_bytes();
        a.extend_from_slice(body);
        a
    }

    #[test]
    fn chunked_answers_are_joined() {
        let r = parse(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4\r\nWiki\r\n5;x=y\r\npedia\r\n0\r\n\r\n").unwrap();
        assert_eq!(r.body, b"Wikipedia");
    }

    #[test]
    fn only_this_machine() {
        let err = request(
            "X",
            "192.168.1.2:80".parse().unwrap(),
            "GET",
            "/",
            None,
            b"",
        )
        .err()
        .unwrap();
        assert!(err.0.contains("not on this machine"));
    }

    #[test]
    fn a_closed_port_says_the_engine_is_not_running() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        drop(listener);
        let err = request("AivisSpeech", address, "GET", "/", None, b"")
            .err()
            .unwrap();
        assert!(err.0.starts_with("AivisSpeech is not running"), "{err}");
    }

    #[test]
    fn a_round_trip() {
        let server = FakeServer::start(vec![answer(201, b"made")]);
        let r = request(
            "X",
            server.address,
            "POST",
            "/a?b=c",
            Some("application/json"),
            b"{}",
        )
        .unwrap();
        assert_eq!((r.status, r.body.as_slice()), (201, &b"made"[..]));
        let sent = server.request(0);
        assert!(sent.starts_with("POST /a?b=c HTTP/1.1\r\n"), "{sent}");
        assert!(sent.contains("Content-Type: application/json\r\n"));
        assert!(sent.ends_with("\r\n\r\n{}"));
    }

    #[test]
    fn query_values_are_encoded() {
        assert_eq!(
            encode("こんにちは a&b"),
            "%E3%81%93%E3%82%93%E3%81%AB%E3%81%A1%E3%81%AF%20a%26b"
        );
    }
}
