// 本机服务共用 HTTP/1.1 骨架（TVBox / 扩展桥 / TV 配对）。
// 只解析请求行、头与短 body，写固定响应；不做通用 HTTP 服务器，避免为四个小服务
// 引入新依赖。裸 TcpStream 在独立线程处理，handler 由各服务提供。
use serde_json::Value;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::Arc;

pub struct Request {
    pub method: String,
    pub path: String,
    pub query: HashMap<String, String>,
    pub headers: HashMap<String, String>,
    pub body: String,
}

impl Request {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.get(&name.to_ascii_lowercase()).map(String::as_str)
    }
}

pub fn parse_request(stream: &mut TcpStream, max_body: usize) -> Option<Request> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    let header_end = loop {
        let n = stream.read(&mut chunk).ok()?;
        if n == 0 {
            if buf.is_empty() {
                return None;
            }
            break buf.len();
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos + 4;
        }
        if buf.len() > 64 * 1024 {
            break buf.len();
        }
    };
    let head = String::from_utf8_lossy(&buf[..header_end]);
    let mut lines = head.split("\r\n");
    let mut parts = lines.next()?.split_whitespace();
    let method = parts.next()?.to_string();
    let target = parts.next()?.to_string();
    let mut headers = HashMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }
    let (path, query) = match url::Url::parse(&format!("http://localhost{target}")) {
        Ok(u) => {
            let map = u
                .query_pairs()
                .map(|(k, v)| (k.into_owned(), v.into_owned()))
                .collect();
            (u.path().to_string(), map)
        }
        Err(_) => (target.clone(), HashMap::new()),
    };
    let content_len = headers
        .get("content-length")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(0)
        .min(max_body);
    let mut body = buf[header_end..].to_vec();
    while body.len() < content_len {
        let n = stream.read(&mut chunk).ok()?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&chunk[..n]);
    }
    body.truncate(content_len);
    Some(Request {
        method,
        path,
        query,
        headers,
        body: String::from_utf8_lossy(&body).into_owned(),
    })
}

pub fn respond(
    stream: &mut TcpStream,
    status: u16,
    reason: &str,
    content_type: &str,
    extra: &[(&str, &str)],
    body: &[u8],
    head: bool,
) {
    let mut out = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n",
        body.len()
    );
    for (k, v) in extra {
        out.push_str(&format!("{k}: {v}\r\n"));
    }
    out.push_str("\r\n");
    let _ = stream.write_all(out.as_bytes());
    if !head {
        let _ = stream.write_all(body);
    }
    let _ = stream.flush();
}

pub fn respond_json(stream: &mut TcpStream, status: u16, value: &Value, head: bool, extra: &[(&str, &str)]) {
    let body = serde_json::to_vec(value).unwrap_or_else(|_| b"{}".to_vec());
    respond(stream, status, if status == 200 { "OK" } else { "Error" }, "application/json; charset=utf-8", extra, &body, head);
}

pub fn bind_window(start: u16, end: u16, host: &str) -> Result<(Arc<TcpListener>, u16), String> {
    for port in start..=end {
        if let Ok(listener) = TcpListener::bind((host, port)) {
            let port = listener.local_addr().map_err(|e| e.to_string())?.port();
            return Ok((Arc::new(listener), port));
        }
    }
    Err(format!("端口窗口 {start}-{end} 均被占用"))
}

pub fn accept_loop<F>(listener: Arc<TcpListener>, handler: F)
where
    F: Fn(Request, &mut TcpStream) + Send + Sync + 'static,
{
    let handler = Arc::new(handler);
    for stream in listener.incoming() {
        if let Ok(mut stream) = stream {
            let handler = handler.clone();
            let _ = std::thread::spawn(move || {
                if let Some(req) = parse_request(&mut stream, 1024 * 1024) {
                    handler(req, &mut stream);
                }
            });
        } else {
            break;
        }
    }
}
