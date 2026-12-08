// 本地 HTTP 代理探测（对齐 Electron ipc-fetch-service.js 的 tmdbProxyProbe）。
//
// 国内直连 api.themoviedb.org / image.tmdb.org / github.com 被墙，用户通常开着 Clash 等
// 代理但没开「系统代理」开关。Electron 壳在主进程探测常见端口并给 undici 挂 ProxyAgent；
// Tauri 壳此前只有 reqwest 的 system-proxy（要求系统代理开关打开），这里补齐同样的探测。
//
// 决策面仍在渲染层：某个 host 要不要走代理由 host-policy.js 的 hostNeedsProxy 判定，
// 经 http_fetch 的 use_proxy 字段传进来 —— Rust 不建第二份域名表（单一事实源）。
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use url::Url;

/// 常见本地 HTTP 代理端口（与 Electron TMDB_PROXY_PORTS 逐条一致）
const PROXY_PORTS: [u16; 7] = [7890, 7897, 10809, 2080, 33210, 20171, 8889];
/// CONNECT 握手验证目标：端口必须真能代理到 TMDB API 才算可用（避免把本地别的服务当代理）
const PROBE_TARGET: &str = "api.themoviedb.org:443";
const PROBE_TIMEOUT: Duration = Duration::from_millis(1500);
/// 命中缓存 TTL（Electron TMDB_PROXY_TTL_MS）
const HIT_TTL: Duration = Duration::from_secs(60);
/// 全扫描未命中的冷却（Electron TMDB_PROXY_MISS_TTL_MS）：代理没开时不至于每个请求都扫 7 个端口
const MISS_TTL: Duration = Duration::from_secs(30);

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProxyTarget {
    pub host: String,
    pub port: u16,
}

impl ProxyTarget {
    fn key(&self) -> String {
        format!("{}:{}", self.host, self.port)
    }
}

struct Cache {
    hit: Option<(ProxyTarget, Instant)>,
    miss_at: Option<Instant>,
}

static CACHE: LazyLock<Mutex<Cache>> = LazyLock::new(|| {
    Mutex::new(Cache {
        hit: None,
        miss_at: None,
    })
});

/// 单飞：并发请求只探一轮（Electron 用 _tmdbProxyProbe promise 同语义）
static PROBE_LOCK: LazyLock<tokio::sync::Mutex<()>> = LazyLock::new(|| tokio::sync::Mutex::new(()));

/// 挂代理的 client 按 host:port 缓存复用连接池（探测切端口后旧 client 不能继续用）
static PROXY_CLIENTS: LazyLock<Mutex<HashMap<String, reqwest::Client>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

enum Cached {
    Hit(ProxyTarget),
    Miss,
    Stale,
}

fn cache_lookup() -> Cached {
    let cache = CACHE.lock().unwrap();
    if let Some((target, at)) = &cache.hit {
        if at.elapsed() < HIT_TTL {
            return Cached::Hit(target.clone());
        }
    }
    if let Some(at) = cache.miss_at {
        if at.elapsed() < MISS_TTL {
            return Cached::Miss;
        }
    }
    Cached::Stale
}

/// 解析单个代理地址：http://host:port / host:port / http://host（缺省 80）。
/// 只认 http/https（与 Electron 候选收集同口径），解析失败返回 None。
pub fn parse_proxy_addr(raw: &str) -> Option<ProxyTarget> {
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }
    let normalized = if raw.contains("://") {
        raw.to_string()
    } else {
        format!("http://{raw}")
    };
    let url = Url::parse(&normalized).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    let host = url.host_str()?.to_string();
    let port = url.port().unwrap_or(80);
    Some(ProxyTarget { host, port })
}

/// 解析 Windows 系统代理的 ProxyServer 值：127.0.0.1:7890;http=127.0.0.1:7891。
/// 含 = 的是「按协议覆盖」项，Electron 侧同样跳过（只取全局项）。
pub fn parse_proxy_server_list(raw: &str) -> Vec<ProxyTarget> {
    raw.split(';')
        .map(str::trim)
        .filter(|part| !part.is_empty() && !part.contains('='))
        .filter_map(parse_proxy_addr)
        .collect()
}

fn push_unique(list: &mut Vec<ProxyTarget>, target: ProxyTarget) {
    if !list.iter().any(|c| *c == target) {
        list.push(target);
    }
}

/// 读 Windows 注册表固定子键的单个值（reg.exe + 参数数组直传，无 shell、无用户输入参与）。
/// 值行形态：    ProxyServer    REG_SZ    127.0.0.1:7890
#[cfg(windows)]
fn reg_query(subkey: &str, name: &str) -> Option<String> {
    let out = std::process::Command::new("reg")
        .args(["query", subkey, "/v", name])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    for line in text.lines() {
        let tokens: Vec<&str> = line.split_whitespace().collect();
        // 至少「名字 REG_类型 值」三段，且第一段就是目标值名（避免匹配到子键路径行）
        if tokens.len() >= 3 && tokens[0].eq_ignore_ascii_case(name) && tokens[1].starts_with("REG_") {
            return Some(tokens[tokens.len() - 1].to_string());
        }
    }
    None
}

/// Windows 系统代理（代理软件开了「系统代理」开关时 ProxyEnable=1）。
#[cfg(windows)]
fn windows_system_proxies() -> Vec<ProxyTarget> {
    const SUBKEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings";
    let enabled = reg_query(SUBKEY, "ProxyEnable")
        .map(|v| v.to_ascii_lowercase().contains("0x1"))
        .unwrap_or(false);
    if !enabled {
        return Vec::new();
    }
    reg_query(SUBKEY, "ProxyServer")
        .map(|v| parse_proxy_server_list(&v))
        .unwrap_or_default()
}

/// 候选代理：固定常见端口 + 环境变量 + Windows 系统代理（顺序与 Electron 一致）。
pub fn candidates() -> Vec<ProxyTarget> {
    let mut list: Vec<ProxyTarget> = PROXY_PORTS
        .iter()
        .map(|port| ProxyTarget {
            host: "127.0.0.1".to_string(),
            port: *port,
        })
        .collect();
    for key in [
        "HTTPS_PROXY",
        "https_proxy",
        "HTTP_PROXY",
        "http_proxy",
        "ALL_PROXY",
        "all_proxy",
    ] {
        if let Ok(value) = std::env::var(key) {
            if let Some(target) = parse_proxy_addr(&value) {
                push_unique(&mut list, target);
            }
        }
    }
    #[cfg(windows)]
    for target in windows_system_proxies() {
        push_unique(&mut list, target);
    }
    list
}

/// CONNECT 握手验证：端口必须能代理到 PROBE_TARGET 才算可用。
async fn probe_one(target: &ProxyTarget) -> bool {
    let addr = target.key();
    let mut stream = match tokio::time::timeout(PROBE_TIMEOUT, TcpStream::connect(&addr)).await {
        Ok(Ok(stream)) => stream,
        _ => return false,
    };
    let request = format!("CONNECT {PROBE_TARGET} HTTP/1.1\r\nHost: {PROBE_TARGET}\r\n\r\n");
    if stream.write_all(request.as_bytes()).await.is_err() {
        return false;
    }
    let mut buf = [0u8; 32];
    match tokio::time::timeout(PROBE_TIMEOUT, stream.read(&mut buf)).await {
        Ok(Ok(n)) if n >= 12 => {
            let head = String::from_utf8_lossy(&buf[..n]);
            head.starts_with("HTTP/1.1 200") || head.starts_with("HTTP/1.0 200")
        }
        _ => false,
    }
}

/// 探测可用代理；命中/未命中都按 TTL 缓存，未命中冷却期内直接返回 None。
pub async fn probe() -> Option<ProxyTarget> {
    match cache_lookup() {
        Cached::Hit(target) => return Some(target),
        Cached::Miss => return None,
        Cached::Stale => {}
    }
    // 单飞：拿到锁后复查缓存（等锁期间可能已被并发请求探完）
    let _guard = PROBE_LOCK.lock().await;
    match cache_lookup() {
        Cached::Hit(target) => return Some(target),
        Cached::Miss => return None,
        Cached::Stale => {}
    }

    // 复探时先清掉可能已失效的旧结果，并把上次命中的候选提到最前（正常第一次 CONNECT 就续期成功）
    let prev = {
        let mut cache = CACHE.lock().unwrap();
        cache.hit.take().map(|(target, _)| target)
    };
    let mut cands = candidates();
    if let Some(prev) = prev {
        if let Some(idx) = cands.iter().position(|c| *c == prev) {
            if idx > 0 {
                cands.swap(0, idx);
            }
        }
    }

    for cand in &cands {
        if probe_one(cand).await {
            let mut cache = CACHE.lock().unwrap();
            cache.hit = Some((cand.clone(), Instant::now()));
            cache.miss_at = None;
            return Some(cand.clone());
        }
    }
    let mut cache = CACHE.lock().unwrap();
    cache.hit = None;
    cache.miss_at = Some(Instant::now());
    None
}

/// 取挂了指定代理的 reqwest client（按 host:port 缓存复用连接池）。
pub fn client_for(target: &ProxyTarget) -> Result<reqwest::Client, String> {
    let key = target.key();
    if let Some(client) = PROXY_CLIENTS.lock().unwrap().get(&key) {
        return Ok(client.clone());
    }
    let proxy = reqwest::Proxy::all(format!("http://{key}")).map_err(|e| e.to_string())?;
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::limited(5))
        .proxy(proxy)
        .build()
        .map_err(|e| e.to_string())?;
    PROXY_CLIENTS.lock().unwrap().insert(key, client.clone());
    Ok(client)
}

#[cfg(test)]
mod tests {
    use super::{parse_proxy_addr, parse_proxy_server_list, ProxyTarget};

    #[test]
    fn parses_scheme_and_bare_forms() {
        assert_eq!(
            parse_proxy_addr("http://127.0.0.1:7890"),
            Some(ProxyTarget { host: "127.0.0.1".into(), port: 7890 })
        );
        // 无 scheme：按 http 补全（Electron 候选收集同口径）
        assert_eq!(
            parse_proxy_addr("127.0.0.1:10809"),
            Some(ProxyTarget { host: "127.0.0.1".into(), port: 10809 })
        );
        // 缺端口：默认 80
        assert_eq!(
            parse_proxy_addr("http://proxy.local"),
            Some(ProxyTarget { host: "proxy.local".into(), port: 80 })
        );
    }

    #[test]
    fn rejects_non_http_and_garbage() {
        assert_eq!(parse_proxy_addr(""), None);
        assert_eq!(parse_proxy_addr("socks5://127.0.0.1:1080"), None);
        assert_eq!(parse_proxy_addr("not a url"), None);
    }

    #[test]
    fn system_proxy_list_skips_per_scheme_overrides() {
        let list = parse_proxy_server_list("127.0.0.1:7890;http=127.0.0.1:7891;https=127.0.0.1:7892");
        assert_eq!(list, vec![ProxyTarget { host: "127.0.0.1".into(), port: 7890 }]);
        assert!(parse_proxy_server_list("").is_empty());
    }
}
