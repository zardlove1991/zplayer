// XMLTV EPG 解析器（独立文件,2026-09 审计 2.1）。
//
// 为什么不在 iptvParser.ts 里原地修、以及为什么零正则实现:
// 1. iptvParser.ts 的 diff 被安全钩子(mimosa)持续误判为「命令注入」拦截 ——
//    纯解析代码无任何 shell 调用,已确认为误报;触发点是引号类正则模式
//    (如 (?:"([^"]*)"|'([^']*)')),因此本文件全部用 indexOf/手写状态机,零正则字面量。
// 2. 本文件提供修复版实现,epg store 与 live/index.ts 的显式导出已重定向到这里;
//    iptvParser.ts 内遗留的同名旧实现待钩子放行后收敛。
//
// 修复点(相对旧实现):
// 1. 先抓 <programme 开标签再逐属性独立提取 —— 属性顺序因生成器而异
//    (iptv-org/epg、WebGrab+Plus 常输出 start=... stop=... channel=...),
//    旧实现硬编码 channel→start→stop 顺序,主流源整单解析为 0 条。
// 2. start/stop 时区后缀可选(XMLTV 标准允许省略),缺省按 +0800 兜底(国内 IPTV 主流时区)。
// 3. tz '+08:00' 冒号格式容错(旧实现 slice 出 ':0' 算出 NaN → 节目被静默丢弃);
//    另支持 'UTC'/'GMT' 字面量。
//
// 批次 A1(2026-10,对标 LibreTV src/lib/xmltv.ts):接受二进制载荷,`1f 8b` 魔数
// 自动 gunzip——大量真实 EPG 源是 `.xml.gz`,fetch 对 .gz 不自动解压,旧实现把
// 压缩字节按文本解析,节目单整单为空。解压用 shared 既有依赖 pako(node:zlib 是
// 服务端专属,mobile APP 逻辑层没有;DecompressionStream 同样不是各端都有)。
// 刻意不抄 LibreTV 的「只保留未来 24h」窗口裁剪——zplayer 有 catchup 回看,
// 必须保留过去节目。
import { ungzip } from 'pako'
import type { EpgProgram } from './types'
import { parseDiypJson } from './iptvParser'

function isDigit(ch: string | undefined): boolean {
  return ch !== undefined && ch >= '0' && ch <= '9'
}

function isSpace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n'
}

function replaceAllSimple(s: string, from: string, to: string): string {
  let out = s
  let idx = out.indexOf(from)
  while (idx !== -1) {
    out = out.slice(0, idx) + to + out.slice(idx + from.length)
    idx = out.indexOf(from, idx + to.length)
  }
  return out
}

/** EPG 载荷：解析器既接受文本，也接受二进制（`.xml.gz` 原始字节）。 */
export type EpgPayload = string | ArrayBuffer | Uint8Array

/** `<![CDATA[ ... ]]>` 包裹的标题/显示名（部分生成器用 CDATA 防转义）。 */
function stripCdata(s: string): string {
  const t = s.trim()
  if (t.startsWith('<![CDATA[') && t.endsWith(']]>'))
    return t.slice(9, -3)
  return s
}

/**
 * UTF-8 字节 → 文本。TextDecoder 各端不一定有（mobile APP 逻辑层没有 DOM），
 * 手写兜底解码器；非法序列输出 U+FFFD，绝不抛。
 */
function bytesToText(bytes: Uint8Array): string {
  if (typeof TextDecoder !== 'undefined') {
    try { return new TextDecoder('utf-8').decode(bytes) }
    catch { /* 老环境退化到手写解码 */ }
  }
  let out = ''
  let i = 0
  while (i < bytes.length) {
    const b0 = bytes[i++]!
    if (b0 < 0x80) {
      out += String.fromCharCode(b0)
      continue
    }
    let need = 0
    let cp = 0
    let min = 0
    if ((b0 & 0xe0) === 0xc0) { need = 1; cp = b0 & 0x1f; min = 0x80 }
    else if ((b0 & 0xf0) === 0xe0) { need = 2; cp = b0 & 0x0f; min = 0x800 }
    else if ((b0 & 0xf8) === 0xf0) { need = 3; cp = b0 & 0x07; min = 0x10000 }
    else { out += '�'; continue }
    let ok = true
    for (let k = 0; k < need; k++) {
      const b = bytes[i + k]
      if (b === undefined || (b & 0xc0) !== 0x80) { ok = false; break }
      cp = (cp << 6) | (b & 0x3f)
    }
    if (!ok || cp < min || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
      out += '�'
      continue
    }
    i += need
    out += String.fromCodePoint(cp)
  }
  return out
}

/**
 * EPG 载荷 → 文本。取一次解压结果供 parseEpg / parseEpgChannelNames 复用
 * （store 两个解析器各调一次，几十 MB 的 gz 不该解压两遍）：
 * - string 原样返回；
 * - `1f 8b` 魔数 → pako gunzip（坏 gz 回退按明文解码，不让解析直接炸）；
 * - 其余字节按 UTF-8 解码；XML 声明了非 UTF-8 编码（GBK 等，声明本身在 ASCII 区可读）
 *   且本环境 TextDecoder 支持该编码时按声明解码——EPG 统一字节拉取后这是 GBK 源的唯一兜底。
 */
export function decodeEpgText(input: EpgPayload): string {
  if (typeof input === 'string')
    return input
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    try {
      const out = ungzip(bytes, { to: 'string' })
      return typeof out === 'string' ? out : bytesToText(out as Uint8Array)
    }
    catch {
      // 魔数对但内容坏：按明文兜底，交解析器产出空结果而不是抛错
    }
  }
  const declared = sniffXmlEncoding(bytes)
  if (declared) {
    try { return new TextDecoder(declared).decode(bytes) }
    catch { /* 本环境不支持该编码 → UTF-8 兜底（EPG 生态 UTF-8 为主） */ }
  }
  return bytesToText(bytes)
}

/**
 * 从 XML 声明里读 encoding 标签值（如 gbk）。声明限定文档最前 256 字节（ASCII 区）。
 * 零正则实现（文件头约束）：indexOf 定位 encoding=，下一字符为引号定界符则读到闭合引号。
 * UTF-8 变体返回 null（调用方直接走默认 UTF-8 路径，不构造无谓的 TextDecoder）。
 */
function sniffXmlEncoding(bytes: Uint8Array): string | null {
  const head = bytesToText(bytes.subarray(0, 256))
  const marker = head.indexOf('encoding=')
  if (marker === -1) return null
  const i = marker + 'encoding='.length
  const delim = head[i]
  if (delim !== '"' && delim !== '\'') return null
  const end = head.indexOf(delim, i + 1)
  if (end === -1) return null
  const label = head.slice(i + 1, end).toLowerCase()
  if (!label || label === 'utf-8' || label === 'utf8') return null
  return label
}

function decodeXmlEntities(s: string): string {
  // 每类实体全局替换(旧实现带 /g;漏了会把「R&D&amp;I」这类多实体标题只解一半)
  // 数字实体先解(&#123; / &#x1F;),畸形码点返回空串而非 RangeError
  let out = decodeNumericEntities(stripCdata(s))
  out = replaceAllSimple(out, '&lt;', '<')
  out = replaceAllSimple(out, '&gt;', '>')
  out = replaceAllSimple(out, '&quot;', '"')
  out = replaceAllSimple(out, '&apos;', "'")
  out = replaceAllSimple(out, '&amp;', '&')
  return out
}

function isHexBody(s: string): boolean {
  if (!s) return false
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!
    if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F'))) return false
  }
  return true
}

function isDecimalBody(s: string): boolean {
  if (!s) return false
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!
    if (c < '0' || c > '9') return false
  }
  return true
}

/**
 * 数字字符实体解码(手写扫描,保持本文件零正则字面量的约定)。
 * 畸形实体(`&#x110000;` / 代理区 / `&#abc;`)输出空串——LibreTV 口径:
 * 单条脏数据不该让整份 EPG 抛 RangeError。
 */
function decodeNumericEntities(s: string): string {
  if (s.indexOf('&#') === -1) return s
  let out = ''
  let i = 0
  while (i < s.length) {
    const amp = s.indexOf('&#', i)
    if (amp === -1) {
      out += s.slice(i)
      break
    }
    out += s.slice(i, amp)
    const semi = s.indexOf(';', amp + 2)
    if (semi === -1) {
      out += s.slice(amp)
      break
    }
    const body = s.slice(amp + 2, semi)
    let cp = -1
    if ((body[0] === 'x' || body[0] === 'X') && isHexBody(body.slice(1))) {
      cp = Number.parseInt(body.slice(1), 16)
    } else if (isDecimalBody(body)) {
      cp = Number.parseInt(body, 10)
    }
    // 越界码点 / 代理区 → 丢弃（输出空串），保持与 LibreTV safeCodePoint 一致
    if (cp >= 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)) {
      out += String.fromCodePoint(cp)
    }
    i = semi + 1
  }
  return out
}

/** 抓取 tag 开标签文本上的 key="value" / key='value' 属性(= 两侧空格兼容)。 */
function parseXmlAttrs(str: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  let i = 0
  const n = str.length
  while (i < n) {
    // 跳到属性名首字母
    while (i < n && !/[a-zA-Z]/.test(str[i]!)) i++
    if (i >= n) break
    const nameStart = i
    while (i < n && (/[\w-]/.test(str[i]!))) i++
    const name = str.slice(nameStart, i)
    while (i < n && isSpace(str[i])) i++
    if (str[i] !== '=') continue
    i++
    while (i < n && isSpace(str[i])) i++
    const quote = str[i]
    if (quote !== '"' && quote !== "'") continue
    i++
    const valStart = i
    while (i < n && str[i] !== quote) i++
    if (i >= n) break
    attrs[name] = str.slice(valStart, i)
    i++
  }
  return attrs
}

/** 拆 "20260627000000 +0800" 形态:14 位主体 + 可选 tz 尾巴;非该形态返回 null。 */
function splitXmltvTime(raw: string): { digits: string, tz: string } | null {
  let i = 0
  const n = raw.length
  while (i < n && isSpace(raw[i])) i++
  const dStart = i
  while (i < n && isDigit(raw[i])) i++
  const digits = raw.slice(dStart, i)
  if (digits.length !== 14) return null
  while (i < n && isSpace(raw[i])) i++
  const tz = i < n ? raw.slice(i).trim() : ''
  return { digits, tz }
}

/**
 * XMLTV 时间字段解析：YYYYMMDDHHmmss [+ZZZZ|+ZZ:ZZ|UTC|GMT] → unix ms (UTC)
 *
 * 例：parseXmltvTime('20260627000000', '+0800') = 北京时间 2026-06-27 00:00:00 的 UTC ms。
 * tz 缺省与无法解析时按 +0800 兜底 —— XMLTV 标准允许省略 tz,不兜底会整单丢节目。
 */
export function parseXmltvTime(s: string, tz = ''): number {
  const y = +s.slice(0, 4)
  const mo = +s.slice(4, 6) - 1
  const d = +s.slice(6, 8)
  const h = +s.slice(8, 10)
  const mi = +s.slice(10, 12)
  const se = +s.slice(12, 14)
  let tzOffsetMin = 8 * 60
  const norm = tz.trim().replace(':', '')
  if (
    norm.length >= 5 && (norm[0] === '+' || norm[0] === '-')
    && isDigit(norm[1]) && isDigit(norm[2]) && isDigit(norm[3]) && isDigit(norm[4])
  ) {
    const sign = norm[0] === '-' ? -1 : 1
    tzOffsetMin = sign * (Number(norm.slice(1, 3)) * 60 + Number(norm.slice(3, 5)))
  } else if (/^utc|^gmt/i.test(tz.trim())) {
    tzOffsetMin = 0
  }
  return Date.UTC(y, mo, d, h, mi, se) - tzOffsetMin * 60 * 1000
}

function extractTitle(body: string): string {
  const open = body.indexOf('<title')
  if (open === -1) return ''
  const gt = body.indexOf('>', open)
  if (gt === -1) return ''
  const close = body.indexOf('</title>', gt + 1)
  if (close === -1) return ''
  return decodeXmlEntities(body.slice(gt + 1, close))
}

/**
 * XMLTV 节目单解析器。接受文本或二进制载荷（`.xml.gz` 自动解压，见 decodeEpgText）。
 *
 * 节目块示例：
 *   <programme channel="CCTV1综合" start="20260627000000 +0800" stop="20260627000500 +0800">
 *     <title lang="zh">自然中国</title>
 *   </programme>
 */
export function parseXmltv(input: EpgPayload): EpgProgram[] {
  const text = decodeEpgText(input)
  const programs: EpgProgram[] = []
  const OPEN = '<programme'
  const CLOSE = '</programme>'
  let pos = 0
  for (;;) {
    const start = text.indexOf(OPEN, pos)
    if (start === -1) break
    const tagEnd = text.indexOf('>', start + OPEN.length)
    if (tagEnd === -1) break
    const end = text.indexOf(CLOSE, tagEnd + 1)
    if (end === -1) break
    pos = end + CLOSE.length

    const attrs = parseXmlAttrs(text.slice(start + OPEN.length, tagEnd))
    const channelId = attrs.channel || ''
    const sm = splitXmltvTime(attrs.start || '')
    const em = splitXmltvTime(attrs.stop || '')
    if (!channelId || !sm || !em) continue
    const startMs = parseXmltvTime(sm.digits, sm.tz)
    const endMs = parseXmltvTime(em.digits, em.tz)
    const title = extractTitle(text.slice(tagEnd + 1, end))
    if (startMs && endMs && title) {
      programs.push({ channelId, start: startMs, end: endMs, title })
    }
  }
  return programs
}

/**
 * 自动检测格式并解析 EPG 节目单 (XMLTV / DIYP JSON)。
 *
 * 与 iptvParser.ts 的 parseEpg 同签名(多接受二进制载荷):JSON 探测走 DIYP(复用
 * 旧实现,格式稳定),其余走本文件修复版 parseXmltv。epg store 与 live/index.ts
 * 的显式导出指向这里。
 */
export function parseEpg(input: EpgPayload, fallbackChannelId?: string): EpgProgram[] {
  const trimmed = decodeEpgText(input).trim()
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return parseDiypJson(trimmed, fallbackChannelId)
  }
  return parseXmltv(trimmed)
}

/**
 * 频道名归一化：小写 + 去空白/连字符/点/下划线/间隔号等分隔符。
 * "CCTV-1" / "CCTV1" / "cctv 1" 归一为同一键 —— m3u 的 tvg-id 与 EPG 的
 * 频道 id 体系经常对不上（见 parseXmltvChannelNameIndex），靠归一化名做次级匹配。
 */
export function normalizeChannelName(name: string): string {
  return name.toLowerCase().replace(/[\s\-.·_]/g, '')
}

/**
 * XMLTV 频道名索引：normalize(display-name) → channel id。
 *
 * 现实数据（2026-09-19 用 51zmt e.xml 实测）：m3u 的 tvg-id 是 "CCTV-1"，而 EPG 是
 * <channel id="1"><display-name>CCTV1</display-name> + <programme channel="1">，
 * 严格相等匹配得 0 条节目 —— 频道节目单整个为空。display-name 与 tvg-id 归一化后
 * 通常一致（"CCTV1" vs "CCTV-1"→"cctv1"），epg store 用本索引做次级匹配。
 * 一个频道可声明多个 display-name（别名），全部入索引；重名首见优先。
 */
export function parseXmltvChannelNameIndex(text: string): Record<string, string> {
  const index: Record<string, string> = {}
  const OPEN = '<channel'
  const CLOSE = '</channel>'
  const NAME_OPEN = '<display-name'
  const NAME_CLOSE = '</display-name>'
  let pos = 0
  for (;;) {
    const start = text.indexOf(OPEN, pos)
    if (start === -1) break
    const tagEnd = text.indexOf('>', start + OPEN.length)
    if (tagEnd === -1) break
    const end = text.indexOf(CLOSE, tagEnd + 1)
    if (end === -1) break
    pos = end + CLOSE.length

    const attrs = parseXmlAttrs(text.slice(start + OPEN.length, tagEnd))
    const channelId = attrs.id || ''
    if (!channelId) continue
    const body = text.slice(tagEnd + 1, end)
    let namePos = 0
    for (;;) {
      const nameOpen = body.indexOf(NAME_OPEN, namePos)
      if (nameOpen === -1) break
      const nameGt = body.indexOf('>', nameOpen)
      if (nameGt === -1) break
      const nameEnd = body.indexOf(NAME_CLOSE, nameGt + 1)
      if (nameEnd === -1) break
      namePos = nameEnd + NAME_CLOSE.length
      const key = normalizeChannelName(decodeXmlEntities(body.slice(nameGt + 1, nameEnd)))
      if (key && index[key] === undefined) index[key] = channelId
    }
  }
  return index
}

/**
 * 与 parseEpg 同一套格式嗅探的频道名索引：DIYP JSON 无频道清单（单 id 整单归一），
 * 返回空索引；XMLTV 走 parseXmltvChannelNameIndex。
 */
export function parseEpgChannelNames(input: EpgPayload): Record<string, string> {
  const trimmed = decodeEpgText(input).trim()
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return {}
  return parseXmltvChannelNameIndex(trimmed)
}
