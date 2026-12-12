// ========== 海报墙局域网分享服务（Electron 主进程，多类型：video/music/novel） ==========
// 海报二维码从「裸播放地址」升级为「局域网分享页」：生成海报时渲染层把整个条目列表
// （kind: video=整剧集数 / music=歌曲 / novel=章节）经 zplayer:share:prepare 推给主进程，
// 主进程确保本服务运行并返回 http://<局域网IP>:<端口>/<page>/<id>?token=<token>
// 作为二维码 payload（video→/watch、music→/music、novel→/read）。
// 手机与桌面同一 Wi-Fi 扫码 → 打开本服务内置的自包含 H5 页（按 kind 三选一）→
// 选集/选歌/选章 → 媒体流经 /stream 代理回桌面（buildResourceHeaders 注入 UA/Referer，
// m3u8 的 URI 逐行改写回代理路径），防盗链源在手机浏览器也能播；小说正文经
// /api/content 按需取回纯文本。地址缺省或为播放页形态的条目，点播时经
// zplayer:share:resolve-request（{reqId, shareId, epIndex}，不带原始地址——渲染层按
// shareId 查自己注册的 resolver）转发渲染层按需解析。
//
// 设计边界：仅局域网可用（异地扫码是死链，海报弹窗可切换回裸播放地址二维码）。
// 端口窗口 29050-29069（pan 28888-28909 / drpy 28910-28929 / local-media 29010-29029 /
// webdav 29030-29049 之后；extension-bridge 29070-29089 见 extension-bridge-service.js），
// 生命周期照 pan-service 惯例（按需拉起 + will-quit 清理）。
//
// 安全模型（同 webdav/local-media 家族惯例）：
//   - token 每次服务拉起随机（32hex），全部路由先过 token 校验（timingSafeEqual）
//     ——二维码持有者即授权者，/stream 是 token 门控的代理，无 token 的局域网
//     节点不能白嫖代理出口
//   - 条目数据只存内存（LRU ≤ 8 个分享），凭据/源清单不出本机（不碰 sync 隐私红线）
//   - /stream 上游仅 http/https（isHttpUrl，同 ipc-fetch-service 2026-09 审计 3.10）
//   - 刻意不带 Access-Control-Allow-*：H5 页与 API 同源（同 tv-pairing 做法），
//     任意网页无法跨源读取分享数据或驱动代理
//   - 小说正文按纯文本分段渲染（逐行 textContent，绝不 innerHTML）——正文来自
//     任意源页面解析结果，必须当不可信内容处理
//
// 代理 URL 一律用相对路径 /stream?...：m3u8 文本里的改写结果与页面 API 同源解析，
// 手机从哪个网卡 IP 进来，媒体流就回哪个 IP——多网卡/多 IP 场景不需要挑对地址，
// 只有二维码里的分享页链接需要落一个具体局域网 IP。
import http from 'node:http'
import crypto from 'node:crypto'
import dns from 'node:dns'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { buildResourceHeaders } from './cache-downloader.js'
import { LOCAL_SERVICE_PORTS, bindFirstFree, createPendingEnsure } from './local-service-kit.js'

// 本模块是 ESM：无 CJS 的 __dirname，需从 import.meta.url 推导（同 pan-service 做法）
const __dirname = path.dirname(fileURLToPath(import.meta.url))

const PORT_WINDOW = LOCAL_SERVICE_PORTS.share
const TOKEN_RE = /^[0-9a-f]{32}$/

const MAX_SHARES = 8 // LRU：同时可分享的条目数（海报是逐次生成的，8 个足够回扫）
// 条目上限：超长书（如 1914 章的斗破苍穹）也要整本可分享；2000 个按钮的现代手机页面
// 渲染无压力。被截断时 H5 页会如实标注「仅收录前 N」。
const MAX_EPISODES = 2000
const MAX_URL_LENGTH = 4096
const MAX_NAME_LENGTH = 200
const MAX_TITLE_LENGTH = 300
const MAX_SOURCE_NAME_LENGTH = 100
const PLAYLIST_MAX_BYTES = 2 * 1024 * 1024 // m3u8 文本上限（正常 master/media 都在几十 KB 级）
const PLAYLIST_TIMEOUT_MS = 15_000
const SEGMENT_TIMEOUT_MS = 30_000
const RESOLVE_TIMEOUT_MS = 12_000 // 渲染层解析单集播放地址/章节正文的超时（CMS API 往返 + 抓页提取）
const MAX_PENDING_RESOLVES = 16 // 同时挂起的渲染层解析上限（超出 429，防扫码者并发打爆解析链）
const MAX_CONTENT_BYTES = 512 * 1024 // /api/content 正文上限（UTF-8 字节），超限截断

/** 分享类型白名单 + 每类的人称词（错误文案/空列表文案按 kind 区分） */
const SHARE_KINDS = ['video', 'music', 'novel', 'comic']
const KIND_UNIT = { video: '集', music: '首', novel: '章', comic: '话' }
const KIND_EMPTY = { video: '没有可分享的剧集', music: '没有可分享的歌曲', novel: '没有可分享的章节', comic: '没有可分享的章节' }
/** kind → 二维码里的页面路径（H5 页按 kind 四选一，见 buildPageHtml） */
const KIND_PAGE_PATH = { video: 'watch', music: 'music', novel: 'read', comic: 'comic' }

/**
 * 直链媒体判定。与 src/composables/usePlaybackSource.ts::DIRECT_MEDIA_URL 语义同步的
 * 独立副本（本模块零渲染层依赖，同 isHttpUrl 的双份策略）：命中 = 原始地址可直接代理
 * 播放；不命中（播放页形态，如 ffzy share/<hex> HTML 页，或音乐/小说的按需解析条目）
 * = 需转发渲染层解析真实地址/正文。改语义时两处必须同步。
 */
const DIRECT_MEDIA_URL_RE = /\.(?:m3u8|mpd|mp4|flv|mkv|webm)(?:[?#]|$)/i

// ========== 纯函数（vitest 直测，无 Electron 依赖） ==========

/**
 * scheme 白名单（2026-09 审计 3.10）。与 ipc-fetch-service::isHttpUrl 保持语义一致；
 * 独立内联一份是为了本模块零 electron 依赖——纯 node 验收脚本可直接 import
 * （同 drpy-gateway 策略），改语义时两处必须同步。
 */
export function isHttpUrl(url) {
  return !!url && typeof url === 'string' && /^https?:\/\//i.test(url)
}

/**
 * IPv4 保留/内网/环回段判定（/stream 上游门禁）：0/8、10/8、100.64/10(CGNAT)、
 * 127/8、169.254/16、172.16/12、192.168/16、192.0.0/24、192.0.2/24、198.18/15、
 * 198.51.100/24、203.0.113/24、224/4 及以上（组播/保留/广播）。格式不合法按拒绝处理。
 */
export function isReservedIpv4(ip) {
  const m = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (!m) return true
  const octets = m.slice(1).map(Number)
  if (octets.some(v => v > 255)) return true
  const [a, b, c] = octets
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a === 198 && b === 51 && c === 100) return true
  if (a === 203 && b === 0 && c === 113) return true
  if (a >= 224) return true
  return false
}

/** IPv6 保留段：未指定/环回、链路本地 fe80::/10、ULA fc00::/7、IPv4-mapped 回落复判 */
export function isReservedIpv6(hostname) {
  const h = String(hostname).toLowerCase()
  if (h === '::' || h === '::1') return true
  if (/^f[de]/.test(h)) return true // fe80::/10 链路本地 + fc00::/7 ULA（fcxx/fdxx/fexx）
  const mapped = h.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/)
  if (mapped) return isReservedIpv4(mapped[1])
  return false
}

/**
 * 上游 host 门禁的字面量部分（纯函数）：localhost 名、环回/私有/保留 IP 字面量一律拒绝。
 * 手机分享页从不需要环回/内网上游——缓存播放推给分享页的是在线 URL，磁力播放无集列表；
 * 将来若要分享 LAN IPTV 源需显式放宽此函数并重新评审（当前 Player 无直播海报入口）。
 */
export function isBlockedUpstreamHostname(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '')
  if (!host) return true
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return isReservedIpv4(host)
  if (host.includes(':')) return isReservedIpv6(host)
  return false // 域名交给 DNS 解析后判定（见 upstreamGuardError）
}

export function isPrivateIpv4(ip) {
  // RFC1918：10/8、172.16/12、192.168/16（同 tv-pairing：面向家用局域网）
  return /^10\./.test(ip) || /^192\.168\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip)
}

export function lanAddresses() {
  const addresses = new Set()
  for (const list of Object.values(os.networkInterfaces())) {
    for (const item of list || []) {
      if (item.family !== 'IPv4' || item.internal) continue
      addresses.add(item.address)
    }
  }
  const all = [...addresses]
  // VPN/Docker 虚拟网卡（172.17 等）对手机不可达，优先私有网段
  const privateOnly = all.filter(isPrivateIpv4)
  return privateOnly.length ? privateOnly : all
}

/** token 常量时间比较（先过 TOKEN_RE 再进来；长度不等直接 false） */
export function safeTokenEqual(input, expected) {
  if (typeof input !== 'string' || typeof expected !== 'string') return false
  const a = Buffer.from(input)
  const b = Buffer.from(expected)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

/** 把上游媒体 URL 包成同源相对代理路径（token 每次都带，相对解析天然跟对源 IP） */
export function toProxyUrl(url, token) {
  return `/stream?token=${token}&u=${encodeURIComponent(url)}`
}

/** 相对/绝对引用 → 绝对 http(s) URL；data:/协议不符/解析失败返回 null（原样保留） */
export function resolveHttpUrl(uri, baseUrl) {
  try {
    const u = new URL(uri, baseUrl)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null
  }
  catch {
    return null
  }
}

/**
 * m3u8 逐行改写：非注释行（segment / variant URI）绝对化后包成代理路径；
 * 注释行只改 URI="..." 属性（EXT-X-KEY / EXT-X-MAP / EXT-X-MEDIA / I-FRAME 等）。
 * data: URI 与解析失败的行原样保留。
 */
export function rewriteM3u8ToProxy(text, { playlistUrl, token }) {
  return text.split('\n').map((line) => {
    const trimmed = line.trim()
    if (!trimmed) return line
    if (trimmed.startsWith('#')) {
      return line.replace(/URI="([^"]*)"/g, (raw, uri) => {
        const abs = resolveHttpUrl(uri, playlistUrl)
        return abs ? `URI="${toProxyUrl(abs, token)}"` : raw
      })
    }
    const abs = resolveHttpUrl(trimmed, playlistUrl)
    return abs ? toProxyUrl(abs, token) : line
  }).join('\n')
}

/** m3u8 判定：Content-Type 含 mpegurl，或 URL 路径以 .m3u8 结尾（部分 CDN 类型头给错） */
export function looksLikeM3u8(url, contentType) {
  if (contentType && /mpegurl/i.test(contentType)) return true
  try {
    return /\.m3u8$/i.test(new URL(url).pathname)
  }
  catch {
    return false
  }
}

/**
 * 渲染层推来的分享 payload 规范化：kind 白名单、全字段限长、按 kind 校验条目地址、
 * currentIndex 夹取。返回 { ok: true, value } 或 { ok: false, error }。
 *
 * 条目地址按 kind 分级（契约：items = [{ name, url? }]）：
 *   - video：url 必填且必须 http(s)（整剧集数，直链快路径 / 播放页转发解析都基于它）
 *   - music：url 可缺省（点播时由渲染层解析流地址）；给了就必须 http(s)
 *   - novel ：url 可为 http(s) 章节页，也可为不透明的 chapterId（原样透传，服务端
 *     不消费它——正文一律转发渲染层解析）；给了 http(s) 才做内网门禁
 */
export function normalizeSharePayload(input) {
  if (!input || typeof input !== 'object') return { ok: false, error: '分享数据无效' }
  // kind 缺省按 video（兼容旧版渲染层只发剧集的 payload）；显式给的非白名单值直接拒
  const kind = input.kind == null ? 'video' : input.kind
  if (!SHARE_KINDS.includes(kind)) return { ok: false, error: '分享类型无效' }
  const unit = KIND_UNIT[kind]
  const title = typeof input.title === 'string' && input.title.trim()
    ? input.title.trim().slice(0, MAX_TITLE_LENGTH)
    : 'zplayer'
  const sourceName = typeof input.sourceName === 'string'
    ? input.sourceName.trim().slice(0, MAX_SOURCE_NAME_LENGTH)
    : ''
  // coverUrl 只收 http(s)（页面直接 <img src> 引用），坏值静默丢弃（封面缺失页内可兜底）
  let coverUrl = ''
  if (typeof input.coverUrl === 'string' && input.coverUrl.trim()) {
    if (isHttpUrl(input.coverUrl.trim()) && input.coverUrl.trim().length <= MAX_URL_LENGTH) {
      coverUrl = input.coverUrl.trim()
    }
  }
  // items 为新契约字段；episodes 为旧版渲染层字段别名（缺 kind 时等价 video）
  const rawList = Array.isArray(input.items) ? input.items : Array.isArray(input.episodes) ? input.episodes : []
  const items = []
  for (const item of rawList) {
    if (items.length >= MAX_EPISODES) break
    const rawUrl = item && typeof item.url === 'string' ? item.url.trim() : ''
    if (rawUrl) {
      if (rawUrl.length > MAX_URL_LENGTH) {
        return { ok: false, error: `第 ${items.length + 1} ${unit}的地址过长` }
      }
      if (isHttpUrl(rawUrl)) {
        // 环回/内网/保留地址字面量在登记时即拒（域名解析复查在 /stream 请求时做）
        let host = ''
        try { host = new URL(rawUrl).hostname }
        catch { return { ok: false, error: `第 ${items.length + 1} ${unit}的地址无效` } }
        if (isBlockedUpstreamHostname(host)) {
          return { ok: false, error: `第 ${items.length + 1} ${unit}指向本机或内网地址，无法通过分享页播放` }
        }
      }
      else if (kind === 'video' || kind === 'music') {
        // video 必须是 http(s)；music 给了地址也必须 http(s)（可能走直链快路径被代理）
        return { ok: false, error: `第 ${items.length + 1} ${unit}的${kind === 'video' ? '播放地址' : '歌曲地址'}无效` }
      }
      // novel/comic 的非 http 串按不透明 chapterId 放行（服务端不消费，仅透传语义由渲染层 resolver 解释）
    }
    else if (kind === 'video') {
      return { ok: false, error: `第 ${items.length + 1} 集的播放地址无效` }
    }
    const name = item && typeof item.name === 'string' && item.name.trim()
      ? item.name.trim().slice(0, MAX_NAME_LENGTH)
      : ''
    const normalized = { name }
    if (rawUrl) normalized.url = rawUrl
    items.push(normalized)
  }
  if (!items.length) return { ok: false, error: KIND_EMPTY[kind] }
  const idx = Number.isInteger(input.currentIndex) ? input.currentIndex : 0
  const currentIndex = Math.min(Math.max(idx, 0), items.length - 1)
  // 全量条目数随 value 下发：超 MAX_EPISODES 被截断时，H5 页可如实标注「仅收录前 N」
  return { ok: true, value: { kind, title, sourceName, coverUrl, currentIndex, items, totalItems: rawList.length } }
}

// ========== 自包含 H5 分享页（无构建步骤，模板注入 cfg；watch/music/read 三页） ==========

/**
 * 三页共享的暗色基础样式与状态行。内容即 watch 页原有样式块的原样抽取——watch 页
 * HTML 输出保持逐字节不变；音乐/小说页在共享底上追加各自的专用规则（#net-status
 * 状态行与 #msg 错误浮层的语义三页一致）。
 */
const PAGE_CSS = `:root { color-scheme: dark; }
* { box-sizing: border-box; margin: 0; padding: 0; }
body { background: #0d0d12; color: #f4f1e8; font-family: -apple-system, "PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif; min-height: 100vh; }
header { padding: 18px 16px 10px; }
h1 { font-size: 20px; line-height: 1.3; word-break: break-all; }
.meta { margin-top: 6px; font-size: 12px; color: rgba(244,241,232,.55); }
#player-box { position: relative; background: #000; }
video { display: block; width: 100%; aspect-ratio: 16 / 9; background: #000; }
#net-status { position: absolute; left: 8px; top: 8px; font-size: 11px; color: rgba(244,241,232,.85); background: rgba(0,0,0,.55); padding: 3px 8px; border-radius: 6px; display: none; }
#net-status:not(:empty) { display: block; }
#msg { position: absolute; inset: 0; display: none; align-items: center; justify-content: center; text-align: center; padding: 24px; font-size: 14px; line-height: 1.7; color: rgba(244,241,232,.78); background: rgba(13,13,18,.78); }
#eps { padding: 12px 16px calc(24px + env(safe-area-inset-bottom)); }
.ep-label { font-size: 12px; color: rgba(244,241,232,.45); margin-bottom: 10px; line-height: 1.7; }
.eps-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(72px, 1fr)); gap: 8px; }
.ep { appearance: none; border: 1px solid rgba(244,241,232,.16); background: rgba(244,241,232,.06); color: inherit; border-radius: 8px; padding: 9px 4px; font-size: 13px; text-align: center; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ep.active { background: #5b8cff; border-color: #5b8cff; color: #fff; font-weight: 600; }
.fatal { padding: 40px 24px; text-align: center; color: rgba(244,241,232,.7); font-size: 14px; line-height: 1.9; }`

/** 音乐页专用样式（共享底之上的追加块；播放器区改为封面+audio 横排） */
const MUSIC_CSS = `
#player-box { padding: 14px 16px 12px; }
/* 大封面视图 ↔ 歌词面板（点封面切换，mobile 播放页同款交互） */
#cover-view { position: relative; max-width: 420px; margin: 0 auto; aspect-ratio: 1 / 1; border-radius: 14px; overflow: hidden; background: #16161d; border: 1px solid rgba(244,241,232,.12); box-shadow: 0 10px 34px rgba(0,0,0,.45); cursor: pointer; }
#cover { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
#cover-empty { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; color: rgba(244,241,232,.25); font-size: 56px; }
#lyrics { position: absolute; inset: 0; overflow-y: auto; padding: 40% 20px 45%; text-align: center; -webkit-mask-image: linear-gradient(transparent, #000 18%, #000 82%, transparent); mask-image: linear-gradient(transparent, #000 18%, #000 82%, transparent); scroll-behavior: smooth; }
.lyric-line { margin: 0 0 .9em; font-size: 14px; line-height: 1.8; color: rgba(244,241,232,.5); transition: color .2s; }
.lyric-line.active { color: #fff; font-size: 16px; font-weight: 600; }
.lyric-empty { color: rgba(244,241,232,.4); text-align: center; margin-top: 45%; font-size: 13px; }
#now-name { text-align: center; font-size: 15px; font-weight: 600; margin: 12px 0 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
/* 进度行：当前时间 / 可拖 seek / 总时长 */
#seek-row { display: flex; align-items: center; gap: 10px; max-width: 420px; margin: 0 auto; }
#seek-row span { font-size: 11px; color: rgba(244,241,232,.55); min-width: 34px; }
#seek { flex: 1; appearance: none; height: 4px; border-radius: 2px; background: rgba(244,241,232,.2); outline: none; cursor: pointer; }
#seek::-webkit-slider-thumb { appearance: none; width: 14px; height: 14px; border-radius: 50%; background: #5b8cff; box-shadow: 0 1px 6px rgba(0,0,0,.4); }
#seek::-moz-range-thumb { width: 14px; height: 14px; border: none; border-radius: 50%; background: #5b8cff; }
/* 传输条：模式 / 上一首 / 播放暂停 / 下一首 */
#transport { display: flex; align-items: center; justify-content: center; gap: 22px; margin: 10px 0 14px; }
.t-btn { appearance: none; border: none; background: transparent; color: #f4f1e8; display: flex; align-items: center; justify-content: center; cursor: pointer; padding: 8px; }
.t-btn.small { font-size: 12px; color: rgba(244,241,232,.65); border: 1px solid rgba(244,241,232,.2); border-radius: 999px; padding: 6px 12px; }
.t-btn.big { width: 58px; height: 58px; border-radius: 50%; background: #5b8cff; color: #fff; box-shadow: 0 6px 18px rgba(91,140,255,.35); }
.t-btn.big:active { transform: scale(.96); }
.t-btn:disabled { opacity: .35; cursor: default; }
.track-list { display: flex; flex-direction: column; gap: 8px; }
.track { appearance: none; border: 1px solid rgba(244,241,232,.16); background: rgba(244,241,232,.06); color: inherit; border-radius: 8px; padding: 11px 12px; font-size: 13px; text-align: left; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.track.active { background: #5b8cff; border-color: #5b8cff; color: #fff; font-weight: 600; }`

/** 小说页专用样式（状态行/错误浮层改 fixed 悬浮；阅读视图为纯文本分段） */
const NOVEL_CSS = `
#net-status { position: fixed; top: auto; bottom: calc(10px + env(safe-area-inset-bottom)); z-index: 6; }
#msg { position: fixed; z-index: 7; }
.nav-row { display: flex; gap: 8px; margin-bottom: 10px; }
#reader .nav-row { margin-top: 18px; }
.nav-btn { appearance: none; border: 1px solid rgba(244,241,232,.16); background: rgba(244,241,232,.06); color: inherit; border-radius: 8px; padding: 9px 14px; font-size: 13px; cursor: pointer; }
.nav-btn:disabled { opacity: .35; cursor: default; }
.chapter-list { display: flex; flex-direction: column; gap: 8px; }
.chapter { appearance: none; border: 1px solid rgba(244,241,232,.16); background: rgba(244,241,232,.06); color: inherit; border-radius: 8px; padding: 11px 12px; font-size: 13px; text-align: left; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chapter.active { background: #5b8cff; border-color: #5b8cff; color: #fff; font-weight: 600; }
#reader { padding: 0 16px calc(48px + env(safe-area-inset-bottom)); }
#reader-bar { display: flex; align-items: center; gap: 10px; padding: 6px 0 14px; }
#reader-title { font-size: 15px; font-weight: 600; line-height: 1.4; word-break: break-all; }
#content { font-size: 16px; line-height: 1.9; color: rgba(244,241,232,.88); }
#content p { margin: 0 0 .9em; }`

/** 阅读器增强样式：主题变量（色值 = mobile READER_THEMES 同款）/字号/点击分区/沉浸/进度 */
const READER_CSS = `
#reader { position: relative; min-height: 100vh; padding: 0 0 calc(56px + env(safe-area-inset-bottom)); }
#reader.theme-light { --r-bg:#FFFFFF; --r-text:#333333; --r-menu:#F8F8F8; --r-border:rgba(0,0,0,.1); }
#reader.theme-sepia { --r-bg:#F5EDDF; --r-text:#5B4636; --r-menu:#EDE5D5; --r-border:rgba(91,70,54,.18); }
#reader.theme-dark { --r-bg:#1A1A2E; --r-text:#B0B0B0; --r-menu:#16213E; --r-border:rgba(255,255,255,.12); }
#reader.theme-green { --r-bg:#CCE8CF; --r-text:#2B4C2B; --r-menu:#B5D6B8; --r-border:rgba(43,76,43,.2); }
#reader.theme-light, #reader.theme-sepia, #reader.theme-dark, #reader.theme-green { background: var(--r-bg); color: var(--r-text); }
#reader #reader-bar { position: sticky; top: 0; z-index: 5; display: flex; align-items: center; gap: 10px; padding: 10px 16px; background: var(--r-menu); border-bottom: 1px solid var(--r-border); }
#reader #reader-bar .nav-btn { background: transparent; border-color: var(--r-border); color: inherit; }
#reader #reader-title { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#reader #content { max-width: 680px; margin: 0 auto; padding: 18px 18px 24px; color: var(--r-text); }
#reader #content p { margin: 0 0 .85em; text-indent: 2em; text-align: justify; }
#reader .nav-row { padding: 0 16px; position: relative; z-index: 3; }
#reader .nav-row .nav-btn { background: transparent; border-color: var(--r-border); color: inherit; }
/* 点击分区：左右 30% 翻章、中间 40% 沉浸切换（不拦截触摸滚动，只接 click） */
.tap-zone { position: absolute; top: 52px; bottom: 0; z-index: 2; }
#zone-left { left: 0; width: 30%; }
#zone-center { left: 30%; width: 40%; }
#zone-right { right: 0; width: 30%; }
/* 沉浸模式：藏起工具条/设置面板/底部导航/进度线，纯正文（#progress 是 #reader 的兄弟节点，用兄弟选择器） */
#reader.immersive #reader-bar, #reader.immersive #reader-settings, #reader.immersive .nav-row { display: none; }
#reader.immersive ~ #progress { display: none; }
/* 翻页模式：正文横向分栏（每栏一屏）+ JS 翻页。
   多栏数学：column-width 必须 == 滚动容器 clientWidth，横向 padding 必须为 0——
   若容器有横向 padding，可用宽 < 100vw 会退化成单栏（正文被 overflow-y 裁掉，不分页）。
   段落左右内边距由 p 自带（栏内缩进），不放在容器上。 */
#reader.turn-page #content {
  position: absolute; top: 52px; left: 0; right: 0; bottom: 0;
  max-width: none; padding: 14px 0 24px;
  overflow-x: auto; overflow-y: hidden;
  column-width: 100vw; column-gap: 0; column-fill: auto;
  scroll-behavior: smooth;
}
#reader.turn-page #content p { padding: 0 20px; }
#reader.turn-page .tap-zone { display: none; }
#reader.turn-page .nav-row { display: none; } /* 换章走点击分区边界，底部导航在分栏流里无处安放 */
#reader.turn-page ~ #progress { display: none; }
#reader.immersive.turn-page #content { top: 0; }
#reader-settings { display: none; position: absolute; top: 52px; left: 0; right: 0; z-index: 6; padding: 12px 16px; background: var(--r-menu); border-bottom: 1px solid var(--r-border); }
#reader-settings.open { display: block; }
.theme-chips { display: flex; gap: 8px; }
.theme-chip { flex: 1; appearance: none; padding: 8px 0; border-radius: 8px; border: 1px solid var(--r-border); background: transparent; color: inherit; font-size: 12px; cursor: pointer; }
.theme-chip.active { border-color: #5b8cff; color: #5b8cff; font-weight: 600; }
.font-row { display: flex; align-items: center; gap: 10px; margin-top: 10px; }
.font-btn { flex: 1; appearance: none; padding: 8px 0; border-radius: 8px; border: 1px solid var(--r-border); background: transparent; color: inherit; font-size: 13px; cursor: pointer; }
#font-label { text-align: center; font-size: 12px; opacity: .7; }
.autonext-row { margin-top: 10px; }
/* 章内阅读进度（页面顶端 2px） */
#progress { position: fixed; top: 0; left: 0; height: 2px; width: 0; background: #5b8cff; z-index: 8; transition: width .1s linear; }`

/** 注入页面的 cfg JSON：< 转义防 </script> 提前闭合（同 watch 页既有做法） */
function pageCfgJson(cfg) {
  return JSON.stringify(cfg).replace(/</g, '\\u003c')
}

/** 页面骨架（doctype/head/共享样式 + 追加样式），body 内容由各页自带 */
function pageShell(title, extraCss, bodyHtml, headExtra) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${title}</title>
${headExtra || ''}
<style>
${PAGE_CSS}${extraCss}
</style>
<style>
/* 四页共享：电脑离线横幅（健康检测失败时显示，setOffline 各页自控） */
#offline-banner { position: fixed; top: 0; left: 0; right: 0; z-index: 9; padding: 8px 14px; text-align: center; font-size: 12px; line-height: 1.6; background: #b45309; color: #fff; }
</style>
</head>
<body>
<div id="offline-banner" hidden>电脑可能已休眠、锁屏或离开了同一 Wi-Fi，播放可能中断</div>
${bodyHtml}
</body>
</html>`
}

/** 视频页增强样式：控制芯片（倍速/连播，悬浮于画面右上）+ 双击 seek 浮动提示 */
const WATCH_CSS = `
#vchips { position: absolute; top: 8px; right: 8px; z-index: 3; display: flex; gap: 6px; }
.v-chip { appearance: none; border: none; border-radius: 999px; background: rgba(0,0,0,.55); color: #fff; font-size: 11px; padding: 5px 10px; cursor: pointer; text-decoration: none; }
.v-chip.off { color: rgba(255,255,255,.5); }
#seek-flash { position: absolute; top: 50%; transform: translateY(-50%); z-index: 3; font-size: 24px; font-weight: 700; color: #fff; text-shadow: 0 2px 10px rgba(0,0,0,.65); opacity: 0; pointer-events: none; }
#seek-flash.left { left: 16%; }
#seek-flash.right { right: 16%; }
#seek-flash.show { animation: seekflash .7s ease; }
@keyframes seekflash { 0% { opacity: 0 } 25% { opacity: 1 } 100% { opacity: 0 } }`

export function buildWatchHtml(cfg, head) {
  const json = pageCfgJson(cfg)
  return pageShell('zplayer · 选集', WATCH_CSS, `<header>
  <h1 id="film-title">zplayer</h1>
  <p class="meta" id="film-meta"></p>
</header>
<div id="player-box">
  <video id="video" controls playsinline preload="metadata"></video>
  <div id="vchips">
    <a id="remote-chip" class="v-chip" href="${''}">遥控</a>
    <button id="rate-chip" class="v-chip">倍速 1x</button>
    <button id="autonext-chip" class="v-chip">连播 开</button>
  </div>
  <div id="seek-flash"></div>
  <div id="net-status"></div>
  <div id="msg"></div>
</div>
<div id="eps"></div>
<script>window.__SHARE__ = ${json};</script>
<script>
(function () {
  var cfg = window.__SHARE__ || {}
  var state = { list: [], current: cfg.current || 0, hls: null, pendingSeek: 0 }
  var video = document.getElementById('video')
  var msg = document.getElementById('msg')
  var statusEl = document.getElementById('net-status')
  var flash = document.getElementById('seek-flash')
  var RATES = [1, 1.25, 1.5, 2]
  var rateIdx = 0
  var autoNext = true
  var lastTapAt = 0
  var lastTapX = 0
  var lastPosSave = 0
  var wakeLock = null

  // ── 手机观看进度上报（fire-and-forget cmd，30s 节流 + 暂停/播完即时上报；桌面写回播放历史）──
  var lastProgressPush = 0
  function pushProgress(immediate) {
    if (!cfg.cmdUrl || !Number.isFinite(video.currentTime)) return
    var now = Date.now()
    if (!immediate && now - lastProgressPush < 30000) return
    lastProgressPush = now
    fetch(cfg.cmdUrl + '&cmd=' + encodeURIComponent(JSON.stringify({
      type: 'progress',
      ep: state.current,
      t: Math.floor(video.currentTime),
      dur: Number.isFinite(video.duration) ? Math.floor(video.duration) : 0,
    }))).catch(function () {})
  }

  // ── 电脑健康检测：休眠/断开时给明确状态而不是无限缓冲 ──
  var offline = false
  function setOffline(v) {
    if (v === offline) return
    offline = v
    var b = document.getElementById('offline-banner')
    if (b) b.hidden = !v
  }
  function checkHealth() {
    if (document.hidden || !cfg.healthUrl) return
    fetch(cfg.healthUrl, { cache: 'no-store' }).then(function (r) { setOffline(!r.ok) }).catch(function () { setOffline(true) })
  }
  setInterval(checkHealth, 10000)
  checkHealth()

  function fmt(sec) {
    if (!Number.isFinite(sec) || sec < 0) sec = 0
    var m = Math.floor(sec / 60)
    var s = Math.floor(sec % 60)
    return m + ':' + (s < 10 ? '0' : '') + s
  }

  // ── 续播（localStorage：shareId → { 集下标: 秒 }，同桌面/手机播放历史语义）──
  function loadPosMap() {
    try { return JSON.parse(localStorage.getItem('zplayer:share-video-pos') || '{}') || {} }
    catch (e) { return {} }
  }
  function savePos(ep, sec) {
    if (!cfg.shareId) return
    try {
      var map = loadPosMap()
      var per = map[cfg.shareId] || {}
      per[ep] = Math.floor(sec)
      // 只保留最近 8 个 shareId（与服务端分享 LRU 对齐）：重建 key 顺序把当前挪到末尾
      var keys = Object.keys(map).filter(function (k) { return k !== cfg.shareId })
      keys.push(cfg.shareId)
      while (keys.length > 8) {
        var drop = keys.shift()
        delete map[drop]
      }
      map[cfg.shareId] = per
      localStorage.setItem('zplayer:share-video-pos', JSON.stringify(map))
    } catch (e) { /* 存不住就只有本次会话内续播 */ }
  }
  function loadPos(ep) {
    if (!cfg.shareId) return 0
    var per = loadPosMap()[cfg.shareId] || {}
    var t = Number(per[ep]) || 0
    return t > 5 ? t : 0
  }
  function flash(text, side) {
    if (!flash) return
    flash.textContent = text
    flash.classList.remove('left', 'right', 'show')
    void flash.offsetWidth // 重启动画
    flash.classList.add(side === 'left' ? 'left' : 'right', 'show')
  }
  function seekBy(delta) {
    if (!Number.isFinite(video.currentTime)) return
    video.currentTime = Math.max(0, video.currentTime + delta)
    flash((delta > 0 ? '+10s' : '-10s') + '（' + fmt(video.currentTime) + '）', delta > 0 ? 'right' : 'left')
  }

  // ── 双击快进快退（左半屏 -10s / 右半屏 +10s；touchend 配对检测 + 桌面 dblclick）──
  // touchstart 记录时点/位置：长按与拖动（含原生进度条拖拽）不算点按，防止误触发跳秒
  var touchStart = { at: 0, x: 0, y: 0 }
  function tapDetected(x) {
    var now = Date.now()
    if (now - lastTapAt < 350 && Math.abs(x - lastTapX) < 90) {
      lastTapAt = 0
      var rect = video.getBoundingClientRect()
      seekBy(x - rect.left < rect.width / 2 ? -10 : 10)
      return
    }
    lastTapAt = now
    lastTapX = x
  }
  video.addEventListener('touchstart', function (e) {
    var t = e.touches && e.touches[0]
    if (t) touchStart = { at: Date.now(), x: t.clientX, y: t.clientY }
  }, { passive: true })
  video.addEventListener('touchend', function (e) {
    var t = e.changedTouches && e.changedTouches[0]
    if (!t) return
    if (Date.now() - touchStart.at > 300 || Math.abs(t.clientX - touchStart.x) > 24 || Math.abs(t.clientY - touchStart.y) > 24) {
      lastTapAt = 0 // 拖动/长按（含进度条拖拽）：作废配对，不当成点按
      return
    }
    tapDetected(t.clientX)
  }, { passive: true })
  video.addEventListener('dblclick', function (e) {
    lastTapAt = 0
    var rect = video.getBoundingClientRect()
    seekBy(e.clientX - rect.left < rect.width / 2 ? -10 : 10)
  })

  // ── 倍速（localStorage 记忆；defaultPlaybackRate 保证换集后不回落 1x）──
  function applyRate(idx) {
    if (idx < 0) idx = RATES.length - 1
    if (idx >= RATES.length) idx = 0
    rateIdx = idx
    video.playbackRate = RATES[idx]
    video.defaultPlaybackRate = RATES[idx]
    var chip = document.getElementById('rate-chip')
    if (chip) chip.textContent = RATES[idx] === 1 ? '倍速 1x' : '倍速 ' + RATES[idx] + 'x'
    try { localStorage.setItem('zplayer:share-video-rate', String(idx)) } catch (e) {}
  }
  document.getElementById('rate-chip').addEventListener('click', function () { applyRate(rateIdx + 1) })

  // ── 长按 2× 临时倍速（MarcoMovie 借鉴 S11，TouchPlayerGesture 语义）：600ms 触发、
  // 松手还原。临时层——不写 localStorage、不动 rateIdx/defaultPlaybackRate，还原即
  // 回到 applyRate 当前档；拖动/进度条拖拽取消；双击配对不受影响（长按 >300ms
  // 本就不参与 tap 配对；touchmove 超阈值处还会作废配对）。ES5 内嵌模板风格。
  var holdTimer = 0
  var holdBoost = false
  function holdStart() {
    if (holdBoost) return
    holdBoost = true
    video.playbackRate = 2
    flash('2.0× 倍速播放中 · 松手恢复', 'right')
  }
  function holdEnd() {
    clearTimeout(holdTimer)
    if (!holdBoost) return
    holdBoost = false
    video.playbackRate = RATES[rateIdx]
    flash('恢复 ' + RATES[rateIdx] + 'x', 'right')
  }
  video.addEventListener('touchstart', function (e) {
    var t = e.touches && e.touches[0]
    if (!t) return
    clearTimeout(holdTimer)
    holdTimer = setTimeout(holdStart, 600)
  }, { passive: true })
  video.addEventListener('touchmove', function () {
    clearTimeout(holdTimer) // 拖动/进度条拖拽取消长按
  }, { passive: true })
  video.addEventListener('touchend', holdEnd, { passive: true })
  video.addEventListener('touchcancel', holdEnd, { passive: true })

  // ── 自动连播开关（localStorage 记忆）──
  function applyAutoNext(on) {
    autoNext = on
    var chip = document.getElementById('autonext-chip')
    if (chip) {
      chip.textContent = on ? '连播 开' : '连播 关'
      chip.classList.toggle('off', !on)
    }
    try { localStorage.setItem('zplayer:share-video-autonext', on ? '1' : '0') } catch (e) {}
  }
  document.getElementById('autonext-chip').addEventListener('click', function () { applyAutoNext(!autoNext) })
  // 遥控入口：跳 /remote（手机当桌面播放器遥控器）；href 服务端注入后置空占位
  var remoteChip = document.getElementById('remote-chip')
  if (cfg.remoteUrl) remoteChip.href = cfg.remoteUrl
  else remoteChip.style.display = 'none'
  // 启动恢复偏好（倍率档 / 连播开关）
  var savedRate = Number((function () { try { return localStorage.getItem('zplayer:share-video-rate') } catch (e) { return null } })() || '0')
  rateIdx = Number.isFinite(savedRate) && savedRate >= 0 && savedRate < RATES.length ? savedRate : 0
  applyRate(rateIdx)
  var savedAuto = (function () { try { return localStorage.getItem('zplayer:share-video-autonext') } catch (e) { return null } })()
  applyAutoNext(savedAuto !== '0') // 缺省开

  // ── 屏幕常亮（播放中申请 Wake Lock；暂停/熄屏释放，回前台自动补申请）──
  function requestWake() {
    if (!navigator.wakeLock || wakeLock) return
    navigator.wakeLock.request('screen').then(function (l) { wakeLock = l }).catch(function () {})
  }
  function releaseWake() {
    if (!wakeLock) return
    try { wakeLock.release() } catch (e) {}
    wakeLock = null
  }
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && !video.paused) requestWake()
  })

  // ── Media Session：锁屏/通知栏控制（歌名=集名、专辑=剧名、封面、±10s/上下集）──
  function setupMediaSession(ep) {
    if (!navigator.mediaSession) return
    try {
      navigator.mediaSession.metadata = new window.MediaMetadata({
        title: (ep && ep.name) || ('第' + (state.current + 1) + '集'),
        artist: document.getElementById('film-title').textContent || 'zplayer',
        album: document.getElementById('film-title').textContent || 'zplayer',
        artwork: cfg.coverUrl ? [{ src: cfg.coverUrl, sizes: '512x512' }] : [],
      })
      navigator.mediaSession.setActionHandler('play', function () { video.play().catch(function () {}) })
      navigator.mediaSession.setActionHandler('pause', function () { video.pause() })
      navigator.mediaSession.setActionHandler('seekbackward', function () { seekBy(-10) })
      navigator.mediaSession.setActionHandler('seekforward', function () { seekBy(10) })
      navigator.mediaSession.setActionHandler('previoustrack', function () { if (state.current > 0) play(state.current - 1) })
      navigator.mediaSession.setActionHandler('nexttrack', function () { if (state.current < state.list.length - 1) play(state.current + 1) })
    } catch (e) { /* 环境不支持当没有 */ }
  }

  // ── 播放事件层：缓冲提示 / 进度节流保存 / 续播恢复 / 连播 / 常亮 ──
  video.onwaiting = function () { note('缓冲中…') }
  video.onplaying = function () {
    note('')
    requestWake()
  }
  video.onpause = function () {
    releaseWake()
    if (Number.isFinite(video.currentTime)) savePos(state.current, video.currentTime)
    pushProgress(true) // 暂停即时上报进度（写回桌面播放历史）
  }
  video.onstalled = function () { note('网络较慢，缓冲中…') }
  video.addEventListener('timeupdate', function () {
    if (Number.isFinite(video.currentTime) && Date.now() - lastPosSave > 5000) {
      lastPosSave = Date.now()
      savePos(state.current, video.currentTime)
    }
    pushProgress(false) // 30s 节流上报
  })
  video.addEventListener('loadedmetadata', function () {
    // 续播恢复：metadata 就绪后跳到上次位置（片尾 15s 内不续，当作看完）
    var t = state.pendingSeek
    state.pendingSeek = 0
    if (t > 5 && (!Number.isFinite(video.duration) || t < video.duration - 15)) {
      video.currentTime = t
      flash('已续播 ' + fmt(t), 'left')
    }
  })
  video.addEventListener('ended', function () {
    savePos(state.current, 0)
    releaseWake()
    pushProgress(true) // 播完即上报（桌面历史标完）
    if (autoNext && state.current < state.list.length - 1) {
      flash('自动连播 · 下一集', 'right')
      play(state.current + 1)
    }
  })

  function showMsg(text) { msg.textContent = text; msg.style.display = 'flex' }
  function hideMsg() { msg.style.display = 'none' }
  function note(text) { if (statusEl) statusEl.textContent = text || '' }
  function destroyHls() { if (state.hls) { try { state.hls.destroy() } catch (e) {} state.hls = null } }

  function markActive() {
    var btns = document.querySelectorAll('.ep')
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle('active', Number(btns[i].getAttribute('data-index')) === state.current)
    }
    // 正在播滚动跟随（选集多时点播后按钮在视口外）
    var active = document.querySelector('.ep.active')
    if (active && active.scrollIntoView) active.scrollIntoView({ block: 'nearest' })
  }

  function attachHls(url) {
    var buffered = 0
    var hls = new Hls()
    state.hls = hls
    hls.loadSource(url)
    hls.attachMedia(video)
    hls.on(Hls.Events.MANIFEST_LOADED, function () { note('清单已加载，正在拉取分段…') })
    hls.on(Hls.Events.FRAG_BUFFERED, function () { buffered++; note('已缓冲 ' + buffered + ' 段…') })
    hls.on(Hls.Events.ERROR, function (_e, data) {
      if (data && data.fatal) {
        note('')
        showMsg('播放失败：请确认电脑上的 zplayer 正在运行，\\n且本机与电脑连着同一个 Wi-Fi')
      } else {
        note('网络重试中…（' + ((data && data.details) || '') + '）')
      }
    })
  }

  function startPlayback(url, type) {
    hideMsg()
    destroyHls()
    video.removeAttribute('src')
    video.load()
    if (type === 'hls' && window.Hls && window.Hls.isSupported()) {
      video.onerror = null
      attachHls(url)
    } else if (type === 'hls') {
      // 无 MSE 的浏览器（iPhone Safari 等）：原生 HLS
      video.onerror = function () {
        note('')
        showMsg('播放失败：请确认电脑上的 zplayer 正在运行，\\n且本机与电脑连着同一个 Wi-Fi')
      }
      video.src = url
    } else {
      // 直链（mp4 等）走原生 video；原生失败且有 hls.js 时补试一次
      // （无扩展名的 m3u8 被判成 direct 时这里兜住）
      video.onerror = function () {
        if (window.Hls && window.Hls.isSupported() && !state.hls) {
          attachHls(url)
          var p2 = video.play()
          if (p2 && p2.catch) p2.catch(function () {})
        } else {
          note('')
          showMsg('播放失败：请确认电脑上的 zplayer 正在运行，\\n且本机与电脑连着同一个 Wi-Fi')
        }
      }
      video.src = url
    }
    var p = video.play()
    if (p && p.catch) p.catch(function () {})
  }

  function play(index) {
    var ep = state.list[index]
    if (!ep) return
    // 换集保存上一集位置；本集续播位置待 metadata 就绪恢复
    if (Number.isFinite(video.currentTime) && video.currentTime > 5) savePos(state.current, video.currentTime)
    state.pendingSeek = loadPos(index)
    state.current = index
    markActive()
    note('解析播放地址…')
    fetch(cfg.resolveUrl + '&ep=' + index).then(function (r) {
      return r.json().catch(function () { return {} }).then(function (j) {
        if (!r.ok) throw new Error((j && j.error) || ('HTTP ' + r.status))
        return j
      })
    }).then(function (data) {
      if (state.current !== index || !data.url) return
      startPlayback(data.url, data.type === 'direct' ? 'direct' : 'hls')
      setupMediaSession(ep)
    }).catch(function (e) {
      note('')
      showMsg('解析播放地址失败：' + ((e && e.message) || '未知原因') + '\\n请确认电脑端停留在播放页')
    })
  }

  function loadHlsLib(cb) {
    if (window.Hls) return cb()
    var sources = [
      cfg.hlsSrc,
      'https://registry.npmmirror.com/hls.js/1.6.16/files/dist/hls.min.js',
      'https://cdn.jsdelivr.net/npm/hls.js@1.6.16/dist/hls.min.js'
    ]
    ;(function next(i) {
      if (i >= sources.length) { showMsg('播放器内核加载失败，请检查网络后刷新重试'); return }
      var s = document.createElement('script')
      s.src = sources[i]
      s.onload = function () { if (window.Hls) cb(); else next(i + 1) }
      s.onerror = function () { next(i + 1) }
      document.head.appendChild(s)
    })(0)
  }

  fetch(cfg.episodesUrl).then(function (r) {
    if (!r.ok) throw new Error(String(r.status))
    return r.json()
  }).then(function (data) {
    state.list = data.episodes || []
    document.getElementById('film-title').textContent = data.title || 'zplayer'
    var meta = []
    if (data.sourceName) meta.push('来源 ' + data.sourceName)
    if (state.list.length) meta.push(data.totalItems > state.list.length
      ? '共 ' + data.totalItems + ' 集（仅收录前 ' + state.list.length + ' 集）'
      : '共 ' + state.list.length + ' 集')
    document.getElementById('film-meta').textContent = meta.join(' · ')
    var box = document.getElementById('eps')
    if (!state.list.length) {
      box.innerHTML = '<p class="fatal">没有可分享的剧集</p>'
      return
    }
    var label = document.createElement('p')
    label.className = 'ep-label'
    label.textContent = '选集与播放都由电脑上的 zplayer 提供，请保持电脑开机且与本机在同一网络'
    box.appendChild(label)
    var grid = document.createElement('div')
    grid.className = 'eps-grid'
    state.list.forEach(function (ep, i) {
      var b = document.createElement('button')
      b.className = 'ep'
      b.setAttribute('data-index', String(i))
      b.textContent = ep.name || ('第' + (i + 1) + '集')
      b.addEventListener('click', function () {
        play(i)
        window.scrollTo({ top: 0, behavior: 'smooth' })
      })
      grid.appendChild(b)
    })
    box.appendChild(grid)
    loadHlsLib(function () {
      play(Math.min(Math.max(state.current, 0), state.list.length - 1))
    })
  }).catch(function () {
    document.getElementById('eps').innerHTML =
      '<p class="fatal">分享不存在、已过期，或电脑上的 zplayer 已关闭。<br>请在电脑上重新生成海报后扫码。</p>'
  })
})()
</script>`, head)
}

/**
 * 音乐分享页（cfg: episodesUrl / resolveUrl / current / coverUrl）。
 * 封面 + 歌曲列表 + 点播播放：audio 的 src 指向 /api/resolve 返回的 /stream 代理路径
 * （/stream 已透传 Range，音频拖动进度可用）；支持上一首/下一首、播完自动下一首、
 * 正在播高亮。音乐流是直链音频，无需 hls.js。
 */
/**
 * 音乐分享页（cfg: episodesUrl / resolveUrl / current / coverUrl）。
 * 播放器视图对齐 mobile：大封面 ↔ 歌词面板（点封面切换，LRC 时间轴滚动高亮）、
 * 可拖动 seek 进度条、播放模式（顺序/单曲/随机，localStorage 记忆）、Media Session
 * 锁屏控制、播完自动连播。歌曲列表保留在下方，正在播高亮 + 滚动跟随。
 * 点播经 /api/resolve（渲染层解析流地址 + 顺带回传 LRC 原文），audio 走 /stream 代理。
 */
export function buildMusicHtml(cfg, head) {
  const json = pageCfgJson(cfg)
  return pageShell('zplayer · 音乐分享', MUSIC_CSS, `<header>
  <h1 id="film-title">zplayer</h1>
  <p class="meta" id="film-meta"></p>
</header>
<div id="player-box">
  <div id="cover-view">
    <div id="lyrics" hidden></div>
    <img id="cover" alt="封面" hidden>
    <div id="cover-empty"><span>♪</span></div>
  </div>
  <div id="now-name">　</div>
  <audio id="audio" preload="metadata" hidden></audio>
  <div id="seek-row">
    <span id="cur-time">0:00</span>
    <input id="seek" type="range" min="0" max="100" value="0" step="0.1">
    <span id="dur-time">0:00</span>
  </div>
  <div id="transport">
    <button id="mode-btn" class="t-btn small" title="播放模式">顺序</button>
    <button id="prev-btn" class="t-btn" title="上一首">
      <svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor"><path d="M6 6h2v12H6zM9.5 12l8.5 6V6z"/></svg>
    </button>
    <button id="play-btn" class="t-btn big" title="播放/暂停">
      <svg id="ic-play" viewBox="0 0 24 24" width="30" height="30" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
      <svg id="ic-pause" viewBox="0 0 24 24" width="30" height="30" fill="currentColor" style="display:none"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>
    </button>
    <button id="next-btn" class="t-btn" title="下一首">
      <svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor"><path d="M16 6h2v12h-2zM6 18l8.5-6L6 6z"/></svg>
    </button>
  </div>
  <div id="net-status"></div>
  <div id="msg"></div>
</div>
<div id="eps"></div>
<script>window.__SHARE__ = ${json};</script>
<script>
(function () {
  var cfg = window.__SHARE__ || {}
  var state = { list: [], current: cfg.current || 0, lyric: [], lyricPlain: [], mode: 'list' }
  var audio = document.getElementById('audio')
  var msg = document.getElementById('msg')
  var statusEl = document.getElementById('net-status')
  var coverView = document.getElementById('cover-view')
  var cover = document.getElementById('cover')
  var lyricsBox = document.getElementById('lyrics')
  var seek = document.getElementById('seek')
  var playBtn = document.getElementById('play-btn')
  var icPlay = document.getElementById('ic-play')
  var icPause = document.getElementById('ic-pause')
  var seeking = false
  var coverOk = false

  // ── 电脑健康检测：休眠/断开时给明确状态而不是无限缓冲 ──
  var offline = false
  function setOffline(v) {
    if (v === offline) return
    offline = v
    var b = document.getElementById('offline-banner')
    if (b) b.hidden = !v
  }
  function checkHealth() {
    if (document.hidden || !cfg.healthUrl) return
    fetch(cfg.healthUrl, { cache: 'no-store' }).then(function (r) { setOffline(!r.ok) }).catch(function () { setOffline(true) })
  }
  setInterval(checkHealth, 10000)
  checkHealth()

  function showMsg(text) { msg.textContent = text; msg.style.display = 'flex' }
  function hideMsg() { msg.style.display = 'none' }
  function note(text) { if (statusEl) statusEl.textContent = text || '' }

  // ── 播放模式（localStorage 记忆）：顺序 / 单曲 / 随机 ──
  var MODE_LABEL = { list: '顺序', one: '单曲', shuffle: '随机' }
  function loadMode() {
    var m = ''
    try { m = localStorage.getItem('zplayer:share-music-mode') || '' } catch (e) {}
    return MODE_LABEL[m] ? m : 'list'
  }
  function applyMode(mode) {
    state.mode = mode
    document.getElementById('mode-btn').textContent = MODE_LABEL[mode]
    try { localStorage.setItem('zplayer:share-music-mode', mode) } catch (e) {}
  }
  function nextIndexByMode(reason) {
    var len = state.list.length
    if (!len) return -1
    if (state.mode === 'one') return reason === 'ended' ? state.current : -1
    if (state.mode === 'shuffle') {
      if (len === 1) return state.current
      var r = state.current
      while (r === state.current) r = Math.floor(Math.random() * len)
      return r
    }
    if (reason === 'ended') return state.current < len - 1 ? state.current + 1 : -1
    return -1
  }

  // ── LRC 解析与滚动歌词（时间轴行高亮；无时间戳 → 纯文本面板）──
  function loadLyric(raw) {
    state.lyric = []
    state.lyricPlain = []
    lyricsBox.textContent = ''
    var text = String(raw || '')
    if (!text) { lyricsBox.innerHTML = '<p class="lyric-empty">暂无歌词</p>'; return }
    var hasTime = false
    var lines = text.split('\\n')
    for (var i = 0; i < lines.length; i++) {
      var m = lines[i].match(/^\\[(\\d{2}):(\\d{2})\\.(\\d{2,3})\\](.*)/)
      if (m) {
        hasTime = true
        var t = Number(m[1]) * 60 + Number(m[2]) + Number(m[3]) / (m[3].length === 3 ? 1000 : 100)
        state.lyric.push({ time: t, text: m[4].trim() })
      }
    }
    if (hasTime && state.lyric.length) {
      state.lyric.sort(function (a, b) { return a.time - b.time })
      state.lyric.forEach(function (line, i) {
        var p = document.createElement('p')
        p.className = 'lyric-line'
        p.setAttribute('data-index', String(i))
        p.textContent = line.text || '···'
        lyricsBox.appendChild(p)
      })
    } else {
      state.lyricPlain = text.split('\\n').filter(function (l) { return l.trim() })
      state.lyricPlain.forEach(function (l) {
        var p = document.createElement('p')
        p.className = 'lyric-line'
        p.textContent = l
        lyricsBox.appendChild(p)
      })
    }
  }
  function syncLyric() {
    if (!state.lyric.length || lyricsBox.hidden) return
    var t = audio.currentTime || 0
    var idx = -1
    for (var i = 0; i < state.lyric.length; i++) {
      if (state.lyric[i].time <= t) idx = i
      else break
    }
    var actives = lyricsBox.querySelectorAll('.lyric-line.active')
    for (var j = 0; j < actives.length; j++) actives[j].classList.remove('active')
    if (idx < 0) return
    var el = lyricsBox.querySelector('.lyric-line[data-index="' + idx + '"]')
    if (!el) return
    el.classList.add('active')
    lyricsBox.scrollTop = el.offsetTop - lyricsBox.clientHeight / 2
  }

  function fmt(sec) {
    if (!Number.isFinite(sec) || sec < 0) sec = 0
    var m = Math.floor(sec / 60)
    var s = Math.floor(sec % 60)
    return m + ':' + (s < 10 ? '0' : '') + s
  }

  function setPlayingUI(playing) {
    icPlay.style.display = playing ? 'none' : 'block'
    icPause.style.display = playing ? 'block' : 'none'
  }

  function setupMediaSession(item) {
    if (!window.navigator.mediaSession) return
    try {
      window.navigator.mediaSession.metadata = new window.MediaMetadata({
        title: item.name || 'zplayer',
        artist: cfg.title || 'zplayer 分享',
        album: cfg.title || 'zplayer',
        artwork: cfg.coverUrl ? [{ src: cfg.coverUrl, sizes: '512x512' }] : [],
      })
      window.navigator.mediaSession.setActionHandler('play', function () { audio.play().catch(function () {}) })
      window.navigator.mediaSession.setActionHandler('pause', function () { audio.pause() })
      window.navigator.mediaSession.setActionHandler('previoustrack', function () { manualStep(-1) })
      window.navigator.mediaSession.setActionHandler('nexttrack', function () { manualStep(1) })
      window.navigator.mediaSession.setActionHandler('seekto', function (d) { if (d.seekTime != null) audio.currentTime = d.seekTime })
    } catch (e) { /* 不支持就当没有 */ }
  }

  function markActive() {
    var btns = document.querySelectorAll('.track')
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle('active', Number(btns[i].getAttribute('data-index')) === state.current)
    }
    var prev = document.getElementById('prev-btn')
    var next = document.getElementById('next-btn')
    // 仅顺序模式按边界禁用；单曲/随机下上/下一首永远可按
    if (prev) prev.disabled = state.mode === 'list' && state.current <= 0
    if (next) next.disabled = state.mode === 'list' && state.current >= state.list.length - 1
    // 正在播滚动跟随
    var active = document.querySelector('.track.active')
    if (active && active.scrollIntoView) active.scrollIntoView({ block: 'nearest' })
  }

  /** 手动上/下一首：顺序模式夹边界；随机模式随机换一首 */
  function manualStep(dir) {
    var len = state.list.length
    if (!len) return
    if (state.mode === 'shuffle' && len > 1) {
      var r = state.current
      while (r === state.current) r = Math.floor(Math.random() * len)
      play(r)
      return
    }
    var target = state.current + dir
    if (target < 0 || target >= len) return
    play(target)
  }

  function play(index) {
    var item = state.list[index]
    if (!item) return
    state.current = index
    markActive()
    document.getElementById('now-name').textContent = item.name || ('第' + (index + 1) + '首')
    loadLyric('')
    note('解析播放地址…')
    fetch(cfg.resolveUrl + '&ep=' + index).then(function (r) {
      return r.json().catch(function () { return {} }).then(function (j) {
        if (!r.ok) throw new Error((j && j.error) || ('HTTP ' + r.status))
        return j
      })
    }).then(function (data) {
      if (state.current !== index || !data.url) return
      hideMsg()
      loadLyric(data.lyric)
      audio.src = data.url
      setupMediaSession(item)
      var p = audio.play()
      if (p && p.catch) p.catch(function () {})
    }).catch(function (e) {
      note('')
      showMsg('解析播放地址失败：' + ((e && e.message) || '未知原因') + '\\n请确认电脑端停留在对应页面')
    })
  }

  // ── 进度条与时间 ──
  audio.addEventListener('timeupdate', function () {
    if (!seeking && Number.isFinite(audio.duration) && audio.duration > 0) {
      seek.value = String((audio.currentTime / audio.duration) * 100)
    }
    document.getElementById('cur-time').textContent = fmt(audio.currentTime)
    document.getElementById('dur-time').textContent = fmt(audio.duration)
    syncLyric()
  })
  seek.addEventListener('input', function () {
    seeking = true
    document.getElementById('cur-time').textContent = fmt((Number(seek.value) / 100) * (audio.duration || 0))
  })
  seek.addEventListener('change', function () {
    if (Number.isFinite(audio.duration)) audio.currentTime = (Number(seek.value) / 100) * audio.duration
    seeking = false
  })

  // ── 播放/暂停与模式 ──
  playBtn.addEventListener('click', function () {
    if (!audio.src) { play(state.current); return }
    if (audio.paused) audio.play().catch(function () {})
    else audio.pause()
  })
  audio.addEventListener('play', function () { setPlayingUI(true) })
  audio.addEventListener('pause', function () { setPlayingUI(false) })
  audio.addEventListener('loadedmetadata', function () {
    document.getElementById('dur-time').textContent = fmt(audio.duration)
  })
  document.getElementById('mode-btn').addEventListener('click', function () {
    var order = ['list', 'one', 'shuffle']
    var cur = order.indexOf(state.mode)
    applyMode(order[(cur + 1) % order.length])
    markActive() // 模式切换重算上/下一首的禁用态
  })
  document.getElementById('prev-btn').addEventListener('click', function () { manualStep(-1) })
  document.getElementById('next-btn').addEventListener('click', function () { manualStep(1) })

  // 播完按模式连播：顺序（最后一首停）/ 单曲循环 / 随机
  audio.addEventListener('ended', function () {
    var next = nextIndexByMode('ended')
    if (state.mode === 'one') {
      audio.currentTime = 0
      audio.play().catch(function () {})
      return
    }
    if (next >= 0) play(next)
  })

  // 封面 ↔ 歌词切换（mobile 播放页同款交互）：coverOk 跟踪图片实际加载态，
  // 刷新两块互斥显示——不直接操作 hidden 属性外的样式，避免属性与样式打架叠显
  function refreshCoverView() {
    var showLyrics = !lyricsBox.hidden
    cover.hidden = showLyrics || !coverOk
    document.getElementById('cover-empty').style.display = (!showLyrics && !coverOk) ? 'flex' : 'none'
  }
  coverView.addEventListener('click', function () {
    lyricsBox.hidden = !lyricsBox.hidden
    refreshCoverView()
  })

  audio.onwaiting = function () { note('缓冲中…') }
  audio.onplaying = function () { note('') }
  audio.onstalled = function () { note('网络较慢，缓冲中…') }
  audio.onerror = function () {
    note('')
    showMsg('播放失败：请确认电脑上的 zplayer 正在运行，\\n且本机与电脑连着同一个 Wi-Fi')
  }

  if (cfg.coverUrl) {
    cover.onload = function () { coverOk = true; refreshCoverView() }
    cover.onerror = function () { coverOk = false; refreshCoverView() }
    cover.src = cfg.coverUrl
  } else {
    refreshCoverView()
  }
  applyMode(loadMode())

  fetch(cfg.episodesUrl).then(function (r) {
    if (!r.ok) throw new Error(String(r.status))
    return r.json()
  }).then(function (data) {
    state.list = data.episodes || []
    document.getElementById('film-title').textContent = data.title || 'zplayer'
    var meta = []
    if (data.sourceName) meta.push('来源 ' + data.sourceName)
    if (state.list.length) meta.push(data.totalItems > state.list.length
      ? '共 ' + data.totalItems + ' 首（仅收录前 ' + state.list.length + ' 首）'
      : '共 ' + state.list.length + ' 首')
    document.getElementById('film-meta').textContent = meta.join(' · ')
    var box = document.getElementById('eps')
    if (!state.list.length) {
      box.innerHTML = '<p class="fatal">没有可分享的歌曲</p>'
      return
    }
    var label = document.createElement('p')
    label.className = 'ep-label'
    label.textContent = '点播与播放都由电脑上的 zplayer 提供，请保持电脑开机且与本机在同一网络'
    box.appendChild(label)
    var list = document.createElement('div')
    list.className = 'track-list'
    state.list.forEach(function (item, i) {
      var b = document.createElement('button')
      b.className = 'track'
      b.setAttribute('data-index', String(i))
      b.textContent = item.name || ('第' + (i + 1) + '首')
      b.addEventListener('click', function () {
        play(i)
        window.scrollTo({ top: 0, behavior: 'smooth' })
      })
      list.appendChild(b)
    })
    box.appendChild(list)
    markActive()
    play(Math.min(Math.max(state.current, 0), state.list.length - 1))
  }).catch(function () {
    document.getElementById('eps').innerHTML =
      '<p class="fatal">分享不存在、已过期，或电脑上的 zplayer 已关闭。<br>请在电脑上重新生成海报后扫码。</p>'
  })
})()
</script>`, head)
}

/**
 * 小说分享页（cfg: episodesUrl / contentUrl / current）。
 * 章节列表 + 阅读器视图。阅读体验对齐 mobile 端阅读器：四主题（默认/纸张/护眼/夜间，
 * 色值取 mobile READER_THEMES 同款）、字号步进（localStorage 记忆）、首行缩进排版、
 * 点击分区翻章（左/右 30% 翻章、中间 40% 沉浸模式）、章内滚动进度条、章节滚动位置恢复。
 * 正文按 \n 逐行 textContent 分段渲染，绝不 innerHTML（正文来自桌面端解析的任意源页面，
 * 必须当不可信内容处理）。
 */
export function buildNovelHtml(cfg, head) {
  const json = pageCfgJson(cfg)
  return pageShell('zplayer · 小说分享', NOVEL_CSS + READER_CSS, `<header>
  <h1 id="film-title">zplayer</h1>
  <p class="meta" id="film-meta"></p>
</header>
<div id="eps"></div>
<div id="reader" class="theme-dark" hidden>
  <div id="reader-bar">
    <button id="back-btn" class="nav-btn">← 目录</button>
    <span id="reader-title"></span>
    <button id="settings-btn" class="nav-btn" title="阅读设置">Aa</button>
  </div>
  <div id="reader-settings">
    <div class="theme-chips">
      <button class="theme-chip" data-theme="light">默认</button>
      <button class="theme-chip" data-theme="sepia">纸张</button>
      <button class="theme-chip" data-theme="green">护眼</button>
      <button class="theme-chip" data-theme="dark">夜间</button>
    </div>
    <div class="font-row">
      <button id="font-minus" class="font-btn">A－</button>
      <span id="font-label">18px</span>
      <button id="font-plus" class="font-btn">A＋</button>
    </div>
    <div class="autonext-row">
      <button id="autonext-toggle" class="font-btn">自动加载下一章：开</button>
      <button id="turn-toggle" class="font-btn">翻页模式：滚动</button>
    </div>
  </div>
  <div id="content"></div>
  <div class="tap-zone" id="zone-left"></div>
  <div class="tap-zone" id="zone-center"></div>
  <div class="tap-zone" id="zone-right"></div>
  <div class="nav-row">
    <button id="prev-btn" class="nav-btn">← 上一章</button>
    <button id="next-btn" class="nav-btn">下一章 →</button>
  </div>
</div>
<div id="progress"></div>
<div id="net-status"></div>
<div id="msg"></div>
<script>window.__SHARE__ = ${json};</script>
<script>
(function () {
  var cfg = window.__SHARE__ || {}
  var state = { list: [], current: cfg.current || 0, fontIdx: 1, scrollPos: {}, hScroll: {}, autoNext: true, loadingChapter: false, scrolledSinceOpen: false, turn: 'scroll' }
  var msg = document.getElementById('msg')
  var statusEl = document.getElementById('net-status')
  var epsBox = document.getElementById('eps')
  var reader = document.getElementById('reader')
  var contentBox = document.getElementById('content')
  var progress = document.getElementById('progress')

  // ── 电脑健康检测：休眠/断开时给明确状态而不是无限缓冲 ──
  var offline = false
  function setOffline(v) {
    if (v === offline) return
    offline = v
    var b = document.getElementById('offline-banner')
    if (b) b.hidden = !v
  }
  function checkHealth() {
    if (document.hidden || !cfg.healthUrl) return
    fetch(cfg.healthUrl, { cache: 'no-store' }).then(function (r) { setOffline(!r.ok) }).catch(function () { setOffline(true) })
  }
  setInterval(checkHealth, 10000)
  checkHealth()

  var FONT_STEPS = [16, 18, 20, 22, 24, 28]
  var THEME_KEYS = ['light', 'sepia', 'green', 'dark']
  var THEME_BG = { light: '#FFFFFF', sepia: '#F5EDDF', green: '#CCE8CF', dark: '#1A1A2E' }

  function showMsg(text) { msg.textContent = text; msg.style.display = 'flex' }
  function hideMsg() { msg.style.display = 'none' }
  function note(text) { if (statusEl) statusEl.textContent = text || '' }

  // ── 阅读偏好（localStorage 记忆，跨会话生效）──
  function loadPref(key, fallback) {
    try { return localStorage.getItem(key) || fallback } catch (e) { return fallback }
  }
  function savePref(key, value) {
    try { localStorage.setItem(key, value) } catch (e) { /* 隐私模式存不住就只影响本次 */ }
  }
  function applyTheme(theme) {
    if (THEME_KEYS.indexOf(theme) < 0) theme = 'dark'
    for (var i = 0; i < THEME_KEYS.length; i++) {
      reader.classList.toggle('theme-' + THEME_KEYS[i], THEME_KEYS[i] === theme)
    }
    var chips = document.querySelectorAll('.theme-chip')
    for (var j = 0; j < chips.length; j++) {
      chips[j].classList.toggle('active', chips[j].getAttribute('data-theme') === theme)
    }
    savePref('zplayer:share-reader-theme', theme)
  }
  function applyFont(idx) {
    if (idx < 0) idx = 0
    if (idx >= FONT_STEPS.length) idx = FONT_STEPS.length - 1
    state.fontIdx = idx
    contentBox.style.fontSize = FONT_STEPS[idx] + 'px'
    document.getElementById('font-label').textContent = FONT_STEPS[idx] + 'px'
    savePref('zplayer:share-reader-font', String(idx))
    // 翻页模式下字号变更引起分栏重排，横向位置归零避免停在页缝
    if (state.turn === 'page') contentBox.scrollLeft = 0
  }

  function markActive() {
    var btns = document.querySelectorAll('.chapter')
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle('active', Number(btns[i].getAttribute('data-index')) === state.current)
    }
    var prev = document.getElementById('prev-btn')
    var next = document.getElementById('next-btn')
    if (prev) prev.disabled = state.current <= 0
    if (next) next.disabled = state.current >= state.list.length - 1
  }

  // 正文按纯文本分段渲染：逐行 textContent，绝不 innerHTML
  function renderContent(text) {
    contentBox.textContent = ''
    var lines = String(text).split('\\n')
    for (var i = 0; i < lines.length; i++) {
      var p = document.createElement('p')
      p.textContent = lines[i]
      contentBox.appendChild(p)
    }
  }

  function openChapter(index) {
    var item = state.list[index]
    if (!item) return
    // 章内位置记下（返回本章续读）：滚动模式存纵向位置，翻页模式存横向页位置
    if (!reader.hidden) {
      state.scrollPos[state.current] = window.scrollY
      if (state.turn === 'page') state.hScroll[state.current] = contentBox.scrollLeft
    }
    state.current = index
    markActive()
    state.loadingChapter = true
    note('加载正文…')
    fetch(cfg.contentUrl + '&ep=' + index).then(function (r) {
      return r.json().catch(function () { return {} }).then(function (j) {
        if (!r.ok) throw new Error((j && j.error) || ('HTTP ' + r.status))
        return j
      })
    }).then(function (data) {
      if (typeof data.content !== 'string' || !data.content) throw new Error((data && data.error) || '正文为空')
      note('')
      hideMsg()
      document.getElementById('reader-title').textContent = item.name || ('第' + (index + 1) + '章')
      renderContent(data.content)
      // 翻页模式：新章从第一屏开始（renderContent 替换内容后 scrollWidth 变化）
      if (state.turn === 'page') contentBox.scrollLeft = 0
      epsBox.hidden = true
      reader.hidden = false
      // 断点续读：本章此前读到过（翻回再看）则恢复位置（滚动模式纵向 / 翻页模式横向）
      window.scrollTo(0, state.scrollPos[index] || 0)
      if (state.turn === 'page') contentBox.scrollLeft = state.hScroll[index] || 0
      updateProgress()
      state.loadingChapter = false
      state.scrolledSinceOpen = false
    }).catch(function (e) {
      note('')
      state.loadingChapter = false
      showMsg('正文加载失败：' + ((e && e.message) || '未知原因') + '\\n请确认电脑上的 zplayer 正在运行')
    })
  }

  function showChapters() {
    if (!reader.hidden) {
      state.scrollPos[state.current] = window.scrollY
      if (state.turn === 'page') state.hScroll[state.current] = contentBox.scrollLeft
    }
    reader.hidden = true
    epsBox.hidden = false
    updateProgress() // 回目录清掉章内进度线
    window.scrollTo(0, 0)
  }

  function updateProgress() {
    if (reader.hidden) { progress.style.width = '0'; return }
    if (window.scrollY > 60) state.scrolledSinceOpen = true
    var max = document.documentElement.scrollHeight - window.innerHeight
    var ratio = max > 0 ? Math.min(window.scrollY / max, 1) : 0
    progress.style.width = (ratio * 100).toFixed(2) + '%'
    // 滚动到底自动加载下一章（mobile autoLoadNext 同款）。护栏：内容须可滚（max>300，
    // 短章不穿透连跳）、本章确实开始读了、不在加载中、设置未关
    if (state.autoNext && !state.loadingChapter && state.scrolledSinceOpen
      && max > 300 && state.current < state.list.length - 1
      && window.scrollY >= max - 80) {
      state.loadingChapter = true
      note('本章结束，自动加载下一章…')
      openChapter(state.current + 1)
    }
  }
  window.addEventListener('scroll', updateProgress, { passive: true })

  fetch(cfg.episodesUrl).then(function (r) {
    if (!r.ok) throw new Error(String(r.status))
    return r.json()
  }).then(function (data) {
    state.list = data.episodes || []
    document.getElementById('film-title').textContent = data.title || 'zplayer'
    var meta = []
    if (data.sourceName) meta.push('来源 ' + data.sourceName)
    if (state.list.length) meta.push(data.totalItems > state.list.length
      ? '共 ' + data.totalItems + ' 章（仅收录前 ' + state.list.length + ' 章）'
      : '共 ' + state.list.length + ' 章')
    document.getElementById('film-meta').textContent = meta.join(' · ')
    if (!state.list.length) {
      epsBox.innerHTML = '<p class="fatal">没有可分享的章节</p>'
      return
    }
    var label = document.createElement('p')
    label.className = 'ep-label'
    label.textContent = '章节与正文都由电脑上的 zplayer 提供，请保持电脑开机且与本机在同一网络'
    epsBox.appendChild(label)
    var list = document.createElement('div')
    list.className = 'chapter-list'
    state.list.forEach(function (ch, i) {
      var b = document.createElement('button')
      b.className = 'chapter'
      b.setAttribute('data-index', String(i))
      b.textContent = ch.name || ('第' + (i + 1) + '章')
      b.addEventListener('click', function () { openChapter(i) })
      list.appendChild(b)
    })
    epsBox.appendChild(list)
    markActive()
    applyTheme(loadPref('zplayer:share-reader-theme', 'dark'))
    // 0 是合法下标（16px 最小档），不能用 || 兜底（会把 0 吃成 1）
    var savedFont = Number(loadPref('zplayer:share-reader-font', '1'))
    applyFont(Number.isFinite(savedFont) ? savedFont : 1)
    // 自动打开上次读到的章节（续读）；失败走 openChapter 内的浮层提示
    openChapter(Math.min(Math.max(state.current, 0), state.list.length - 1))
  }).catch(function () {
    epsBox.innerHTML =
      '<p class="fatal">分享不存在、已过期，或电脑上的 zplayer 已关闭。<br>请在电脑上重新生成海报后扫码。</p>'
  })

  document.getElementById('back-btn').addEventListener('click', showChapters)
  document.getElementById('prev-btn').addEventListener('click', function () { if (state.current > 0) openChapter(state.current - 1) })
  document.getElementById('next-btn').addEventListener('click', function () { if (state.current < state.list.length - 1) openChapter(state.current + 1) })
  document.getElementById('settings-btn').addEventListener('click', function () {
    document.getElementById('reader-settings').classList.toggle('open')
  })
  var chips = document.querySelectorAll('.theme-chip')
  for (var ci = 0; ci < chips.length; ci++) {
    chips[ci].addEventListener('click', function (e) { applyTheme(e.currentTarget.getAttribute('data-theme')) })
  }
  document.getElementById('font-minus').addEventListener('click', function () { applyFont(state.fontIdx - 1) })
  document.getElementById('font-plus').addEventListener('click', function () { applyFont(state.fontIdx + 1) })
  // 自动加载下一章开关（mobile autoLoadNext 同款，localStorage 记忆）
  function applyAutoNext(on) {
    state.autoNext = on
    document.getElementById('autonext-toggle').textContent = '自动加载下一章：' + (on ? '开' : '关')
    savePref('zplayer:share-novel-autonext', on ? '1' : '0')
  }
  document.getElementById('autonext-toggle').addEventListener('click', function () { applyAutoNext(!state.autoNext) })
  applyAutoNext(loadPref('zplayer:share-novel-autonext', '1') !== '0')
  // ── 翻页模式（mobile turnPage 伪翻页）：横向分栏 + 点击分区翻页，首/末页边界切章 ──
  function applyTurn(mode) {
    state.turn = mode === 'page' ? 'page' : 'scroll'
    reader.classList.toggle('turn-page', state.turn === 'page')
    document.getElementById('turn-toggle').textContent = '翻页模式：' + (state.turn === 'page' ? '翻页' : '滚动')
    savePref('zplayer:share-reader-turn', state.turn)
    if (state.turn === 'page') contentBox.scrollLeft = 0
  }
  document.getElementById('turn-toggle').addEventListener('click', function () { applyTurn(state.turn === 'page' ? 'scroll' : 'page') })
  applyTurn(loadPref('zplayer:share-reader-turn', 'scroll'))
  /** 翻页模式步进：±一屏；首屏左翻=上一章、末屏右翻=下一章（与点击分区翻章语义衔接） */
  function pageStep(dir) {
    var w = contentBox.clientWidth
    var max = contentBox.scrollWidth - w
    if (max <= 0) {
      // 单屏章：边界即章界
      if (dir < 0 && state.current > 0) openChapter(state.current - 1)
      else if (dir > 0 && state.current < state.list.length - 1) openChapter(state.current + 1)
      return
    }
    var target = contentBox.scrollLeft + dir * w
    if (dir > 0 && target >= max - 4) {
      if (state.current < state.list.length - 1) openChapter(state.current + 1)
      return
    }
    if (dir < 0 && contentBox.scrollLeft <= 4) {
      if (state.current > 0) openChapter(state.current - 1)
      return
    }
    contentBox.scrollLeft = Math.min(Math.max(target, 0), max)
  }
  // 分区覆盖层在翻页模式已隐藏：点击直接落在正文上（横向滑动归原生滚动）
  contentBox.addEventListener('click', function (e) {
    if (state.turn !== 'page' || reader.hidden) return
    var x = e.clientX
    var w = window.innerWidth
    if (x < w * 0.3) pageStep(-1)
    else if (x > w * 0.7) pageStep(1)
    else reader.classList.toggle('immersive')
  })
  // 点击分区（同 mobile 阅读器）：左/右 30% 翻章，中间 40% 沉浸模式（显隐工具条）
  document.getElementById('zone-left').addEventListener('click', function () {
    if (state.current > 0) openChapter(state.current - 1)
  })
  document.getElementById('zone-right').addEventListener('click', function () {
    if (state.current < state.list.length - 1) openChapter(state.current + 1)
  })
  document.getElementById('zone-center').addEventListener('click', function () {
    // 进沉浸顺手关掉设置面板（否则退出沉浸后面板因 open 类残留而意外重现）
    document.getElementById('reader-settings').classList.remove('open')
    reader.classList.toggle('immersive')
  })
})()
</script>`, head)
}

const COMIC_CSS = `
#net-status { position: fixed; top: auto; bottom: calc(10px + env(safe-area-inset-bottom)); z-index: 6; }
#msg { position: fixed; z-index: 7; }
.nav-row { display: flex; gap: 8px; margin-bottom: 10px; }
#reader .nav-row { margin-top: 18px; padding: 0 16px; }
.nav-btn { appearance: none; border: 1px solid rgba(244,241,232,.16); background: rgba(244,241,232,.06); color: inherit; border-radius: 8px; padding: 9px 14px; font-size: 13px; cursor: pointer; }
.nav-btn:disabled { opacity: .35; cursor: default; }
.chapter-list { display: flex; flex-direction: column; gap: 8px; }
.chapter { appearance: none; border: 1px solid rgba(244,241,232,.16); background: rgba(244,241,232,.06); color: inherit; border-radius: 8px; padding: 11px 12px; font-size: 13px; text-align: left; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chapter.active { background: #5b8cff; border-color: #5b8cff; color: #fff; font-weight: 600; }
#reader { padding: 0 0 calc(48px + env(safe-area-inset-bottom)); }
#reader-bar { position: sticky; top: 0; z-index: 5; display: flex; align-items: center; gap: 10px; padding: 10px 16px; background: rgba(13,13,18,.94); }
#reader-title { font-size: 15px; font-weight: 600; line-height: 1.4; word-break: break-all; flex: 1; min-width: 0; }
#pages { display: flex; flex-direction: column; }
#pages img { display: block; width: 100%; min-height: 140px; background: #16161d; }`

/**
 * 漫画分享页：章节列表 → 点话取图片页（/api/pages 回相对代理路径数组）→ 竖向图片流
 * （原生 loading=lazy 逐屏加载，图片经 /stream 代理带 UA/Referer/门禁）。
 */
export function buildComicHtml(cfg, head) {
  const json = pageCfgJson(cfg)
  return pageShell('zplayer · 漫画分享', COMIC_CSS, `<header>
  <h1 id="film-title">zplayer</h1>
  <p class="meta" id="film-meta"></p>
</header>
<div id="eps"></div>
<div id="reader" hidden>
  <div id="reader-bar">
    <button id="back-btn" class="nav-btn">← 目录</button>
    <span id="reader-title"></span>
    <button id="autonext-btn" class="nav-btn">自动连话：开</button>
  </div>
  <div id="pages"></div>
  <div class="nav-row">
    <button id="prev-btn" class="nav-btn">← 上一话</button>
    <button id="next-btn" class="nav-btn">下一话 →</button>
  </div>
</div>
<div id="net-status"></div>
<div id="msg"></div>
<script>window.__SHARE__ = ${json};</script>
<script>
(function () {
  var cfg = window.__SHARE__ || {}
  var state = { list: [], current: cfg.current || 0, autoNext: true, loadingChapter: false, scrolledSinceOpen: false, preloaded: {} }
  var msg = document.getElementById('msg')
  var statusEl = document.getElementById('net-status')
  var epsBox = document.getElementById('eps')
  var reader = document.getElementById('reader')
  var pagesBox = document.getElementById('pages')

  // ── 电脑健康检测：休眠/断开时给明确状态而不是无限缓冲 ──
  var offline = false
  function setOffline(v) {
    if (v === offline) return
    offline = v
    var b = document.getElementById('offline-banner')
    if (b) b.hidden = !v
  }
  function checkHealth() {
    if (document.hidden || !cfg.healthUrl) return
    fetch(cfg.healthUrl, { cache: 'no-store' }).then(function (r) { setOffline(!r.ok) }).catch(function () { setOffline(true) })
  }
  setInterval(checkHealth, 10000)
  checkHealth()

  function showMsg(text) { msg.textContent = text; msg.style.display = 'flex' }
  function hideMsg() { msg.style.display = 'none' }
  function note(text) { if (statusEl) statusEl.textContent = text || '' }

  function markActive() {
    var btns = document.querySelectorAll('.chapter')
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle('active', Number(btns[i].getAttribute('data-index')) === state.current)
    }
    var prev = document.getElementById('prev-btn')
    var next = document.getElementById('next-btn')
    if (prev) prev.disabled = state.current <= 0
    if (next) next.disabled = state.current >= state.list.length - 1
  }

  function openChapter(index) {
    var item = state.list[index]
    if (!item) return
    state.current = index
    markActive()
    state.loadingChapter = true
    note('加载章节图片…')
    // 预加载命中：上一话打开时已后台取好本话图片列表，跳过 /api/pages 往返
    if (state.preloaded[index]) {
      renderPages(state.preloaded[index], item, index)
      return
    }
    fetch(cfg.pagesUrl + '&ep=' + index).then(function (r) {
      return r.json().catch(function () { return {} }).then(function (j) {
        if (!r.ok) throw new Error((j && j.error) || ('HTTP ' + r.status))
        return j
      })
    }).then(function (data) {
      if (!data.pages || !data.pages.length) throw new Error((data && data.error) || '章节图片为空')
      if (state.current !== index) return
      renderPages(data.pages, item, index)
    }).catch(function (e) {
      note('')
      state.loadingChapter = false
      showMsg('章节图片加载失败：' + ((e && e.message) || '未知原因') + '\\n请确认电脑上的 zplayer 正在运行')
    })
  }

  function renderPages(pages, item, index) {
    note('')
    hideMsg()
    document.getElementById('reader-title').textContent = item.name || ('第' + (index + 1) + '话')
    pagesBox.textContent = ''
    for (var i = 0; i < pages.length; i++) {
      var img = document.createElement('img')
      img.loading = 'lazy'
      img.decoding = 'async'
      img.alt = '第' + (i + 1) + '页'
      img.src = pages[i]
      pagesBox.appendChild(img)
    }
    epsBox.hidden = true
    reader.hidden = false
    window.scrollTo(0, 0)
    state.loadingChapter = false
    state.scrolledSinceOpen = false
    preloadNext(index)
  }

  /** 后台预取下一话图片列表（自动连话/手动翻话秒开；失败静默不影响当前阅读） */
  function preloadNext(index) {
    var next = index + 1
    if (next >= state.list.length || state.preloaded[next]) return
    fetch(cfg.pagesUrl + '&ep=' + next).then(function (r) { return r.ok ? r.json() : null }).then(function (j) {
      if (j && j.pages && j.pages.length) state.preloaded[next] = j.pages
    }).catch(function () {})
  }

  function showChapters() {
    reader.hidden = true
    epsBox.hidden = false
    window.scrollTo(0, 0)
  }

  fetch(cfg.episodesUrl).then(function (r) {
    if (!r.ok) throw new Error(String(r.status))
    return r.json()
  }).then(function (data) {
    state.list = data.episodes || []
    document.getElementById('film-title').textContent = data.title || 'zplayer'
    var meta = []
    if (data.sourceName) meta.push('来源 ' + data.sourceName)
    if (state.list.length) meta.push(data.totalItems > state.list.length
      ? '共 ' + data.totalItems + ' 话（仅收录前 ' + state.list.length + ' 话）'
      : '共 ' + state.list.length + ' 话')
    document.getElementById('film-meta').textContent = meta.join(' · ')
    if (!state.list.length) {
      epsBox.innerHTML = '<p class="fatal">没有可分享的章节</p>'
      return
    }
    var label = document.createElement('p')
    label.className = 'ep-label'
    label.textContent = '章节与图片都由电脑上的 zplayer 提供，请保持电脑开机且与本机在同一网络'
    epsBox.appendChild(label)
    var list = document.createElement('div')
    list.className = 'chapter-list'
    state.list.forEach(function (ch, i) {
      var b = document.createElement('button')
      b.className = 'chapter'
      b.setAttribute('data-index', String(i))
      b.textContent = ch.name || ('第' + (i + 1) + '话')
      b.addEventListener('click', function () { openChapter(i) })
      list.appendChild(b)
    })
    epsBox.appendChild(list)
    markActive()
    // 自动打开当前话（续读）；失败走 openChapter 内的浮层提示
    openChapter(Math.min(Math.max(state.current, 0), state.list.length - 1))
  }).catch(function () {
    epsBox.innerHTML =
      '<p class="fatal">分享不存在、已过期，或电脑上的 zplayer 已关闭。<br>请在电脑上重新生成海报后扫码。</p>'
  })

  document.getElementById('back-btn').addEventListener('click', showChapters)
  document.getElementById('prev-btn').addEventListener('click', function () { if (state.current > 0) openChapter(state.current - 1) })
  document.getElementById('next-btn').addEventListener('click', function () { if (state.current < state.list.length - 1) openChapter(state.current + 1) })
  // ── 滚动到底自动连话（与小说页同款护栏）：图片 lazy 加载使总高渐长，到底阈值放宽到 120 ──
  function applyAutoNext(on) {
    state.autoNext = on
    document.getElementById('autonext-btn').textContent = '自动连话：' + (on ? '开' : '关')
    try { localStorage.setItem('zplayer:share-comic-autonext', on ? '1' : '0') } catch (e) {}
  }
  document.getElementById('autonext-btn').addEventListener('click', function () { applyAutoNext(!state.autoNext) })
  applyAutoNext((function () { try { return localStorage.getItem('zplayer:share-comic-autonext') || '1' } catch (e) { return '1' } })() !== '0')
  window.addEventListener('scroll', function () {
    if (reader.hidden || !state.autoNext || state.loadingChapter) return
    if (window.scrollY > 60) state.scrolledSinceOpen = true
    var max = document.documentElement.scrollHeight - window.innerHeight
    if (!state.scrolledSinceOpen || max <= 300 || state.current >= state.list.length - 1) return
    if (window.scrollY >= max - 120) {
      state.loadingChapter = true
      note('本话结束，自动加载下一话…')
      openChapter(state.current + 1)
    }
  }, { passive: true })
})()
</script>`, head)
}

const REMOTE_CSS = `
body { background: radial-gradient(1200px 600px at 50% -10%, #1c2333 0%, #0d0d12 55%) fixed; }
#player-box { padding: 0 16px 12px; background: transparent; }
/* 当前播放卡片：玻璃拟态 */
#now-card { max-width: 460px; margin: 0 auto 14px; text-align: center; padding: 16px 20px 14px; border-radius: 16px; background: rgba(244,241,232,.05); border: 1px solid rgba(244,241,232,.09); backdrop-filter: blur(10px); }
#now-name { font-size: 16px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#now-ep { font-size: 12px; color: rgba(244,241,232,.55); margin-top: 5px; }
/* 进度行 */
#seek-row { display: flex; align-items: center; gap: 10px; max-width: 460px; margin: 0 auto 2px; }
#seek-row span { font-size: 11px; color: rgba(244,241,232,.55); min-width: 36px; font-variant-numeric: tabular-nums; }
#seek { flex: 1; appearance: none; height: 5px; border-radius: 3px; background: linear-gradient(to right, #5b8cff 0%, #5b8cff var(--played, 0%), rgba(244,241,232,.18) var(--played, 0%)); outline: none; cursor: pointer; }
#seek::-webkit-slider-thumb { appearance: none; width: 16px; height: 16px; border-radius: 50%; background: #fff; box-shadow: 0 2px 8px rgba(0,0,0,.5); }
#seek::-moz-range-thumb { width: 16px; height: 16px; border: none; border-radius: 50%; background: #fff; }
#seek::-moz-range-progress { height: 5px; border-radius: 3px; background: #5b8cff; }
/* 传输条：±10s 为细圆环字键，播放键为主题色大圆 + 辉光，整体上下呼吸留白 */
#transport { display: flex; align-items: center; justify-content: center; gap: 14px; margin: 16px 0 14px; }
.t-btn { appearance: none; border: none; background: transparent; color: #f4f1e8; display: flex; flex-direction: column; align-items: center; justify-content: center; cursor: pointer; padding: 8px 6px; border-radius: 12px; transition: background .15s, transform .1s; }
.t-btn:hover { background: rgba(244,241,232,.06); }
.t-btn:active { transform: scale(.94); }
.t-btn .btn-label { font-size: 10px; color: rgba(244,241,232,.5); margin-top: 2px; }
.t-btn.big { width: 72px; height: 72px; border-radius: 50%; background: linear-gradient(145deg, #6b9aff, #4a7df5); color: #fff; box-shadow: 0 8px 26px rgba(91,140,255,.45), inset 0 1px 0 rgba(255,255,255,.25); margin: 0 6px; }
.t-btn.big:hover { background: linear-gradient(145deg, #7ba6ff, #5b8cff); }
.t-btn.big:active { transform: scale(.94); box-shadow: 0 4px 14px rgba(91,140,255,.4); }
.t-btn:disabled { opacity: .3; cursor: default; }
.t-btn:disabled:hover { background: transparent; }
/* 音量行 */
#volume-row { display: flex; align-items: center; gap: 12px; max-width: 460px; margin: 0 auto 14px; padding: 10px 16px; border-radius: 14px; background: rgba(244,241,232,.05); border: 1px solid rgba(244,241,232,.09); }
#volume-row .t-btn { font-size: 17px; padding: 4px; }
#volume { flex: 1; appearance: none; height: 5px; border-radius: 3px; background: linear-gradient(to right, #f4f1e8 var(--vol, 100%), rgba(244,241,232,.18) var(--vol, 100%)); outline: none; cursor: pointer; }
#volume::-webkit-slider-thumb { appearance: none; width: 15px; height: 15px; border-radius: 50%; background: #f4f1e8; box-shadow: 0 2px 8px rgba(0,0,0,.5); }
#volume::-moz-range-thumb { width: 15px; height: 15px; border: none; border-radius: 50%; background: #f4f1e8; }
/* 投屏 */
#cast-row { max-width: 460px; margin: 0 auto 14px; text-align: center; }
#cast-btn { appearance: none; border: 1px solid rgba(244,241,232,.18); background: rgba(244,241,232,.05); color: rgba(244,241,232,.85); border-radius: 999px; padding: 8px 18px; font-size: 12px; cursor: pointer; transition: background .15s, border-color .15s; }
#cast-btn:hover { background: rgba(244,241,232,.1); border-color: rgba(244,241,232,.3); }
#cast-list { display: flex; flex-direction: column; gap: 8px; margin-top: 10px; }
.cast-dev { appearance: none; border: 1px solid rgba(244,241,232,.14); background: rgba(244,241,232,.05); color: inherit; border-radius: 12px; padding: 12px 14px; font-size: 13px; text-align: left; cursor: pointer; display: flex; align-items: center; gap: 10px; transition: background .15s, border-color .15s; }
.cast-dev::before { content: '📺'; font-size: 16px; }
.cast-dev:hover:not(:disabled) { background: rgba(91,140,255,.12); border-color: rgba(91,140,255,.4); }
.cast-dev:disabled { opacity: .4; }
/* 选集 */
#eps .ep.active { background: #5b8cff; border-color: #5b8cff; color: #fff; font-weight: 600; }
#net-status { position: fixed; bottom: calc(10px + env(safe-area-inset-bottom)); z-index: 6; }
#msg { position: fixed; z-index: 7; }`

/**
 * 遥控页（/remote/:id，仅视频分享）：手机当桌面播放器遥控器。
 * 状态轮询（2.5s cmd state + 每次操作后即时刷新）驱动 UI；命令经 /api/remote →
 * 渲染层桥执行（播放/暂停/seek/音量/换集/进度回写/投 DLNA）。
 */
export function buildRemoteHtml(cfg, head) {
  const json = pageCfgJson(cfg)
  return pageShell('zplayer · 遥控', REMOTE_CSS, `<header>
  <h1 id="film-title">zplayer 遥控</h1>
  <p class="meta">控制电脑上正在播放的内容；需电脑停留在播放页</p>
</header>
<div id="player-box">
  <div id="now-card">
    <div id="now-name">—</div>
    <div id="now-ep">获取状态中…</div>
  </div>
  <div id="seek-row">
    <span id="cur-time">0:00</span>
    <input id="seek" type="range" min="0" max="100" value="0" step="0.1">
    <span id="dur-time">0:00</span>
  </div>
  <div id="transport">
    <button id="prev-btn" class="t-btn" title="上一集">
      <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor"><path d="M6 6h2v12H6zM9.5 12l8.5 6V6z"/></svg>
    </button>
    <button id="back10-btn" class="t-btn" title="后退10秒">
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M12 5a7 7 0 1 1-6.4 4.2"/><path d="M5 4.5v4.3h4.3" /></svg>
      <span class="btn-label">10s</span>
    </button>
    <button id="play-btn" class="t-btn big" title="播放/暂停">
      <svg id="ic-play" viewBox="0 0 24 24" width="30" height="30" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
      <svg id="ic-pause" viewBox="0 0 24 24" width="30" height="30" fill="currentColor" style="display:none"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>
    </button>
    <button id="fwd10-btn" class="t-btn" title="前进10秒">
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M12 5a7 7 0 1 0 6.4 4.2"/><path d="M19 4.5v4.3h-4.3"/></svg>
      <span class="btn-label">10s</span>
    </button>
    <button id="next-btn" class="t-btn" title="下一集">
      <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor"><path d="M16 6h2v12h-2zM6 18l8.5-6L6 6z"/></svg>
    </button>
  </div>
  <div id="volume-row">
    <button id="mute-btn" class="t-btn" title="静音">
      <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M4 9v6h4l5 4V5L8 9H4z"/><path id="mute-wave" d="M16.5 8.5a5 5 0 0 1 0 7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
    </button>
    <input id="volume" type="range" min="0" max="100" value="100">
  </div>
  <div id="cast-row">
    <button id="cast-btn">投到电视（DLNA）</button>
    <div id="cast-list" hidden></div>
  </div>
  <div id="net-status"></div>
  <div id="msg"></div>
</div>
<div id="eps"></div>
<script>window.__SHARE__ = ${json};</script>
<script>
(function () {
  var cfg = window.__SHARE__ || {}
  var state = { list: [], current: -1, polling: null, seeking: false, lastVol: -1 }
  var msg = document.getElementById('msg')
  var statusEl = document.getElementById('net-status')
  var seek = document.getElementById('seek')
  var playBtn = document.getElementById('play-btn')
  var volume = document.getElementById('volume')

  function showMsg(text) { msg.textContent = text; msg.style.display = 'flex' }
  function hideMsg() { msg.style.display = 'none' }
  function note(text) { if (statusEl) statusEl.textContent = text || '' }

  function fmt(sec) {
    if (!Number.isFinite(sec) || sec < 0) sec = 0
    var m = Math.floor(sec / 60)
    var s = Math.floor(sec % 60)
    return m + ':' + (s < 10 ? '0' : '') + s
  }

  function sendCmd(cmd) {
    return fetch(cfg.cmdUrl + '&cmd=' + encodeURIComponent(JSON.stringify(cmd))).then(function (r) {
      return r.json().catch(function () { return {} }).then(function (j) {
        if (!r.ok) throw new Error((j && j.error) || ('HTTP ' + r.status))
        return j
      })
    })
  }

  function renderState(st) {
    if (!st) return
    state.current = st.episodeIndex
    state.lastDuration = st.duration
    // 播放键 SVG 双态切换（切勿 textContent = '' 清空按钮——会把两个 SVG 子节点从 DOM 里删掉）
    document.getElementById('ic-play').style.display = st.playing ? 'none' : 'block'
    document.getElementById('ic-pause').style.display = st.playing ? 'block' : 'none'
    // 剧名（初始为 cfg 标题兜底「—」，首轮状态到达即回填）
    var nameEl = document.getElementById('now-name')
    if (nameEl && !nameEl.dataset.filled) {
      nameEl.textContent = cfg.title || 'zplayer'
      nameEl.setAttribute('data-filled', '1')
    }
    document.getElementById('now-ep').textContent =
      '第 ' + (st.episodeIndex + 1) + ' / ' + st.episodeCount + ' 集' + (st.episodeName ? ' · ' + st.episodeName : '')
    if (!state.seeking) {
      document.getElementById('cur-time').textContent = fmt(st.currentTime)
      document.getElementById('dur-time').textContent = fmt(st.duration)
      if (st.duration > 0) {
        var pct = (st.currentTime / st.duration) * 100
        seek.value = String(pct)
        seek.style.setProperty('--played', pct.toFixed(2) + '%') // 填充渐变跟随
      }
    }
    if (state.lastVol !== st.volume && !volumeDrag) {
      state.lastVol = st.volume
      var vol = Math.round((st.volume || 0) * 100)
      volume.value = String(vol)
      volume.style.setProperty('--vol', vol + '%')
      var wave = document.getElementById('mute-wave')
      if (wave) wave.style.display = vol === 0 ? 'none' : 'block'
    }
    if (state.list.length) {
      var btns = document.querySelectorAll('.ep')
      for (var i = 0; i < btns.length; i++) {
        btns[i].classList.toggle('active', Number(btns[i].getAttribute('data-index')) === st.episodeIndex)
      }
    }
    // 投屏设备列表（dlna-search 的回执带 devices；点选投当前集）
    if (Array.isArray(st.devices)) {
      var list = document.getElementById('cast-list')
      list.textContent = ''
      if (!st.devices.length) {
        var none = document.createElement('p')
        none.className = 'lyric-empty'
        none.textContent = '未发现设备：确认电视与电脑同一网络且支持 DLNA'
        list.appendChild(none)
      }
      st.devices.forEach(function (d, i) {
        var b = document.createElement('button')
        b.className = 'cast-dev'
        b.textContent = d.name || ('设备' + (i + 1))
        b.addEventListener('click', function () {
          b.disabled = true
          act({ type: 'dlna-cast', value: i }).then(function () {
            list.hidden = true
          })
        })
        list.appendChild(b)
      })
      list.hidden = false
    }
  }

  function refresh() {
    return sendCmd({ type: 'state' }).then(function (j) { renderState(j.state) }).catch(function (e) {
      note(e.message)
    })
  }

  function act(cmd) {
    note('执行中…')
    return sendCmd(cmd).then(function (j) {
      note('')
      hideMsg()
      renderState(j.state)
    }).catch(function (e) {
      note('')
      showMsg('命令失败：' + e.message + '\\n请确认电脑端停留在播放页')
    })
  }

  var volumeDrag = false
  playBtn.addEventListener('click', function () { act({ type: 'toggle' }) })
  document.getElementById('back10-btn').addEventListener('click', function () { act({ type: 'seekBy', value: -10 }) })
  document.getElementById('fwd10-btn').addEventListener('click', function () { act({ type: 'seekBy', value: 10 }) })
  document.getElementById('prev-btn').addEventListener('click', function () { act({ type: 'episode', value: Math.max(0, state.current - 1) }) })
  document.getElementById('next-btn').addEventListener('click', function () { act({ type: 'episode', value: state.current + 1 }) })
  document.getElementById('mute-btn').addEventListener('click', function () { act({ type: 'volume', value: state.lastVol > 0 ? 0 : 1 }) })
  seek.addEventListener('input', function () {
    state.seeking = true
    seek.style.setProperty('--played', seek.value + '%') // 拖动实时填色
  })
  seek.addEventListener('change', function () {
    state.seeking = false
    act({ type: 'seek', value: (Number(seek.value) / 100) * (state.lastDuration || 0) })
  })
  volume.addEventListener('input', function () {
    volumeDrag = true
    volume.style.setProperty('--vol', volume.value + '%')
  })
  volume.addEventListener('change', function () {
    volumeDrag = false
    act({ type: 'volume', value: Number(volume.value) / 100 })
  })

  // 投屏：搜索 → 选设备投当前集（经桌面 DLNA）
  document.getElementById('cast-btn').addEventListener('click', function () {
    var list = document.getElementById('cast-list')
    if (!list.hidden) { list.hidden = true; return }
    note('搜索局域网投屏设备…')
    act({ type: 'dlna-search' }).then(function () { note('') }).catch(function () {})
  })

  fetch(cfg.episodesUrl).then(function (r) { return r.ok ? r.json() : Promise.reject(new Error(String(r.status))) }).then(function (data) {
    state.list = data.episodes || []
    var box = document.getElementById('eps')
    if (!state.list.length) return
    var label = document.createElement('p')
    label.className = 'ep-label'
    label.textContent = '选集：点集在电脑上切换播放'
    box.appendChild(label)
    var grid = document.createElement('div')
    grid.className = 'eps-grid'
    state.list.forEach(function (ep, i) {
      var b = document.createElement('button')
      b.className = 'ep'
      b.setAttribute('data-index', String(i))
      b.textContent = ep.name || ('第' + (i + 1) + '集')
      b.addEventListener('click', function () { act({ type: 'episode', value: i }) })
      grid.appendChild(b)
    })
    box.appendChild(grid)
  }).catch(function () {})

  // 状态轮询（页面隐藏时暂停轮询省电）
  function startPolling() {
    if (state.polling) return
    state.polling = setInterval(function () {
      if (!document.hidden) refresh()
    }, 2500)
    refresh()
  }
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) refresh()
  })
  startPolling()
})()
</script>`, head)
}
const EXPIRED_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>zplayer · 分享已过期</title>
<style>
body { background: #0d0d12; color: rgba(244,241,232,.7); font-family: -apple-system, "PingFang SC", sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; text-align: center; font-size: 14px; line-height: 1.9; }
</style>
</head>
<body><div>分享不存在、已过期，或电脑上的 zplayer 已关闭。<br>请在电脑上重新生成海报后扫码。</div></body>
</html>`

// ========== 服务本体（createShareServer 可注入依赖，vitest 直测） ==========

/** 按 share.kind 出对应自包含页（四页共用现有风格与状态行；cfg 只带路由与游标，不带地址）。
 *  headExtra：PWA-lite（manifest/图标/apple 元数据，添加到主屏后全屏打开；SW 需 https，局域网 http 不注册属已知边界） */
function buildPageHtml(share, id, token, isRemoteEntry) {
  const head = `<link rel="manifest" href="/manifest.webmanifest?token=${token}">
<link rel="icon" href="/icon.svg?token=${token}">
<meta name="theme-color" content="#0d0d12">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">`
  const health = { healthUrl: `/health?token=${token}` }
  // /remote 入口（路由层已保证仅视频分享会走到这里）
  if (isRemoteEntry) {
    return buildRemoteHtml({
      cmdUrl: `/api/remote?token=${token}&share=${id}`,
      title: share.title,
      episodesUrl: `/api/episodes/${id}?token=${token}`,
      current: share.currentIndex,
      coverUrl: share.coverUrl,
      ...health,
    }, head)
  }
  if (share.kind === 'music') {
    return buildMusicHtml({
      episodesUrl: `/api/episodes/${id}?token=${token}`,
      resolveUrl: `/api/resolve?token=${token}&share=${id}`,
      current: share.currentIndex,
      coverUrl: share.coverUrl,
      ...health,
    }, head)
  }
  if (share.kind === 'novel') {
    return buildNovelHtml({
      episodesUrl: `/api/episodes/${id}?token=${token}`,
      contentUrl: `/api/content?token=${token}&share=${id}`,
      current: share.currentIndex,
      ...health,
    }, head)
  }
  if (share.kind === 'comic') {
    return buildComicHtml({
      episodesUrl: `/api/episodes/${id}?token=${token}`,
      pagesUrl: `/api/pages?token=${token}&share=${id}`,
      current: share.currentIndex,
      coverUrl: share.coverUrl,
      ...health,
    }, head)
  }
  return buildWatchHtml({
    episodesUrl: `/api/episodes/${id}?token=${token}`,
    resolveUrl: `/api/resolve?token=${token}&share=${id}`,
    hlsSrc: `/hls.min.js?token=${token}`,
    current: share.currentIndex,
    shareId: id,
    coverUrl: share.coverUrl,
    remoteUrl: `/remote/${id}?token=${token}`,
    cmdUrl: `/api/remote?token=${token}&share=${id}`,
    ...health,
  }, head)
}

/**
 * 创建分享服务实例。
 * @param {object} [options]
 * @param {number} [options.port] 固定端口（0 = 临时端口，测试用）；缺省扫 29050-29069 窗口
 * @param {string} [options.host] 监听地址，默认 0.0.0.0（桌面端行为不变）；CLI 本机播放传 127.0.0.1
 * @param {(url: string, init?: object) => Promise<Response>} [options.fetchUpstream] 上游 fetch（测试注入）
 * @param {() => string[]} [options.resolveLanAddresses] 局域网地址解析（测试注入 127.0.0.1）
 * @param {(host: string) => Promise<Array<{address: string, family: number}>>} [options.resolveHostname] DNS 解析（测试注入假解析）
 * @param {({reqId: string, shareId: string, epIndex: number}) => void} [options.requestResolve] 渲染层解析请求出口
 * @param {({reqId: string, shareId: string, cmd: object}) => void} [options.requestCmd] 遥控/进度/投屏命令出口
 *   （命令与解析共用 zplayer:share:resolve-request 通道：cmd 分支按载荷含 cmd 字段区分）
 *   （非直链媒体地址 / 章节正文：转发渲染层解析，payload 即 zplayer:share:resolve-request
 *   通道消息本身——不带原始地址，渲染层按 shareId 查自己注册的 resolver；
 *   结果经实例 onResolveResult 回传 {url} 或 {content} 或 {error}）
 * @param {number} [options.resolveTimeoutMs] 解析超时（测试可调短）
 */
export function createShareServer(options = {}) {
  const fetchUpstream = options.fetchUpstream || ((url, init) => fetch(url, init))
  const host = options.host || '0.0.0.0'
  const resolveLan = options.resolveLanAddresses || lanAddresses
  // DNS 解析可注入（测试注入假解析；真实链路用 node dns，主机名解析到保留段同样拒绝——挡 DNS rebinding）
  const resolveHostname = options.resolveHostname || (host => dns.promises.lookup(host, { all: true }))
  const resolveTimeoutMs = options.resolveTimeoutMs || RESOLVE_TIMEOUT_MS
  const token = crypto.randomBytes(16).toString('hex')
  /** id → { kind, title, ..., contentKey, createdAt }（Map 保序 = LRU） */
  const shares = new Map()
  /** 内容指纹 → shareId（重复 prepare 复用同一分享，不搅动 LRU） */
  const contentKeys = new Map()
  /** reqId → { settle, timer }：等渲染层解析回传的挂起表（/api/resolve 与 /api/content 共用） */
  const pendingResolves = new Map()
  const state = { server: null, port: 0, hlsBuffer: undefined } // hlsBuffer: undefined=未读 null=缺失

  function checkToken(url) {
    const t = String(url.searchParams.get('token') || '')
    return TOKEN_RE.test(t) && safeTokenEqual(t, token)
  }

  function sendText(res, statusCode, text, contentType = 'text/plain; charset=utf-8') {
    res.writeHead(statusCode, { 'Content-Type': contentType, 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(text) })
    res.end(text)
  }

  function sendJson(res, statusCode, data) {
    sendText(res, statusCode, JSON.stringify(data), 'application/json; charset=utf-8')
  }

  /**
   * /stream 上游门禁（Mimosa 约束：发请求前校验 host，拒绝 localhost/环回/私有/保留地址）。
   * 返回 '' = 放行，否则为拒绝原因。字面量直接判；域名解析后逐地址复判。
   */
  async function upstreamGuardError(target) {
    let u
    try { u = new URL(target) }
    catch { return 'URL 无效' }
    const host = u.hostname
    if (isBlockedUpstreamHostname(host)) return '不允许访问本机或内网地址'
    // 域名：DNS 解析全部地址逐一复查（A/AAAA 都干净才放行）
    if (!host.includes(':') && !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
      let addrs
      try { addrs = await resolveHostname(host) }
      catch { return '域名解析失败' }
      const bad = (addrs || []).some(a => a.family === 6
        ? isReservedIpv6(a.address)
        : isReservedIpv4(a.address))
      if (bad) return '不允许访问本机或内网地址'
    }
    return ''
  }

  async function handleStream(req, res, target) {
    const startedAt = Date.now()
    const isPlaylistHint = looksLikeM3u8(target, '')
    const headers = buildResourceHeaders(target, {})
    if (req.headers.range) headers.Range = String(req.headers.range)
    const controller = new AbortController()
    res.on('close', () => controller.abort())
    const totalTimeout = isPlaylistHint ? PLAYLIST_TIMEOUT_MS : SEGMENT_TIMEOUT_MS
    let signal = controller.signal
    try {
      signal = AbortSignal.any([controller.signal, AbortSignal.timeout(totalTimeout)])
    }
    catch { /* 老内核无 AbortSignal.any：保留客户端断连 abort 即可 */ }

    let upstream
    try {
      upstream = await fetchUpstream(target, { headers, redirect: 'follow', signal })
    }
    catch (e) {
      if (!controller.signal.aborted) {
        console.warn(`[share-server] stream 上游失败 ${target.slice(0, 140)}: ${e?.message || e}`)
      }
      else {
        console.log(`[share-server] stream ${isPlaylistHint ? 'playlist' : 'segment'} 客户端提前断开 ${target.slice(0, 100)} (${Date.now() - startedAt}ms)`)
      }
      if (!res.headersSent) sendText(res, 502, '上游请求失败')
      return
    }

    const contentType = upstream.headers.get('content-type') || ''
    // 重定向落点复查：上游 302 跳内网地址同样拒绝（重定向后的真实目标才是实际被代理的）
    if (upstream.url && upstream.url !== target) {
      const redirectErr = await upstreamGuardError(upstream.url)
      if (redirectErr) {
        try { await upstream.body?.cancel() } catch { /* 已结束 */ }
        console.warn(`[share-server] 重定向落点被门禁拒绝 ${upstream.url.slice(0, 140)}: ${redirectErr}`)
        if (!res.headersSent) sendText(res, 400, redirectErr)
        return
      }
    }
    const kind = isPlaylistHint || looksLikeM3u8(target, contentType) ? 'playlist' : 'segment'
    const upstreamLabel = (() => {
      try {
        const u = new URL(upstream.url || target)
        return `${u.host}${u.pathname.slice(0, 60)}`
      }
      catch { return target.slice(0, 80) }
    })()
    if (kind === 'playlist') {
      // 播放列表：缓冲文本（≤2MB）→ #EXTM3U 嗅探 → URI 逐行改写回代理
      const buf = Buffer.from(await upstream.arrayBuffer())
      const text = buf.subarray(0, PLAYLIST_MAX_BYTES).toString('utf8')
      const isManifest = text.trimStart().startsWith('#EXTM3U')
      console.log(`[share-server] stream playlist ${upstream.status} ${upstreamLabel} ${buf.length}B manifest=${isManifest} (${Date.now() - startedAt}ms)`)
      const out = isManifest
        ? rewriteM3u8ToProxy(text, { playlistUrl: upstream.url || target, token })
        : text
      if (!res.writableEnded) {
        sendText(res, upstream.status, out, 'application/vnd.apple.mpegurl')
      }
      return
    }

    console.log(`[share-server] stream segment ${upstream.status} ${upstreamLabel} (${Date.now() - startedAt}ms)`)
    // 媒体段/直链：先嗅探首块——部分源（ffzy share/<hex> 形态）清单 URL 无 .m3u8 后缀且
    // Content-Type 不给 mpegurl，按 URL/头判定会当二进制直通，hls.js 拿到未改写的清单后
    // 分段根本打不到代理（AGENTS 2026-08-30 教训：改写判定必须内容嗅探，不能只信 URL/头）
    // 段/图片缓存语义：透传上游 cache-control（部分图片/段 CDN 带缓存头，手机重复阅读
    // 命中本地缓存省蜂窝流量）；上游没给才回退 no-store。播放列表仍固定 no-store（动态清单）
    const outHeaders = {}
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified', 'cache-control']) {
      const v = upstream.headers.get(h)
      if (v) outHeaders[h] = v
    }
    if (!outHeaders['cache-control']) outHeaders['cache-control'] = 'no-store'
    let reader = null
    try { reader = upstream.body?.getReader?.() || null }
    catch { reader = null }
    if (req.method === 'HEAD' || !reader) {
      if (!res.writableEnded) res.writeHead(upstream.status, outHeaders)
      res.end()
      return
    }
    let first = null
    try {
      const r = await reader.read()
      if (!r.done) first = Buffer.from(r.value)
    }
    catch { first = null }

    if (first && first.subarray(0, 32).toString('utf8').trimStart().startsWith('#EXTM')) {
      // 首块嗅探命中清单：整份缓冲（≤2MB）→ 逐行改写回代理 → 以 mpegurl 下发
      const chunks = [first]
      let total = first.length
      while (total < PLAYLIST_MAX_BYTES) {
        const r = await reader.read().catch(() => null)
        if (!r || r.done) break
        chunks.push(Buffer.from(r.value))
        total += r.value.byteLength
      }
      const text = Buffer.concat(chunks).subarray(0, PLAYLIST_MAX_BYTES).toString('utf8')
      const out = rewriteM3u8ToProxy(text, { playlistUrl: upstream.url || target, token })
      console.log(`[share-server] stream playlist(嗅探命中) ${upstream.status} ${upstreamLabel} ${total}B (${Date.now() - startedAt}ms)`)
      if (!res.writableEnded) sendText(res, 200, out, 'application/vnd.apple.mpegurl')
      return
    }

    // 真·二进制段：首块 + 剩余流顺序回写（客户端断连由 close→abort 收尾）
    if (!res.writableEnded) res.writeHead(upstream.status, outHeaders)
    if (first) res.write(first)
    const rest = new ReadableStream({
      async pull(controller) {
        try {
          const r = await reader.read()
          if (r.done) controller.close()
          else controller.enqueue(Buffer.from(r.value))
        }
        catch { controller.error(new Error('upstream read failed')) }
      },
    })
    try {
      await pipeline(Readable.fromWeb(rest), res)
    }
    catch { /* 客户端断连 / 上游中断：连接已关，无 cleanup 必要 */ }
  }

  /** 渲染层解析回传入口（zplayer:share:resolve-reply → main.js → 这里） */
  function onResolveResult(reqId, result) {
    const pending = pendingResolves.get(reqId)
    if (!pending) return // 超时后迟到的回传直接丢弃
    clearTimeout(pending.timer)
    pendingResolves.delete(reqId)
    pending.settle(result && typeof result === 'object' ? result : {})
  }

  /**
   * 转发渲染层解析并等回传（/api/resolve 取播放地址与 /api/content 取正文共用）。
   * payload 即通道消息 {reqId, shareId, epIndex}（不带原始地址——渲染层按 shareId
   * 查自己注册的 resolver）。超时/出口抛异常都以 {error} 终态落回，绝不挂死请求。
   */
  function waitRendererResolve(shareId, epIndex, timeoutHint) {
    // 并发上限：二维码是分享出去的，任何持 token 者都能打解析路由——挂起超上限直接 429，
    // 防止恶意并发把桌面渲染层的 CMS 解析链打爆（正常使用永远到不了 16 个同时挂起）
    if (pendingResolves.size >= MAX_PENDING_RESOLVES) {
      return Promise.resolve({ error: '解析请求过多，请稍后再试' })
    }
    const reqId = crypto.randomBytes(8).toString('hex')
    return new Promise((settle) => {
      const timer = setTimeout(() => {
        pendingResolves.delete(reqId)
        settle({ error: `解析超时：${timeoutHint}` })
      }, resolveTimeoutMs)
      pendingResolves.set(reqId, { settle, timer })
      try {
        options.requestResolve({ reqId, shareId, epIndex })
      }
      catch (e) {
        clearTimeout(timer)
        pendingResolves.delete(reqId)
        settle({ error: e?.message || '解析请求失败' })
      }
    })
  }

  /** 遥控/进度/投屏命令：同一挂起表与并发上限，渲染层回 {reqId, state}（progress 回空 state 也结算） */
  function waitRendererCmd(shareId, cmd) {
    if (pendingResolves.size >= MAX_PENDING_RESOLVES) {
      return Promise.resolve({ error: '命令过多，请稍后再试' })
    }
    const reqId = crypto.randomBytes(8).toString('hex')
    return new Promise((settle) => {
      const timer = setTimeout(() => {
        pendingResolves.delete(reqId)
        settle({ error: '遥控超时：请确认电脑端停留在播放页' })
      }, resolveTimeoutMs)
      pendingResolves.set(reqId, { settle, timer })
      try {
        options.requestCmd({ reqId, shareId, cmd })
      }
      catch (e) {
        clearTimeout(timer)
        pendingResolves.delete(reqId)
        settle({ error: e?.message || '命令发送失败' })
      }
    })
  }

  /** 活跃分享列表（实例方法与 /api/shares 路由共用；url 带当前局域网出口 + token） */
  function listLocalShares() {
    const lan = resolveLan()[0] || '127.0.0.1'
    return [...shares.entries()].map(([id, s]) => ({
      id,
      kind: s.kind,
      title: s.title,
      createdAt: s.createdAt,
      url: `http://${lan}:${state.port}/${KIND_PAGE_PATH[s.kind]}/${id}?token=${token}`,
    }))
  }

  async function handle(req, res) {
    const url = new URL(req.url || '/', 'http://localhost')
    if (!checkToken(url)) {
      sendText(res, 403, 'token 无效')
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { error: 'method not allowed' })
      return
    }

    if (url.pathname === '/health') {
      sendJson(res, 200, { ok: true, service: 'zplayer-share' })
      return
    }

    // 分享生命周期管理（设置页）：列表 + 单个失效（GET + token，与全服路由风格一致）。
    // 直接用闭包内 shares（不能引用模块级 instance——直持实例的测试环境它是 null）
    if (url.pathname === '/api/shares') {
      sendJson(res, 200, { shares: listLocalShares() })
      return
    }
    if (url.pathname === '/api/shares/revoke') {
      const id = String(url.searchParams.get('id') || '')
      sendJson(res, 200, { ok: shares.delete(id) })
      return
    }

    // 根路径（主屏图标/PWA start_url）：有活跃分享 302 到最新一条，否则落简版引导页
    if (url.pathname === '/') {
      const latest = listLocalShares()
      if (latest.length) {
        res.writeHead(302, { Location: latest[latest.length - 1].url })
        res.end()
        return
      }
      sendText(res, 200, '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>zplayer 分享</title></head><body style="background:#0d0d12;color:rgba(244,241,232,.7);font-family:-apple-system,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;text-align:center;font-size:14px;line-height:1.9"><div>还没有活跃的分享。<br>请在电脑上的 zplayer 生成分享海报后扫码。</div></body></html>', 'text/html; charset=utf-8')
      return
    }

    // PWA-lite：manifest + SVG 图标（添加到主屏后独立窗口打开；SW 需 https 属已知边界）
    if (url.pathname === '/manifest.webmanifest') {
      const manifest = {
        name: 'zplayer 分享',
        short_name: 'zplayer',
        start_url: `/?token=${token}`,
        scope: '/',
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#0d0d12',
        theme_color: '#0d0d12',
        icons: [{ src: `/icon.svg?token=${token}`, sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
      }
      sendText(res, 200, JSON.stringify(manifest), 'application/manifest+json; charset=utf-8')
      return
    }
    if (url.pathname === '/icon.svg') {
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="96" fill="#0d0d12"/><path d="M150 150h180a92 92 0 0 1 0 184h-52l86 62v46H150v-60h148l-92-66a92 92 0 0 1 34-166z" fill="#5b8cff"/><circle cx="170" cy="396" r="26" fill="#5b8cff"/></svg>'
      sendText(res, 200, svg, 'image/svg+xml')
      return
    }

    if (url.pathname === '/stream') {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendJson(res, 405, { error: 'method not allowed' })
        return
      }
      const target = String(url.searchParams.get('u') || '')
      // scheme 白名单（同 ipc-fetch-service 审计 3.10）：token 门控的代理也不能放任意协议
      if (!isHttpUrl(target)) {
        sendText(res, 400, '无效的媒体地址')
        return
      }
      const guardErr = await upstreamGuardError(target)
      if (guardErr) {
        console.warn(`[share-server] 上游被门禁拒绝 ${target.slice(0, 120)}: ${guardErr}`)
        sendText(res, 400, guardErr)
        return
      }
      await handleStream(req, res, target)
      return
    }

    // 遥控/进度/投屏统一命令路由（仅视频分享；同一 pendingResolves 表，渲染层回传 {reqId, state}）。
    // 仅 GET：HEAD 也不放行——stateChanging 命令不该被任何探测性请求触发
    if (url.pathname === '/api/remote') {
      if (req.method !== 'GET') {
        sendJson(res, 405, { error: 'method not allowed' })
        return
      }
      const shareId = String(url.searchParams.get('share') || '')
      const share = shares.get(shareId)
      if (!share) {
        sendJson(res, 404, { error: '分享不存在或已过期' })
        return
      }
      if (share.kind !== 'video') {
        sendJson(res, 400, { error: '仅视频分享支持遥控' })
        return
      }
      let cmd
      try { cmd = JSON.parse(url.searchParams.get('cmd') || '{}') } catch { cmd = null }
      // type 白名单（纵深防御：渲染层 handler 是 if/else 白名单式，这里双保险防将来改派发时未知 type 漏过）
      const CMD_TYPES = ['state', 'toggle', 'seek', 'seekBy', 'volume', 'episode', 'progress', 'dlna-search', 'dlna-cast']
      if (!cmd || typeof cmd !== 'object' || CMD_TYPES.indexOf(cmd.type) < 0) {
        sendJson(res, 400, { error: '命令无效' })
        return
      }
      // progress 载荷轻校验：ep/t/dur 必须是非负整数（写桌面播放历史的数据不能被污染成垃圾）
      if (cmd.type === 'progress') {
        const okNum = v => Number.isInteger(v) && v >= 0
        if (!okNum(cmd.ep) || !okNum(cmd.t) || (cmd.dur !== undefined && !okNum(cmd.dur)) || (cmd.dur && cmd.t > cmd.dur)) {
          sendJson(res, 400, { error: '进度数据无效' })
          return
        }
      }
      if (!options.requestCmd) {
        sendJson(res, 503, { error: '桌面端未接入遥控' })
        return
      }
      // progress 是 fire-and-forget（手机观看进度回写桌面历史）：转发即成功，不挂起等回执
      // ——渲染层每 30s/暂停/播完各发一次，等 300ms 超时是纯浪费还伴 502 日志噪音
      if (cmd.type === 'progress') {
        try { options.requestCmd({ reqId: crypto.randomBytes(8).toString('hex'), shareId, cmd }) }
        catch (e) {
          console.warn(`[share-server] progress 转发失败 share=${shareId}: ${e?.message || e}`)
        }
        sendJson(res, 200, { state: null })
        return
      }
      const result = await waitRendererCmd(shareId, cmd)
      if (result.error) {
        sendJson(res, 502, { error: result.error })
        return
      }
      sendJson(res, 200, { state: result.state || null })
      return
    }

    if (url.pathname === '/hls.min.js') {
      if (state.hlsBuffer === undefined) {
        state.hlsBuffer = readHlsAsset() // null = 本地没有（打包缺文件等）→ 页面走 CDN 兜底
      }
      if (!state.hlsBuffer) {
        sendText(res, 404, 'hls.js asset missing')
        return
      }
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Content-Length': state.hlsBuffer.length,
        'Cache-Control': 'no-store',
      })
      res.end(req.method === 'HEAD' ? undefined : state.hlsBuffer)
      return
    }

    // 点播解析路由（必须在页面 404 兜底之前）：
    // 直链快路径零解析直回；其余（播放页形态 / 缺地址的音乐条目）转发渲染层解析
    // （挂在 pendingResolves 等回传，payload 只带 {reqId, shareId, epIndex}）
    if (url.pathname === '/api/resolve') {
      const shareId = String(url.searchParams.get('share') || '')
      const epIndex = Math.min(Math.max(Number(url.searchParams.get('ep')) || 0, 0), MAX_EPISODES - 1)
      const share = shareId ? shares.get(shareId) : null
      if (!share || epIndex >= share.items.length) {
        sendJson(res, 404, { error: '分享不存在或已过期' })
        return
      }
      if (share.kind === 'novel') {
        sendJson(res, 400, { error: '小说分享请走 /api/content 获取正文' })
        return
      }
      if (share.kind === 'comic') {
        sendJson(res, 400, { error: '漫画分享请走 /api/pages 获取章节图片' })
        return
      }
      const rawUrl = share.items[epIndex]?.url
      // 直链：无需解析，type 按上游原始 url 判定（代理 url 尾字符不可靠——带 sign 的 m3u8 编码后不以 .m3u8 结尾）
      if (rawUrl && DIRECT_MEDIA_URL_RE.test(rawUrl)) {
        sendJson(res, 200, { url: toProxyUrl(rawUrl, token), type: looksLikeM3u8(rawUrl, '') ? 'hls' : 'direct' })
        return
      }
      if (!options.requestResolve) {
        sendJson(res, 503, { error: '桌面端未接入解析' })
        return
      }
      const result = await waitRendererResolve(shareId, epIndex, '请确认电脑端停留在播放页')
      if (!isHttpUrl(result.url || '')) {
        console.warn(`[share-server] 解析失败 share=${shareId} ep=${epIndex} raw=${(rawUrl || '(缺省)').slice(0, 100)}: ${result.error || '空地址'}`)
        sendJson(res, 502, { error: result.error || '播放地址解析失败' })
        return
      }
      console.log(`[share-server] 解析完成 share=${shareId} ep=${epIndex}: ${(rawUrl || '(缺省)').slice(0, 80)} -> ${result.url.slice(0, 90)}`)
      // lyric：music 分享渲染层顺带回传的 LRC 原文（歌词在 H5 页解析渲染）
      sendJson(res, 200, { url: toProxyUrl(result.url, token), type: looksLikeM3u8(result.url, '') ? 'hls' : 'direct', lyric: result.lyric })
      return
    }

    // 章节正文路由（novel 专用，同样走渲染层解析挂起；正文 ≤512KB 超限截断）
    if (url.pathname === '/api/content') {
      const shareId = String(url.searchParams.get('share') || '')
      const epIndex = Math.min(Math.max(Number(url.searchParams.get('ep')) || 0, 0), MAX_EPISODES - 1)
      const share = shareId ? shares.get(shareId) : null
      if (!share || epIndex >= share.items.length) {
        sendJson(res, 404, { error: '分享不存在或已过期' })
        return
      }
      if (share.kind !== 'novel') {
        sendJson(res, 400, { error: '该分享类型不提供正文' })
        return
      }
      if (!options.requestResolve) {
        sendJson(res, 503, { error: '桌面端未接入解析' })
        return
      }
      const result = await waitRendererResolve(shareId, epIndex, '请确认电脑端停留在小说阅读页')
      if (typeof result.content !== 'string') {
        console.warn(`[share-server] 正文解析失败 share=${shareId} ep=${epIndex}: ${result.error || (result.url ? '回传类型不符（url≠content）' : '空正文')}`)
        sendJson(res, 502, { error: result.error || '正文解析失败' })
        return
      }
      const capped = capNovelContent(result.content)
      if (capped.truncated) {
        console.log(`[share-server] 正文超 ${Math.round(MAX_CONTENT_BYTES / 1024)}KB 已截断 share=${shareId} ep=${epIndex}`)
      }
      sendJson(res, 200, { content: capped.content })
      return
    }

    // 章节图片路由（comic 专用）：渲染层回传 {pages:[上游图片地址]} → 逐条包成相对代理路径
    // （图片经 /stream 代理拉取，UA/Referer 注入与 host 门禁在 /stream 请求时生效）
    if (url.pathname === '/api/pages') {
      const shareId = String(url.searchParams.get('share') || '')
      const epIndex = Math.min(Math.max(Number(url.searchParams.get('ep')) || 0, 0), MAX_EPISODES - 1)
      const share = shareId ? shares.get(shareId) : null
      if (!share || epIndex >= share.items.length) {
        sendJson(res, 404, { error: '分享不存在或已过期' })
        return
      }
      if (share.kind !== 'comic') {
        sendJson(res, 400, { error: '该分享类型不提供章节图片' })
        return
      }
      if (!options.requestResolve) {
        sendJson(res, 503, { error: '桌面端未接入解析' })
        return
      }
      const result = await waitRendererResolve(shareId, epIndex, '请确认电脑端停留在漫画页')
      if (!Array.isArray(result.pages) || !result.pages.length) {
        console.warn(`[share-server] 章节图片解析失败 share=${shareId} ep=${epIndex}: ${result.error || (result.url || result.content ? '回传类型不符' : '空图片列表')}`)
        sendJson(res, 502, { error: result.error || '章节图片解析失败' })
        return
      }
      const pages = result.pages
        .filter(p => isHttpUrl(p))
        .filter(p => {
          try { return !isBlockedUpstreamHostname(new URL(p).hostname) }
          catch { return false }
        })
        .map(p => toProxyUrl(p, token))
      console.log(`[share-server] 章节图片解析完成 share=${shareId} ep=${epIndex}: ${pages.length} 页`)
      sendJson(res, 200, { pages })
      return
    }

    // 分享页与列表：/watch·/music·/read·/comic·/remote 五个路径都只是入口别名，出哪种页由
    // share.kind 决定（/remote 仅视频分享有内容，其余 kind 落过期页）；扫码老链接照常服务
    const pageMatch = url.pathname.match(/^\/(?:watch|music|read|comic|remote)\/([0-9a-f]{8})$/) || url.pathname.match(/^\/api\/episodes\/([0-9a-f]{8})$/)
    const isRemoteEntry = url.pathname.startsWith('/remote/')
    const wantJson = url.pathname.startsWith('/api/episodes/')
    if (!pageMatch) {
      if (wantJson) sendJson(res, 404, { error: 'share not found' })
      else sendText(res, 404, EXPIRED_HTML, 'text/html; charset=utf-8')
      return
    }
    const share = shares.get(pageMatch[1])
    if (!share) {
      if (wantJson) sendJson(res, 404, { error: 'share not found' })
      else sendText(res, 404, EXPIRED_HTML, 'text/html; charset=utf-8')
      return
    }

    if (wantJson) {
      sendJson(res, 200, {
        title: share.title,
        sourceName: share.sourceName,
        currentIndex: share.currentIndex,
        totalItems: share.totalItems ?? share.items.length,
        // 只发 index/name：播放地址/正文由点播时 /api/resolve、/api/content 按需解析——原始
        // 地址可能是播放页（ffzy share/<hex> HTML）或章节 id，真实内容桌面端每次点播现解析
        episodes: share.items.map((item, index) => ({ index, name: item.name })),
      })
      return
    }

    // /remote 入口：非视频分享没有遥控内容，直接落过期页
    if (isRemoteEntry && share.kind !== 'video') {
      sendText(res, 404, EXPIRED_HTML, 'text/html; charset=utf-8')
      return
    }
    sendText(res, 200, buildPageHtml(share, pageMatch[1], token, isRemoteEntry), 'text/html; charset=utf-8')
  }

  function createRequestListener() {
    return (req, res) => {
      handle(req, res).catch((e) => {
        // 顶层兜底：未预期异常（上游响应体中断、客户端中途断连触发 abort 让
        // arrayBuffer() reject 等）绝不能以 unhandledRejection 击穿主进程
        console.warn('[share-server] 请求处理异常:', e?.message || e)
        try {
          if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end()
        }
        catch { /* 连接已死，无从应答 */ }
      })
    }
  }

  function listenOn(port) {
    return new Promise((resolve, reject) => {
      const server = http.createServer(createRequestListener())
      server.once('error', reject)
      server.listen(port, host, () => resolve(server))
    })
  }

  return {
    token,
    get port() { return state.port },

    /** 启动监听（幂等：已启动直接返回） */
    async start() {
      if (state.server) return state.port
      if (options.port !== undefined) {
        state.server = await listenOn(options.port) // 0 = 临时端口（测试）
      }
      else {
        // 窗口扫描经 kit 的 bindFirstFree（默认 0.0.0.0：手机从任意网卡 IP 进得来；CLI 本机播放传 127.0.0.1）
        const bound = await bindFirstFree({
          createServer: () => http.createServer(createRequestListener()),
          window: PORT_WINDOW,
          host,
        })
        if (!bound) throw new Error(`端口窗口 ${PORT_WINDOW.start}-${PORT_WINDOW.end} 均被占用，无法启动局域网分享服务`)
        state.server = bound.server
      }
      state.port = state.server.address().port
      return state.port
    },

    /**
     * 登记一部待分享的剧，返回选集页链接（二维码 payload）。
     * 服务未启动时拒绝（正常入口 prepareShare 先 ensure；防御直接持有实例的调用方）。
     * 内容去重：同一内容重复生成（刷新二维码/反复点分享）复用现有 shareId——不搅动 LRU
     * 淘汰别的还在用的分享，且老二维码保持有效（语义上「刷新」不该换锁）。
     */
    prepare(payload) {
      if (!state.server) return { ok: false, error: '局域网分享服务未启动' }
      const normalized = normalizeSharePayload(payload)
      if (!normalized.ok) return normalized
      const lan = resolveLan()
      if (!lan.length) return { ok: false, error: '未检测到局域网 IPv4 地址，设备可能未联网' }
      const contentKey = normalized.value.kind + '|' + normalized.value.title
        + '|' + normalized.value.items.map(it => it.url || it.name).join('|')
      const existingId = contentKeys.get(contentKey)
      if (existingId && shares.has(existingId)) {
        const existing = shares.get(existingId)
        existing.currentIndex = normalized.value.currentIndex // 校准初始集（同一内容换了集再生成）
        shares.delete(existingId)
        shares.set(existingId, existing) // LRU 顺位刷新
        return {
          ok: true,
          id: existingId,
          url: `http://${lan[0]}:${state.port}/${KIND_PAGE_PATH[existing.kind]}/${existingId}?token=${token}`,
          lanHost: lan[0],
        }
      }
      let id = ''
      do { id = crypto.randomBytes(4).toString('hex') } while (shares.has(id))
      shares.set(id, { ...normalized.value, contentKey, createdAt: Date.now() })
      contentKeys.set(contentKey, id)
      while (shares.size > MAX_SHARES) {
        const oldest = shares.keys().next().value
        const evicted = shares.get(oldest)
        if (evicted) contentKeys.delete(evicted.contentKey)
        shares.delete(oldest)
      }
      return {
        ok: true,
        id,
        // 二维码路径按 kind 分页（watch/music/read）；API 全部同源相对解析，与路径无关
        url: `http://${lan[0]}:${state.port}/${KIND_PAGE_PATH[normalized.value.kind]}/${id}?token=${token}`,
        lanHost: lan[0],
      }
    },

    /** 活跃分享列表（设置页管理界面用；url 供一键复制） */
    listShares() {
      return listLocalShares()
    },

    /** 失效一个分享（QR 泄露/用完即弃）；renderer 侧 resolver 留待 LRU 自然淘汰，无泄漏面 */
    revokeShare(id) {
      const key = String(id || '')
      const evicted = shares.get(key)
      if (evicted) contentKeys.delete(evicted.contentKey)
      return shares.delete(key)
    },

    stop() {
      if (state.server) {
        const server = state.server
        state.server = null
        server.close(() => {})
        server.closeAllConnections?.()
      }
      state.port = 0
      shares.clear()
      contentKeys.clear()
      // 在途挂起全部结算（服务停了还悬着的 Promise 永远不落——响应随连接销毁，但别漏 settle）
      for (const [, pending] of pendingResolves) {
        clearTimeout(pending.timer)
        pending.settle({ error: '分享服务已停止' })
      }
      pendingResolves.clear()
    },

    /** 渲染层解析回传（zplayer:share:resolve-reply 的服务内落点） */
    onResolveResult,
  }
}

/**
 * 正文上限（纯函数）：≤512KB（UTF-8 字节口径）。超限按字节截断，并回退被切断的
 * UTF-8 多字节尾序列，保证回传内容始终是合法 UTF-8 文本（vitest 锁定）。
 */
export function capNovelContent(text) {
  const source = typeof text === 'string' ? text : ''
  const buf = Buffer.from(source, 'utf8')
  if (buf.length <= MAX_CONTENT_BYTES) return { content: source, truncated: false }
  let cut = buf.subarray(0, MAX_CONTENT_BYTES)
  // 丢掉被切断的多字节尾序列：先剥续字节（10xxxxxx），末尾若是裸 lead 字节再剥一层
  while (cut.length && (cut[cut.length - 1] & 0xc0) === 0x80) cut = cut.subarray(0, -1)
  if (cut.length && cut[cut.length - 1] >= 0xc0) cut = cut.subarray(0, -1)
  return { content: cut.toString('utf8'), truncated: true }
}

/**
 * hls.min.js 定位：dev 态 dist-electron/../node_modules；打包态同相对路径落在
 * app.asar 内（fs 可直读 asar）。找不到返回 null（页面走 CDN 兜底）。
 */
function readHlsAsset() {
  const candidates = [
    path.join(__dirname, '..', 'node_modules', 'hls.js', 'dist', 'hls.min.js'),
    process.resourcesPath ? path.join(process.resourcesPath, 'hls', 'hls.min.js') : '',
  ]
  for (const candidate of candidates) {
    try {
      if (candidate && fs.existsSync(candidate)) return fs.readFileSync(candidate)
    }
    catch { /* asar 读取失败等场景，试下一个 */ }
  }
  return null
}

// ========== 模块级单例（main.js 消费面） ==========

let instance = null
const ensureGuard = createPendingEnsure()
/** 最近一次 prepare 的调用方 webContents（播放页/阅读页）——手机点播解析请求经它转发渲染层 */
let resolveBridgeSender = null

/**
 * 默认解析出口：转发最近一次 prepare 的渲染层；页面已关闭立即给终态（手机端不等满超时）。
 * 通道消息只带 {reqId, shareId, epIndex}——渲染层按 shareId 查自己注册的 resolver 分派
 * （video/music 回 url，novel 回 content），原始地址不再跨进程传递。
 */
function defaultRequestResolve(request) {
  const sender = resolveBridgeSender
  if (!sender || sender.isDestroyed()) {
    // 播放页已关闭：解析与遥控命令必须立即回终态（手机秒得「未就绪」而不是等满超时）；
    // 唯一例外是 progress——fire-and-forget 无挂起可结算，静默丢弃即可
    const fireAndForget = request.cmd && request.cmd.type === 'progress'
    if (!fireAndForget) instance?.onResolveResult(request.reqId, { error: '桌面端未就绪，请在电脑上重新生成海报' })
    return
  }
  sender.send('zplayer:share:resolve-request', request)
}

/** 确保服务运行（并发调用共用同一个 pending Promise，不重复监听，经 local-service-kit） */
export async function ensureShareServer() {
  if (instance) return instance
  return ensureGuard.guardedRun(async () => {
    const created = createShareServer({ requestResolve: defaultRequestResolve, requestCmd: defaultRequestResolve })
    await created.start()
    instance = created
    console.log(`[share-server] 局域网分享服务已启动 :${created.port}`)
    return created
  })
}

/**
 * 渲染层 zplayer:share:prepare 入口：确保服务 + 登记 payload + 返回二维码链接。
 * sender（播放页 webContents）留作解析桥——手机点播的解析请求转发给它。
 */
export async function prepareShare(payload, sender) {
  const inst = await ensureShareServer()
  if (sender && !sender.isDestroyed()) resolveBridgeSender = sender
  return inst.prepare(payload)
}

/**
 * 渲染层解析回传（zplayer:share:resolve-reply → main.js → 这里 → 挂起的 /api/resolve
 * 或 /api/content）。三种回传：{reqId, url}（video/music 流地址）、{reqId, content}
 * （novel 正文）、{reqId, error}；无关字段丢弃，由等待方按路由判收。
 */
export function handleShareResolveReply(payload) {
  if (!payload || typeof payload.reqId !== 'string') return
  instance?.onResolveResult(payload.reqId, {
    url: typeof payload.url === 'string' && payload.url ? payload.url : undefined,
    lyric: typeof payload.lyric === 'string' ? payload.lyric : undefined,
    content: typeof payload.content === 'string' ? payload.content : undefined,
    pages: Array.isArray(payload.pages) ? payload.pages.filter(p => typeof p === 'string' && !!p) : undefined,
    // 遥控命令回执：渲染层执行后的桌面播放状态快照（命令路由消费）
    state: payload.state && typeof payload.state === 'object' ? payload.state : undefined,
    error: typeof payload.error === 'string' ? payload.error : undefined,
  })
}

/** 设置页管理面：活跃分享列表（服务未运行返回空列表） */
export function listActiveShares() {
  return instance ? instance.listShares() : []
}

/** 设置页管理面：失效单个分享 */
export function revokeShareById(id) {
  return instance ? instance.revokeShare(id) : false
}

export function stopShareServer() {
  if (instance) {
    instance.stop()
    instance = null
    console.log('[share-server] 局域网分享服务已停止')
  }
  resolveBridgeSender = null
}
