// Edge TTS 哑管道（对齐 Electron tts-service.js）：自定义 Origin/UA 握手 + WS 帧透传。
// 协议状态机（turn.end / 请求排队）在 shared 的 EdgeSynthesisSession；本模块只搬字节：
// open → channelId，send(text) → 文本帧，frame 事件回推 audio(base64)/text/close。
use base64::Engine as _;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Emitter};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::http::Request;
use tokio_tungstenite::tungstenite::Message;

use crate::share_cmd::random_hex;

const EDGE_ORIGIN: &str = "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold";
const EDGE_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0";

enum Command {
    Text(String),
    Close,
}

struct TtsState {
    channels: HashMap<String, mpsc::UnboundedSender<Command>>,
}

impl TtsState {
    fn new() -> Self {
        Self { channels: HashMap::new() }
    }
}

static STATE: OnceLock<Arc<Mutex<TtsState>>> = OnceLock::new();
fn state() -> &'static Arc<Mutex<TtsState>> {
    STATE.get_or_init(|| Arc::new(Mutex::new(TtsState::new())))
}

#[tauri::command]
pub async fn tts_open(app: AppHandle, url: String) -> Value {
    if !url.starts_with("wss://") {
        return json!({ "ok": false, "error": "zplayer:tts:open: 需要 wss 地址" });
    }
    let host = url::Url::parse(&url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_string))
        .unwrap_or_default();
    if host.is_empty() {
        return json!({ "ok": false, "error": "TTS 地址无效" });
    }
    let request = Request::builder()
        .uri(&url)
        .header("Host", host)
        .header("Origin", EDGE_ORIGIN)
        .header("User-Agent", EDGE_UA)
        .header("Pragma", "no-cache")
        .header("Cache-Control", "no-cache")
        .header("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8")
        .body(())
        .map_err(|e| e.to_string());
    let request = match request {
        Ok(r) => r,
        Err(e) => return json!({ "ok": false, "error": e }),
    };
    // 默认 TLS connector（rustls-webpki-roots）；不走系统代理设置以外的特殊配置。
    let stream = match tokio_tungstenite::connect_async_tls_with_config(request, None, false, None).await {
        Ok((stream, _)) => stream,
        Err(e) => return json!({ "ok": false, "error": format!("Edge TTS 握手失败: {e}") }),
    };
    let channel_id = random_hex(16);
    let (tx, mut rx) = mpsc::unbounded_channel::<Command>();
    if let Ok(mut guard) = state().lock() {
        guard.channels.insert(channel_id.clone(), tx);
    }
    let cid = channel_id.clone();
    let app_reader = app.clone();
    let state_for_task = state().clone();
    tokio::spawn(async move {
        let (mut sink, mut source) = stream.split();
        let writer = tokio::spawn(async move {
            while let Some(cmd) = rx.recv().await {
                let msg = match cmd {
                    Command::Text(text) => Message::Text(text.into()),
                    Command::Close => {
                        let _ = sink.send(Message::Close(None)).await;
                        break;
                    }
                };
                if sink.send(msg).await.is_err() {
                    break;
                }
            }
        });
        while let Some(result) = source.next().await {
            match result {
                Ok(Message::Text(text)) => {
                    let _ = app_reader.emit("zplayer:tts:frame", json!({
                        "channelId": cid,
                        "frame": { "type": "text", "text": text.as_str() },
                    }));
                }
                Ok(Message::Binary(bytes)) => {
                    let data = base64::engine::general_purpose::STANDARD.encode(&bytes);
                    let _ = app_reader.emit("zplayer:tts:frame", json!({
                        "channelId": cid,
                        "frame": { "type": "audio", "data": data },
                    }));
                }
                // Ping 由 tungstenite 在读循环中自动排队 Pong
                Ok(Message::Close(_)) => break,
                Ok(_) => {}
                Err(e) => {
                    let _ = app_reader.emit("zplayer:tts:frame", json!({
                        "channelId": cid,
                        "frame": { "type": "close", "reason": e.to_string() },
                    }));
                    break;
                }
            }
        }
        writer.abort();
        if let Ok(mut guard) = state_for_task.lock() {
            guard.channels.remove(&cid);
        }
    });
    json!({ "ok": true, "channelId": channel_id })
}

#[tauri::command]
pub async fn tts_send(channel_id: String, text: String) -> Value {
    let tx = state()
        .lock()
        .ok()
        .and_then(|g| g.channels.get(&channel_id).cloned());
    match tx {
        Some(tx) if tx.send(Command::Text(text)).is_ok() => json!({ "ok": true }),
        _ => json!({ "ok": false, "error": "TTS 通道不存在（可能已关闭）" }),
    }
}

#[tauri::command]
pub async fn tts_close(channel_id: String) -> Value {
    let tx = state()
        .lock()
        .ok()
        .and_then(|mut g| g.channels.remove(&channel_id));
    if let Some(tx) = tx {
        let _ = tx.send(Command::Close);
    }
    json!({ "ok": true })
}
