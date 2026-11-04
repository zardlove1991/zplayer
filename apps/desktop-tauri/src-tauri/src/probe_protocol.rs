use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use tauri::http::{Request, Response, StatusCode, header};

const MAX_PROBE_FILE_BYTES: u64 = 64 * 1024 * 1024;

pub fn parse_byte_range(value: Option<&str>, len: u64) -> Option<(u64, u64)> {
    let spec = value?.strip_prefix("bytes=")?;
    if spec.contains(',') || len == 0 { return None; }
    if let Some(suffix) = spec.strip_prefix('-') {
        let count = suffix.parse::<u64>().ok()?;
        if count == 0 { return None; }
        let start = len.saturating_sub(count);
        return Some((start, len - 1));
    }
    let (start, end) = spec.split_once('-')?;
    let start = start.parse::<u64>().ok()?;
    if start >= len { return None; }
    let end = if end.is_empty() { len - 1 } else { end.parse::<u64>().ok()?.min(len - 1) };
    if end < start { return None; }
    Some((start, end))
}

fn response(status: StatusCode, len: u64, body: Vec<u8>, content_range: Option<String>) -> Response<Vec<u8>> {
    let mut builder = Response::builder()
        .status(status)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, len.to_string())
        .header(header::CONTENT_TYPE, "video/mp4")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::CACHE_CONTROL, "no-store");
    if let Some(value) = content_range {
        builder = builder.header(header::CONTENT_RANGE, value);
    }
    builder.body(body).expect("valid probe response")
}

pub fn serve_probe_media(request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    if request.uri().path() != "/media" {
        return response(StatusCode::NOT_FOUND, 0, Vec::new(), None);
    }
    if request.method() != tauri::http::Method::GET && request.method() != tauri::http::Method::HEAD {
        return response(StatusCode::METHOD_NOT_ALLOWED, 0, Vec::new(), None);
    }
    let path = match std::env::var("ZPLAYER_PROBE_MEDIA") {
        Ok(value) if !value.is_empty() => value,
        _ => return response(StatusCode::SERVICE_UNAVAILABLE, 0, Vec::new(), None),
    };
    let mut file = match File::open(&path) {
        Ok(file) => file,
        Err(_) => return response(StatusCode::NOT_FOUND, 0, Vec::new(), None),
    };
    let len = match file.metadata() {
        Ok(meta) if meta.len() <= MAX_PROBE_FILE_BYTES => meta.len(),
        Ok(_) => return response(StatusCode::PAYLOAD_TOO_LARGE, 0, Vec::new(), None),
        Err(_) => return response(StatusCode::INTERNAL_SERVER_ERROR, 0, Vec::new(), None),
    };
    let range_header = request.headers().get(header::RANGE).and_then(|v| v.to_str().ok());
    let range = match range_header {
        Some(value) => match parse_byte_range(Some(value), len) {
            Some(range) => Some(range),
            None => return response(StatusCode::RANGE_NOT_SATISFIABLE, 0, Vec::new(), Some(format!("bytes */{len}"))),
        },
        None => None,
    };
    let (start, end) = range.unwrap_or((0, len.saturating_sub(1)));
    let body_len = if len == 0 { 0 } else { end - start + 1 };
    let mut body = Vec::new();
    if request.method() != tauri::http::Method::HEAD {
        if let Err(_) = file.seek(SeekFrom::Start(start)) {
            return response(StatusCode::INTERNAL_SERVER_ERROR, 0, Vec::new(), None);
        }
        body = vec![0; body_len as usize];
        if let Err(_) = file.read_exact(&mut body) {
            return response(StatusCode::INTERNAL_SERVER_ERROR, 0, Vec::new(), None);
        }
    }
    let status = if range.is_some() { StatusCode::PARTIAL_CONTENT } else { StatusCode::OK };
    let content_range = range.map(|(s, e)| format!("bytes {s}-{e}/{len}"));
    response(status, body_len, body, content_range)
}

#[cfg(test)]
mod tests {
    use super::parse_byte_range;

    #[test]
    fn parses_open_and_suffix_ranges() {
        assert_eq!(parse_byte_range(Some("bytes=2-5"), 10), Some((2, 5)));
        assert_eq!(parse_byte_range(Some("bytes=6-"), 10), Some((6, 9)));
        assert_eq!(parse_byte_range(Some("bytes=-3"), 10), Some((7, 9)));
    }

    #[test]
    fn rejects_invalid_or_multiple_ranges() {
        assert_eq!(parse_byte_range(Some("bytes=8-3"), 10), None);
        assert_eq!(parse_byte_range(Some("bytes=0-1,3-4"), 10), None);
        assert_eq!(parse_byte_range(Some("bytes=10-"), 10), None);
    }
}
