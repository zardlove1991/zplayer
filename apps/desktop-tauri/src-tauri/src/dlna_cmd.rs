// DLNA 投屏控制端（对齐 Electron dlna-service.js）：SSDP 发现 MediaRenderer +
// UPnP AVTransport SOAP（Set/Play/Pause/Stop/Seek）。
// v1 边界同 Electron：仅支持电视可直接拉取的公网 http(s) URL，本地代理流不可投。
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::UdpSocket;
use std::time::{Duration, Instant};

use crate::http_cmd::HTTP_CLIENT;

const SSDP_ADDR: &str = "239.255.255.250:1900";
const SEARCH_ST: &str = "urn:schemas-upnp-org:device:MediaRenderer:1";
const SEARCH_TIMEOUT: Duration = Duration::from_secs(3);

fn header_map(text: &str) -> HashMap<String, String> {
    text.lines()
        .filter_map(|line| line.split_once(':'))
        .map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_string()))
        .collect()
}

fn ssdp_search() -> Vec<HashMap<String, String>> {
    let Ok(socket) = UdpSocket::bind("0.0.0.0:0") else { return Vec::new() };
    let _ = socket.set_read_timeout(Some(Duration::from_millis(300)));
    let _ = socket.set_multicast_ttl_v4(2);
    let msg = [
        "M-SEARCH * HTTP/1.1",
        "HOST: 239.255.255.250:1900",
        &format!("ST: {SEARCH_ST}"),
        "MAN: \"ssdp:discover\"",
        "MX: 2",
        "",
        "",
    ]
    .join("\r\n");
    if socket.send_to(msg.as_bytes(), SSDP_ADDR).is_err() {
        return Vec::new();
    }
    let mut found: HashMap<String, HashMap<String, String>> = HashMap::new();
    let deadline = Instant::now() + SEARCH_TIMEOUT;
    let mut buf = [0u8; 8192];
    while Instant::now() < deadline {
        match socket.recv_from(&mut buf) {
            Ok((len, _)) => {
                let text = String::from_utf8_lossy(&buf[..len]);
                if !text.to_ascii_lowercase().starts_with("http/1.1 200")
                    && !text.to_ascii_lowercase().starts_with("http/1.0 200")
                {
                    continue;
                }
                let headers = header_map(&text);
                let Some(location) = headers.get("location").cloned() else { continue };
                if !location.starts_with("http://") && !location.starts_with("https://") {
                    continue;
                }
                found.entry(location.clone()).or_insert_with(|| {
                    let mut h = headers;
                    h.insert("location".into(), location);
                    h
                });
            }
            Err(_) => continue,
        }
    }
    found.into_values().collect()
}

fn tag_value(text: &str, tag: &str) -> String {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let Some(start) = text.to_ascii_lowercase().find(&open.to_ascii_lowercase()) else {
        return String::new();
    };
    let value_start = start + open.len();
    let Some(end) = text[value_start..].to_ascii_lowercase().find(&close.to_ascii_lowercase()) else {
        return String::new();
    };
    text[value_start..value_start + end].trim().to_string()
}

async fn fetch_desc(location: &str) -> Result<Value, String> {
    let response = HTTP_CLIENT
        .get(location)
        .timeout(Duration::from_secs(5))
        .send()
        .await
        .map_err(|e| format!("设备描述拉取失败：{e}"))?;
    let body = response.text().await.map_err(|e| e.to_string())?;
    if body.to_ascii_lowercase().contains("<!doctype") {
        return Err("设备描述含 DOCTYPE，已拒绝解析".into());
    }
    let lower = body.to_ascii_lowercase();
    let mut control_url = String::new();
    let mut from = 0usize;
    while let Some(pos) = lower[from..].find("<service>") {
        let start = from + pos;
        let Some(end_rel) = lower[start..].find("</service>") else { break };
        let end = start + end_rel + "</service>".len();
        let block = &body[start..end];
        if block.to_ascii_lowercase().contains("avtransport") {
            control_url = tag_value(block, "controlURL");
            break;
        }
        from = end;
    }
    if control_url.is_empty() {
        return Err("设备无 AVTransport 服务（非 DLNA 渲染器？）".into());
    }
    let base = url::Url::parse(location).map_err(|e| e.to_string())?;
    let base_dir = format!(
        "{}://{}{}/",
        base.scheme(),
        base.host_str().unwrap_or(""),
        base.path().rsplit_once('/').map(|(p, _)| p).unwrap_or("")
    );
    let abs = url::Url::parse(&base_dir)
        .ok()
        .and_then(|b| b.join(&control_url).ok())
        .map(|u| u.to_string())
        .unwrap_or(control_url);
    Ok(json!({
        "friendlyName": tag_value(&body, "friendlyName"),
        "controlURL": abs,
    }))
}

fn escape_xml(raw: &str) -> String {
    raw.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

async fn av_transport(control_url: &str, action: &str, url: &str, title: &str, target: &str) -> Result<(), String> {
    let (name, args) = match action {
        "Set" => (
            "SetAVTransportURI",
            format!(
                "<InstanceID>0</InstanceID><CurrentURI>{}</CurrentURI><CurrentURIMetaData></CurrentURIMetaData>",
                escape_xml(url)
            ),
        ),
        "Play" => ("Play", "<InstanceID>0</InstanceID><Speed>1</Speed>".to_string()),
        "Pause" => ("Pause", "<InstanceID>0</InstanceID>".to_string()),
        "Stop" => ("Stop", "<InstanceID>0</InstanceID>".to_string()),
        "Seek" => (
            "Seek",
            format!(
                "<InstanceID>0</InstanceID><Unit>REL_TIME</Unit><Target>{}</Target>",
                escape_xml(target)
            ),
        ),
        _ => return Err(format!("未知 AVTransport 动作：{action}")),
    };
    let _ = title; // DIDL-Lite 元数据留空，与 Electron 一致
    let soap = format!(
        "<?xml version=\"1.0\" encoding=\"utf-8\"?><s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\" s:encodingStyle=\"http://schemas.xmlsoap.org/soap/encoding/\"><s:Body><u:{name} xmlns:u=\"urn:schemas-upnp-org:service:AVTransport:1\">{args}</u:{name}></s:Body></s:Envelope>"
    );
    let response = HTTP_CLIENT
        .post(control_url)
        .header("Content-Type", "text/xml; charset=\"utf-8\"")
        .header("SOAPAction", format!("\"urn:schemas-upnp-org:service:AVTransport:1#{name}\""))
        .body(soap)
        .timeout(Duration::from_secs(8))
        .send()
        .await
        .map_err(|e| format!("SOAP 请求失败：{e}"))?;
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    if !status.is_success() || body.to_ascii_lowercase().contains("fault") {
        return Err(format!("设备拒绝控制请求：HTTP {} {}", status.as_u16(), &body[..body.len().min(200)]));
    }
    Ok(())
}

#[tauri::command]
pub async fn dlna_search() -> Value {
    let devices = tauri::async_runtime::spawn_blocking(ssdp_search).await.unwrap_or_default();
    let mut detailed = Vec::new();
    for device in devices {
        let Some(location) = device.get("location").cloned() else { continue };
        match fetch_desc(&location).await {
            Ok(mut desc) => {
                desc["location"] = json!(location);
                desc["usn"] = json!(device.get("usn").cloned().unwrap_or_default());
                desc["server"] = json!(device.get("server").cloned().unwrap_or_default());
                detailed.push(desc);
            }
            Err(_) => continue,
        }
    }
    json!({ "ok": true, "devices": detailed })
}

#[tauri::command]
pub async fn dlna_cast(control_url: String, url: String, title: Option<String>) -> Value {
    if !control_url.starts_with("http://") && !control_url.starts_with("https://") {
        return json!({ "ok": false, "error": "设备 controlURL 非法" });
    }
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return json!({ "ok": false, "error": "仅支持投屏公网 http(s) 直链" });
    }
    if let Err(e) = av_transport(&control_url, "Set", &url, title.as_deref().unwrap_or(""), "").await {
        return json!({ "ok": false, "error": e });
    }
    match av_transport(&control_url, "Play", "", "", "").await {
        Ok(_) => json!({ "ok": true }),
        Err(e) => json!({ "ok": false, "error": e }),
    }
}

#[tauri::command]
pub async fn dlna_control(control_url: String, action: String, position_seconds: Option<i64>) -> Value {
    if !control_url.starts_with("http://") && !control_url.starts_with("https://") {
        return json!({ "ok": false, "error": "设备 controlURL 非法" });
    }
    let target = if action == "Seek" {
        let sec = position_seconds.unwrap_or(0).max(0);
        format!("{:02}:{:02}:{:02}", sec / 3600, (sec % 3600) / 60, sec % 60)
    } else {
        String::new()
    };
    match av_transport(&control_url, &action, "", "", &target).await {
        Ok(_) => json!({ "ok": true }),
        Err(e) => json!({ "ok": false, "error": e }),
    }
}
