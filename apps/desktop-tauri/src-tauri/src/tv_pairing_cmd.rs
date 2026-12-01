// TV 局域网一键配对（对齐 Electron tv-pairing-server.js）。
// PIN 由渲染层生成，主进程只拿加密后的 zpcfg3 载荷：校验 PIN 成功后才把载荷交给 TV。
// UDP 50123 广播 announce（含 port/instanceId/TTL），TV 也可主动发 discover 查询。
use serde_json::{json, Value};
use std::net::{Ipv4Addr, SocketAddr, UdpSocket};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

use crate::local_http::{accept_loop, bind_window, respond_json};
use crate::share_cmd::random_hex;

const SERVICE_NAME: &str = "zplayer-desktop-tv-pair";
const DISCOVER_PORT: u16 = 50123;
const HTTP_PORT_START: u16 = 29090;
const HTTP_PORT_END: u16 = 29099;
const MAX_PIN_ATTEMPTS: u32 = 5;
const MAX_BODY_BYTES: usize = 64 * 1024;

struct PairingState {
    pin: String,
    payload: String,
    port: u16,
    instance_id: String,
    expires_at: u64,
    failed_attempts: u32,
    broadcast_error: String,
    stop_reason: String,
}

impl PairingState {
    fn new() -> Self {
        Self {
            pin: String::new(), payload: String::new(), port: 0, instance_id: String::new(),
            expires_at: 0, failed_attempts: 0, broadcast_error: String::new(), stop_reason: String::new(),
        }
    }
    fn running(&self) -> bool {
        self.port != 0 && now_ms() < self.expires_at
    }
}

static STATE: OnceLock<Arc<Mutex<PairingState>>> = OnceLock::new();
fn state() -> &'static Arc<Mutex<PairingState>> {
    STATE.get_or_init(|| Arc::new(Mutex::new(PairingState::new())))
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn status_value() -> Value {
    match state().lock() {
        Ok(g) if g.running() => json!({
            "running": true,
            "pin": g.pin,
            "port": g.port,
            "instanceId": g.instance_id,
            "expiresAt": g.expires_at,
            "addresses": lan_addresses(),
            "broadcastError": g.broadcast_error,
        }),
        Ok(g) => json!({
            "running": false,
            "stopReason": g.stop_reason,
            "broadcastError": g.broadcast_error,
        }),
        Err(_) => json!({ "running": false }),
    }
}

fn lan_addresses() -> Vec<String> {
    let mut out = Vec::new();
    // UDP connect 选默认路由出口（与分享服务同口径）
    for target in ["8.8.8.8:80", "192.168.1.1:80"] {
        if let Ok(socket) = UdpSocket::bind("0.0.0.0:0") {
            if socket.connect(target).is_ok() {
                if let Ok(addr) = socket.local_addr() {
                    let ip = addr.ip();
                    if ip.is_ipv4() && !ip.is_loopback() {
                        let s = ip.to_string();
                        if !out.contains(&s) {
                            out.push(s);
                        }
                    }
                }
            }
        }
    }
    out
}

fn announce_json(ttl_ms: u64) -> String {
    let g = match state().lock() {
        Ok(g) => g,
        Err(_) => return String::new(),
    };
    json!({
        "service": SERVICE_NAME,
        "version": 1,
        "port": g.port,
        "instanceId": g.instance_id,
        "expiresAt": g.expires_at,
        "ttlMs": ttl_ms,
    })
    .to_string()
}

fn start_broadcast(socket: UdpSocket) {
    let _ = socket.set_broadcast(true);
    let _ = socket.set_read_timeout(Some(Duration::from_millis(500)));
    let broadcast = SocketAddr::from((Ipv4Addr::BROADCAST, DISCOVER_PORT));
    std::thread::spawn(move || {
        loop {
            let ttl = {
                let g = match state().lock() {
                    Ok(g) => g,
                    Err(_) => break,
                };
                if !g.running() {
                    break;
                }
                g.expires_at.saturating_sub(now_ms())
            };
            let announce = announce_json(ttl);
            if !announce.is_empty() {
                let _ = socket.send_to(announce.as_bytes(), broadcast);
            }
            // 应答 TV 主动发现
            let mut buf = [0u8; 2048];
            if let Ok((len, from)) = socket.recv_from(&mut buf) {
                let text = String::from_utf8_lossy(&buf[..len]);
                if text.contains(SERVICE_NAME) && text.contains("discover") && !announce.is_empty() {
                    let _ = socket.send_to(announce.as_bytes(), from);
                }
            }
            std::thread::sleep(Duration::from_secs(2));
        }
    });
}

fn emit_event(app: &AppHandle, event: Value) {
    let _ = app.emit("tv-pairing:event", event);
}

#[tauri::command]
pub fn tv_pairing_start(app: AppHandle, payload: String, pin: String) -> Value {
    if !payload.starts_with("zpcfg3:") || payload.len() > MAX_BODY_BYTES {
        return json!({ "running": false, "error": "配对配置无效，请重新发起" });
    }
    if !pin.chars().count().eq(&6) || !pin.chars().all(|c| c.is_ascii_digit()) {
        return json!({ "running": false, "error": "PIN 格式无效" });
    }
    let (listener, port) = match bind_window(HTTP_PORT_START, HTTP_PORT_END, "0.0.0.0") {
        Ok(v) => v,
        Err(e) => return json!({ "running": false, "error": e }),
    };
    let instance_id = random_hex(8);
    let expires_at = now_ms() + 5 * 60 * 1000;
    {
        let mut g = match state().lock() {
            Ok(g) => g,
            Err(e) => return json!({ "running": false, "error": e.to_string() }),
        };
        g.pin = pin;
        g.payload = payload;
        g.port = port;
        g.instance_id = instance_id;
        g.expires_at = expires_at;
        g.failed_attempts = 0;
        g.broadcast_error.clear();
        g.stop_reason.clear();
    }
    let app_http = app.clone();
    std::thread::spawn(move || {
        accept_loop(listener, move |req, stream| {
            let head = req.method.eq_ignore_ascii_case("HEAD");
            if req.path == "/zplayer-tv/info" && req.method == "GET" {
                let info = state().lock().map(|g| json!({
                    "service": SERVICE_NAME,
                    "instanceId": g.instance_id,
                    "expiresAt": g.expires_at,
                })).unwrap_or_else(|_| json!({}));
                respond_json(stream, 200, &info, head, &[]);
                return;
            }
            if req.path == "/zplayer-tv/pair" && req.method == "POST" {
                let body: Value = serde_json::from_str(&req.body).unwrap_or(json!({}));
                let mut too_many = false;
                let mut wrong = false;
                let mut payload = String::new();
                {
                    let mut g = match state().lock() {
                        Ok(g) => g,
                        Err(_) => {
                            respond_json(stream, 500, &json!({ "error": "服务内部错误" }), head, &[]);
                            return;
                        }
                    };
                    if g.failed_attempts >= MAX_PIN_ATTEMPTS || !g.running() {
                        too_many = true;
                    } else if body.get("pin").and_then(Value::as_str).unwrap_or("") != g.pin {
                        g.failed_attempts += 1;
                        wrong = true;
                        if g.failed_attempts >= MAX_PIN_ATTEMPTS {
                            g.stop_reason = "too-many-attempts".into();
                            g.port = 0;
                        }
                    } else {
                        payload = g.payload.clone();
                    }
                }
                if too_many {
                    respond_json(stream, 429, &json!({ "error": "尝试次数过多，请重新发起配对" }), head, &[]);
                    return;
                }
                if wrong {
                    respond_json(stream, 401, &json!({ "error": "PIN 不正确" }), head, &[]);
                    return;
                }
                let device = body.get("deviceName").and_then(Value::as_str).unwrap_or("").to_string();
                respond_json(stream, 200, &json!({ "payload": payload }), head, &[]);
                emit_event(&app_http, json!({
                    "type": "completed",
                    "deviceName": device,
                    "address": req.header("x-forwarded-for").unwrap_or(""),
                    "status": status_value(),
                }));
                stop_inner("completed");
                return;
            }
            respond_json(stream, 404, &json!({ "error": "not found" }), head, &[]);
        });
    });
    // UDP 发现：50123 被占用则退化随机口（纯广播）
    let udp = match UdpSocket::bind(("0.0.0.0", DISCOVER_PORT)) {
        Ok(s) => s,
        Err(_) => match UdpSocket::bind(("0.0.0.0", 0)) {
            Ok(s) => s,
            Err(e) => {
                if let Ok(mut g) = state().lock() {
                    g.broadcast_error = e.to_string();
                }
                return status_value();
            }
        },
    };
    start_broadcast(udp);
    emit_event(&app, json!({ "type": "started", "status": status_value() }));
    status_value()
}

fn stop_inner(reason: &str) {
    if let Ok(mut g) = state().lock() {
        g.stop_reason = reason.to_string();
        g.port = 0;
        g.pin.clear();
        g.payload.clear();
    }
}

#[tauri::command]
pub fn tv_pairing_stop(app: AppHandle) -> Value {
    stop_inner("stopped");
    emit_event(&app, json!({ "type": "stopped", "reason": "stopped", "status": status_value() }));
    status_value()
}

#[tauri::command]
pub fn tv_pairing_status() -> Value {
    status_value()
}
