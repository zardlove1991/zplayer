// ========== host 策略单一事实源（主进程 + 渲染层共读） ==========
// 「哪个 host 要特殊对待」原来分居三处（2026-10 桌面壳减重收敛到此表）：
//   1. apps/desktop/src/api/http.ts  IPC_HOST_PATTERNS —— 渲染层哪些域名走 zplayer:fetch IPC
//   2. apps/desktop/electron/main.js PROXY_OPTIONAL_HOST_PATTERNS —— 主进程 fetch 哪些域名探测本地代理
//   3. apps/desktop/electron/cache-downloader.js buildResourceHeaders —— 逐 host 注入 UA/Referer
// 正则逐条迁移，不增不减；原有理由注释随行搬运。消费方：
//   - 渲染层 http.ts::shouldUseIpc → hostNeedsIpc
//   - 主进程 ipc-fetch-service.js → hostNeedsProxy
//   - 缓存下载器 cache-downloader.js::buildResourceHeaders → matchHeaderPolicy
//
// 字段说明：
//   pattern     hostname 匹配正则（needsIpc/needsProxy 行 = 原锚定正则原样迁移）
//   needsIpc    渲染层 fetch 是否委托主进程 Node fetch（原 IPC_HOST_PATTERNS）
//   needsProxy  主进程 fetch 是否探测本地代理、命中则走 ProxyAgent（原 PROXY_OPTIONAL_HOST_PATTERNS）
//   ua/referer  命中 header 匹配时注入的头（null = 不注入；buildResourceHeaders 另有全量默认 UA
//               与 `${protocol}//${host}/` 兜底 Referer，不在表内）
//   urlIncludes 仅 header 匹配用：对完整 URL 的子串判断（原 buildResourceHeaders 的 url.includes）
//   reason      原注释随行迁移
//
// 注意：needsProxy 原实现用 /i（main.js PROXY_OPTIONAL_HOST_PATTERNS），needsIpc 原实现大小写
// 敏感。hostname 一律来自 `new URL(url).hostname`，WHATWG URL 规范化为小写，/i 与否不可观测，
// 统一按 IPC 原样（无 /i）保留，行为不变。
// 迁移后新增行（均有意识变更并同步测试锁值）：2026-11-05 ip-api.com（P1 审核 R2，天气定位明文 HTTP）；
// 2026-12-06 tmdb.org（TMDB 图床：海报/演员照直连被墙，原表只覆盖 API 域 themoviedb.org）。
export const HOST_POLICY = [
  // ===== 渲染层 IPC 分流 + 主进程可选代理（原 http.ts IPC_HOST_PATTERNS 20 条 + main.js 2 条）=====
  {
    pattern: /(^|\.)quark\.cn$/,
    needsIpc: true,
    needsProxy: false,
    ua: null,
    referer: null,
    reason: '夸克反爬：Referer/Origin 校验（详见 header 匹配行）',
  },
  {
    // B站 API：Chromium fetch 把 Origin 强制改写成 localhost，B站 WAF 对 /nav 返回 403。
    // 走 IPC（Node fetch）不注入 Origin，nav 端点即可正常返回 WBI keys。
    pattern: /(^|\.)api\.bilibili\.com$/,
    needsIpc: true,
    needsProxy: false,
    ua: null,
    referer: null,
    reason: 'B站 WAF 拒绝带 Origin 的 /nav',
  },
  {
    // 腾讯天气 wis.qq.com：WAF 拒绝任何带 Origin 的请求（实测 Origin: localhost / null 均 403，
    // 不带 Origin 200）。渲染层 web fetch 自动带 Origin → 走主进程 Node fetch 不注入 Origin。
    pattern: /(^|\.)wis\.qq\.com$/,
    needsIpc: true,
    needsProxy: false,
    ua: null,
    referer: null,
    reason: '腾讯天气 WAF 拒 Origin',
  },
  {
    // 天气定位降级 ip-api.com（2026-11-05 P1 审核 R2 落实）：免费版仅明文 HTTP，此前渲染层
    // fetch 靠 Electron session 的 ACAO 注入碰巧可通（P2 Tauri 无 webRequest 必死）。
    // 走 needsIpc 主进程 fetch，三端行为确定性一致。
    pattern: /(^|\.)ip-api\.com$/,
    needsIpc: true,
    needsProxy: false,
    ua: null,
    referer: null,
    reason: '天气定位明文 HTTP 端点，走主进程 fetch 免 CORS/混合内容',
  },
  {
    // 酷狗移动端 API（mobilecdn/m/trackercdn/wwwapi.kugou.com）证书 CN/SAN 与域名不匹配，
    // Chromium 渲染层 fetch 强制 TLS 校验 → ERR_CERT_COMMON_NAME_INVALID。走 IPC 在主进程处理。
    pattern: /(^|\.)kugou\.com$/,
    needsIpc: true,
    needsProxy: false,
    ua: null,
    referer: null,
    reason: '证书 CN/SAN 与域名不匹配，渲染层 TLS 校验必挂',
  },
  {
    // 拷贝漫画 API：主进程 Node fetch 补 UA/Referer，避免渲染层 fetch 差异。
    pattern: /(^|\.)2024manga\.com$/,
    needsIpc: true,
    needsProxy: false,
    ua: null,
    referer: null,
    reason: '主进程补 UA/Referer，避免渲染层 fetch 差异',
  },
  {
    // LLM / AI 服务：opencode.ai 等 OpenAI 兼容端点的 CORS preflight 返回非 2xx，
    // 渲染层 fetch 直接 net::ERR_FAILED。走主进程 Node fetch（zplayer:fetch）彻底绕开 CORS。
    pattern: /(^|\.)opencode\.ai$/,
    needsIpc: true,
    needsProxy: false,
    ua: null,
    referer: null,
    reason: 'CORS preflight 返回非 2xx，渲染层直接 ERR_FAILED',
  },
  {
    pattern: /(^|\.)deepseek\.com$/,
    needsIpc: true,
    needsProxy: false,
    ua: null,
    referer: null,
    reason: 'LLM / AI 服务：绕开 CORS（同 opencode.ai）',
  },
  {
    pattern: /(^|\.)moonshot\.cn$/,
    needsIpc: true,
    needsProxy: false,
    ua: null,
    referer: null,
    reason: 'LLM / AI 服务：绕开 CORS（同 opencode.ai）',
  },
  {
    pattern: /(^|\.)aliyuncs\.com$/,
    needsIpc: true,
    needsProxy: false,
    ua: null,
    referer: null,
    reason: 'LLM / AI 服务：绕开 CORS（同 opencode.ai）',
  },
  {
    pattern: /(^|\.)bigmodel\.cn$/,
    needsIpc: true,
    needsProxy: false,
    ua: null,
    referer: null,
    reason: 'LLM / AI 服务：绕开 CORS（同 opencode.ai）',
  },
  {
    // TMDB API：国内直连被墙（连接超时），走主进程 zplayer:fetch（自动走本地代理）；
    // github.com（OAuth 授权端点 + api.github.com 数据）国内直连不稳，与用户浏览器同走本地代理。
    pattern: /(^|\.)themoviedb\.org$/,
    needsIpc: true,
    needsProxy: true,
    ua: null,
    referer: null,
    reason: '国内直连被墙（连接超时），主进程 fetch 探测本地代理后走 ProxyAgent',
  },
  {
    // TMDB 图床（海报 / 演员照）：域名是 image.tmdb.org，与 API 的 themoviedb.org 不是同一个
    // 后缀，原表只覆盖 API → 海报直连被墙后静默降级（WebDAV 媒体墙退化成视频抽帧）。
    // needsIpc 让渲染层走主进程代取（data URL），needsProxy 让主进程 fetch 挂上本地代理。
    pattern: /(^|\.)tmdb\.org$/,
    needsIpc: true,
    needsProxy: true,
    ua: null,
    referer: null,
    reason: 'TMDB 图床国内直连被墙（连接超时），主进程 fetch 探测本地代理后走 ProxyAgent',
  },
  {
    // 豆瓣移动端 API（m.douban.com rexxar）：渲染层 web fetch 不能设置 Referer（forbidden header），
    // API 校验 Referer 缺失直接 400；走主进程 Node fetch（zplayer:fetch）带 Referer 请求。
    // 头像图床 doubanio.com 由 <img> 经 Chromium 直连加载（不走 HttpClient/IPC），
    // 此 pattern 仅覆盖极少数经 HttpClient 请求的 doubanio 资源，一并带 Referer 兜底。
    pattern: /(^|\.)douban\.com$/,
    needsIpc: true,
    needsProxy: false,
    ua: null,
    referer: null,
    reason: '渲染层不能设置 Referer（forbidden header），API 校验 Referer 缺失直接 400',
  },
  {
    pattern: /(^|\.)doubanio\.com$/,
    needsIpc: true,
    needsProxy: false,
    ua: null,
    referer: null,
    reason: '豆瓣图床（Referer 见 header 匹配行）',
  },
  {
    // 音乐 API：网易云/QQ 的 CORS preflight 返回非 2xx（浏览器 POST + 自定义头直接 ERR_FAILED），
    // 且浏览器会丢弃 Referer（forbidden header），QQ client_search_cp 校验 Referer 否则 400。
    // 走主进程 Node fetch 可带 Referer/UA 并彻底绕开 CORS。
    pattern: /(^|\.)music\.163\.com$/,
    needsIpc: true,
    needsProxy: false,
    ua: null,
    referer: null,
    reason: 'CORS preflight 非 2xx + 浏览器丢弃 Referer',
  },
  {
    pattern: /(^|\.)c\.y\.qq\.com$/,
    needsIpc: true,
    needsProxy: false,
    ua: null,
    referer: null,
    reason: 'QQ 音乐 client_search_cp 校验 Referer 否则 400 + 绕开 CORS',
  },
  {
    pattern: /(^|\.)u\.y\.qq\.com$/,
    needsIpc: true,
    needsProxy: false,
    ua: null,
    referer: null,
    reason: 'QQ 音乐 client_search_cp 校验 Referer 否则 400 + 绕开 CORS',
  },
  {
    // GitHub OAuth Device Flow（github.com/login/*）+ Gist 数据（api.github.com）：
    // 授权端点国内直连不稳，走主进程 Node fetch 跟随本地代理（与用户浏览器同路径）。
    // token 只在 Authorization 头里，[ipc-fetch] 日志只打 URL，无泄露面。
    pattern: /(^|\.)github\.com$/,
    needsIpc: true,
    needsProxy: true,
    ua: null,
    referer: null,
    reason: '授权端点国内直连不稳，跟随本地代理（与用户浏览器同路径）',
  },
  {
    // 喜马拉雅 web API（revision/album/*）：页面同源接口不带 CORS 头，
    // 渲染层跨域 fetch 读不了响应；走主进程 Node fetch 免 CORS。
    pattern: /(^|\.)ximalaya\.com$/,
    needsIpc: true,
    needsProxy: false,
    ua: null,
    referer: null,
    reason: '页面同源接口不带 CORS 头，渲染层跨域读不了响应',
  },
  {
    pattern: /^localhost$/,
    needsIpc: true,
    needsProxy: false,
    ua: null,
    referer: null,
    reason: '本机回环（本地 LLM / 内置服务等）',
  },
  {
    pattern: /^127\.0\.0\.1$/,
    needsIpc: true,
    needsProxy: false,
    ua: null,
    referer: null,
    reason: '本机回环（本地 LLM / 内置服务等）',
  },

  // ===== 逐 host 头部注入（原 cache-downloader.js buildResourceHeaders 的 if/else 链）=====
  // 匹配语义与原实现一致：hostname 用 includes 语义（不带锚点的子串正则），
  // /upgcxcode/ 是 URL 路径判断（urlIncludes）。首条命中即用（原 if/else-if 顺序）。
  {
    pattern: /bilivideo|akamaized\.net/,
    needsIpc: false,
    needsProxy: false,
    ua: null,
    referer: 'https://www.bilibili.com',
    urlIncludes: '/upgcxcode/',
    reason: 'B站 UGC 流 CDN 验 Referer（host 含 bilivideo/akamaized.net 或 URL 含 /upgcxcode/）',
  },
  {
    pattern: /quark\.cn/,
    needsIpc: false,
    needsProxy: false,
    ua: null,
    referer: 'https://vt.quark.cn/',
    reason: '夸克反爬：Referer 必须 vt.quark.cn（在线播放 webRequest / 缓存下载 / 主进程 fetch 对齐）',
  },
  {
    pattern: /doubanio\.com/,
    needsIpc: false,
    needsProxy: false,
    ua: null,
    referer: 'https://www.douban.com/',
    reason: '豆瓣图床反盗链：Referer 必须豆瓣域名，否则 418（与壁纸源相反，不能删 Referer）',
  },
]

/** 渲染层 fetch 是否委托主进程 Node fetch（原 http.ts IPC_HOST_PATTERNS 语义：任一命中） */
export function hostNeedsIpc(hostname) {
  return HOST_POLICY.some(row => row.needsIpc && row.pattern.test(hostname))
}

/** 主进程 fetch 是否探测本地代理（原 main.js isProxyOptionalHost 语义：任一命中） */
export function hostNeedsProxy(hostname) {
  return HOST_POLICY.some(row => row.needsProxy && row.pattern.test(hostname))
}

/**
 * 缓存下载 / 主进程 fetch 的逐 host 头部匹配（原 buildResourceHeaders if/else 链）。
 * 首条命中即返回该行（命中 = pattern 测 hostname，或 urlIncludes 是 URL 子串）；
 * 无命中返回 null（调用方回退 `${protocol}//${host}/` 兜底 Referer）。
 */
export function matchHeaderPolicy(url, hostname) {
  return HOST_POLICY.find(row => {
    if (row.ua === null && row.referer === null) return false
    if (row.pattern.test(hostname)) return true
    return row.urlIncludes != null && url.includes(row.urlIncludes)
  }) ?? null
}

/**
 * Basic 资源请求头：补默认 UA + 按 host 策略表补 Referer（P4 videoCache 桥：fs-adapter
 * 在渲染层注入后经 payload 传 Tauri Rust，Rust 不建第二份表——P3 host-policy 单一事实源红线）。
 * 与 apps/desktop/electron/cache-downloader.js 的同名函数同语义（该文件 P4 起改为 import 本实现）。
 */
export function buildResourceHeaders(url, extra) {
  const headers = Object.assign({}, extra || {})
  if (!Object.keys(headers).some(k => /^User-Agent$/i.test(k))) {
    headers['User-Agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36'
  }
  try {
    const u = new URL(url)
    if (!Object.keys(headers).some(k => /^Referer$/i.test(k))) {
      const policy = matchHeaderPolicy(url, u.hostname)
      headers['Referer'] = policy?.referer ?? `${u.protocol}//${u.hostname}/`
    }
  }
  catch { /* URL 解析失败只补 UA */ }
  return headers
}
