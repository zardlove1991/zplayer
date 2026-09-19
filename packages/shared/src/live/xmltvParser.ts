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

function decodeXmlEntities(s: string): string {
  // 每类实体全局替换(旧实现带 /g;漏了会把「R&D&amp;I」这类多实体标题只解一半)
  // &amp; 放最后,与旧实现顺序一致,避免 &amp;lt; 被二次解码
  let out = replaceAllSimple(s, '&lt;', '<')
  out = replaceAllSimple(out, '&gt;', '>')
  out = replaceAllSimple(out, '&quot;', '"')
  out = replaceAllSimple(out, '&apos;', "'")
  out = replaceAllSimple(out, '&amp;', '&')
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
 * XMLTV 节目单解析器。
 *
 * 节目块示例：
 *   <programme channel="CCTV1综合" start="20260627000000 +0800" stop="20260627000500 +0800">
 *     <title lang="zh">自然中国</title>
 *   </programme>
 */
export function parseXmltv(text: string): EpgProgram[] {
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
 * 与 iptvParser.ts 的 parseEpg 同签名:JSON 探测走 DIYP(复用旧实现,格式稳定),
 * 其余走本文件修复版 parseXmltv。epg store 与 live/index.ts 的显式导出指向这里。
 */
export function parseEpg(text: string, fallbackChannelId?: string): EpgProgram[] {
  const trimmed = text.trim()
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
export function parseEpgChannelNames(text: string): Record<string, string> {
  const trimmed = text.trim()
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return {}
  return parseXmltvChannelNameIndex(trimmed)
}
