import type { Channel, ChannelRoute, EpgProgram } from './types'

/**
 * 解析国内常见 TXT 直播源格式：
 *
 * 分组行：分组名,#genre#
 * 频道行：频道名,直播地址
 * 频道行带 logo：频道名,直播地址$logo-url
 * 多线路：同名频道出现多次，合并为 routes 数组
 */
export function parseTxtSource(text: string, sourceId: string): Channel[] {
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
  const channelMap = new Map<string, Channel>()
  let currentGroup = '未分组'

  for (const line of lines) {
    // 分组行
    if (line.endsWith(',#genre#')) {
      currentGroup = line.slice(0, -',#genre#'.length).trim()
      continue
    }

    const commaIdx = line.indexOf(',')
    if (commaIdx === -1) continue

    const name = line.slice(0, commaIdx).trim()
    const rest = line.slice(commaIdx + 1).trim()
    if (!name || !rest) continue

    const route = parseRoute(rest)
    if (!route.url) continue

    const key = `${sourceId}::${name}::${currentGroup}`
    const existing = channelMap.get(key)
    if (existing) {
      existing.routes.push(route)
    } else {
      channelMap.set(key, {
        id: generateChannelId(sourceId, name, currentGroup, channelMap.size),
        name,
        group: currentGroup,
        routes: [route],
        iptvSourceId: sourceId,
      })
    }
  }

  return Array.from(channelMap.values())
}

function parseRoute(raw: string): ChannelRoute {
  const parts = raw.split('$')
  const url = parts[0].trim()
  const logo = parts[1]?.trim() || undefined
  return { url, ...(logo ? { logo } : {}) }
}

/**
 * m3u / m3u8 playlist 解析器（标准 IPTV m3u，国内 migu_video / tvbox 等后端都输出这种）。
 *
 * 关键字段：
 * - #EXTM3U x-tvg-url="..." catchup="append" catchup-source="..."
 *   → epgUrl（XMLTV 节目单地址，多个用逗号分隔取第一个）
 *   → catchup / catchup-source（全局默认时移模板，频道无单独声明时使用）
 * - #EXTINF:-1 tvg-id="..." tvg-name="..." tvg-logo="..." group-title="分组"
 *     catchup="default" catchup-source="...",频道名
 *   → 频道属性；逗号前是 key="value"，逗号后是名称
 *   → catchup / catchup-source（频道级时移模板，覆盖全局默认）
 * - 紧跟的下一行（非 # 开头的）：URL
 *
 * 多线路：同名频道出现多次合并到 routes 数组（同 TXT 协议）。
 *
 * 返回 { channels, epgUrl }，epgUrl 给 syncSource 写入 IptvSource。
 */
export function parseM3uSource(text: string, sourceId: string): { channels: Channel[], epgUrl?: string } {
  const lines = text.split(/\r?\n/).map(l => l.trim())
  const channelMap = new Map<string, Channel>()
  let epgUrl: string | undefined
  let pendingName = ''
  let pendingAttrs: Record<string, string> = {}
  // 全局 catchup 模板（#EXTM3U 头声明，频道无单独声明时使用）
  let globalCatchupMode = ''
  let globalCatchupSource = ''

  for (const line of lines) {
    if (!line) continue

    // #EXTM3U 头：提取 EPG URL + 全局 catchup 模板
    if (line.startsWith('#EXTM3U')) {
      const m = line.match(/x-tvg-url="([^"]+)"/)
      if (m) epgUrl = m[1].split(',')[0].trim()
      const cm = line.match(/catchup="([^"]+)"/)
      if (cm) globalCatchupMode = cm[1]
      const cs = line.match(/catchup-source="([^"]+)"/)
      if (cs) globalCatchupSource = cs[1]
      continue
    }

    // #EXTINF 行：解析属性 + 频道名
    if (line.startsWith('#EXTINF')) {
      const m = line.match(/^#EXTINF:-?\d+(?:\.\d+)?\s*(.*)$/)
      if (m) {
        const rest = m[1]
        const lastComma = rest.lastIndexOf(',')
        const attrStr = lastComma >= 0 ? rest.slice(0, lastComma) : ''
        pendingName = lastComma >= 0 ? rest.slice(lastComma + 1).trim() : rest.trim()
        pendingAttrs = parseM3uAttrs(attrStr)
      }
      continue
    }

    // 其他 # 开头的标签（#EXT-X-... 等子 m3u8 标签、#EXTGRP 等）
    if (line.startsWith('#')) continue

    // URL 行
    const url = line
    if (!url.startsWith('http')) {
      // 清空 pending，避免把不期望的内容挂在下一个频道
      pendingName = ''
      pendingAttrs = {}
      continue
    }

    const name = pendingName || url
    const group = pendingAttrs['group-title']?.trim() || '未分组'
    const logo = pendingAttrs['tvg-logo']?.trim() || undefined
    const tvgId = pendingAttrs['tvg-id']?.trim() || undefined

    // 解析 catchup 模板：频道级优先，全局默认兜底
    const playback = resolveCatchup(
      url,
      pendingAttrs['catchup'] || globalCatchupMode,
      pendingAttrs['catchup-source'] || globalCatchupSource,
    )

    const key = `${sourceId}::${name}::${group}`
    const existing = channelMap.get(key)
    if (existing) {
      existing.routes.push({ url })
    }
    else {
      channelMap.set(key, {
        id: generateChannelId(sourceId, name, group, channelMap.size),
        name,
        group,
        routes: [{ url }],
        iptvSourceId: sourceId,
        ...(logo ? { logo } : {}),
        ...(tvgId ? { tvgId } : {}),
        ...(playback ? { playback } : {}),
      })
    }

    pendingName = ''
    pendingAttrs = {}
  }

  return { channels: Array.from(channelMap.values()), epgUrl }
}

/**
 * catchup 模板解析（参考 zyfun resolveCatchup 设计）。
 *
 * 输出格式："mode-source"，如：
 *   "append-?playbackbegin=${(b)yyyyMMddHHmmss}&playbackend=${(e)yyyyMMddHHmmss}"
 *   "default-?playseek=${(b)yyyyMMddHHmmss}-${(e)yyyyMMddHHmmss}"
 *
 * 移动 IPTV（PLTV/TVOD）的 URL 自带 playseek 模板，特殊处理。
 * 模板渲染成回放 URL 见 catchup.ts 的 renderCatchupUrl（app-core LivePlayer 回看时调用）。
 */
export function resolveCatchup(url: string, mode: string, source: string): string {
  // 移动 IPTV：URL 含 PLTV/TVOD 时自动用 playseek 模板
  if (url.includes('PLTV') || url.includes('TVOD')) {
    return `append-?playseek=\${(b)yyyyMMddHHmmss}-\${(e)yyyyMMddHHmmss}`
  }
  if (mode && source) {
    return `${mode}-${source}`
  }
  return ''
}

function parseM3uAttrs(str: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const re = /([a-zA-Z][\w-]*)="([^"]*)"/g
  let m: RegExpExecArray | null
  while ((m = re.exec(str)) !== null) {
    attrs[m[1]] = m[2]
  }
  return attrs
}

/**
 * 内容嗅探：判断是 m3u/m3u8 playlist 还是 TXT 格式。
 * m3u 头是 #EXTM3U，TXT 头是 `分组名,#genre#` 或纯 频道名,URL。
 */
export function detectIptvFormat(text: string): 'm3u' | 'txt' {
  const head = text.trimStart().slice(0, 64)
  if (head.startsWith('#EXTM3U')) return 'm3u'
  return 'txt'
}

/**
 * XMLTV 时间字段解析：YYYYMMDDHHmmss + 时区偏移 → unix ms (UTC)
 *
 * 例：parseXmltvTime('20260627000000', '+0800')
 *   = Date.UTC(2026, 5, 27, 0, 0, 0) - 8*60*60*1000
 *   = 北京时间 2026-06-27 00:00:00 对应的 UTC ms
 *
 * tz 兼容(2026-09 审计 2.1)：'+0800' / '+08:00'(冒号格式曾算出 NaN) / 'UTC'|'GMT' /
 * 缺省 ''。缺省与无法解析时按 +0800 兜底 —— 国内 IPTV 源主流时区,XMLTV 标准
 * 允许省略 tz,不兜底会导致整单节目被丢。
 */
export function parseXmltvTime(s: string, tz = ''): number {
  const y = +s.slice(0, 4)
  const mo = +s.slice(4, 6) - 1
  const d = +s.slice(6, 8)
  const h = +s.slice(8, 10)
  const mi = +s.slice(10, 12)
  const se = +s.slice(12, 14)
  let tzOffsetMin = 8 * 60
  const norm = tz.replace(':', '')
  if (/^[+-]\d{4}/.test(norm)) {
    const sign = norm[0] === '-' ? -1 : 1
    tzOffsetMin = sign * (+norm.slice(1, 3) * 60 + +norm.slice(3, 5))
  } else if (/^(UTC|GMT)/i.test(tz.trim())) {
    tzOffsetMin = 0
  }
  return Date.UTC(y, mo, d, h, mi, se) - tzOffsetMin * 60 * 1000
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

/**
 * XMLTV 节目单解析器（regex 实现，避免引 cheerio）。
 *
 * 输入：完整 XMLTV 文本
 * 输出：扁平 EpgProgram[]，按 channelId 过滤查询
 *
 * XMLTV 节目块示例：
 *   <programme channel="CCTV1综合" start="20260627000000 +0800" stop="20260627000500 +0800">
 *     <title lang="zh">自然中国</title>
 *   </programme>
 */
export function parseXmltv(text: string): EpgProgram[] {
  const programs: EpgProgram[] = []
  const re = /<programme\s+channel="([^"]+)"\s+start="(\d{14})\s*([^"]+)"\s+stop="(\d{14})\s*([^"]+)"[^>]*>([\s\S]*?)<\/programme>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const channelId = m[1]
    const start = parseXmltvTime(m[2], m[3])
    const end = parseXmltvTime(m[4], m[5])
    const body = m[6]
    const titleMatch = body.match(/<title[^>]*>([^<]+)<\/title>/)
    const title = titleMatch ? decodeXmlEntities(titleMatch[1]) : ''
    if (channelId && start && end && title) {
      programs.push({ channelId, start, end, title })
    }
  }
  return programs
}

/**
 * DIYP JSON 节目单解析器。
 *
 * DIYP 是国内 IPTV 常见的 JSON 节目单格式 (DIYP/TVBox 兼容), URL 模板带 {name}/{date}
 * 占位符, 返回 { epg_data: [{ start, end, title, channel }] }。
 *
 * 时间格式兼容:
 * - "HH:mm" → 当天时间 (默认 +08:00)
 * - "YYYYMMDDHHmmss" → 绝对时间 (默认 +08:00)
 *
 * channelId 取 epg_data[].channel 字段 (DIYP 格式不返回 channel 时, 用 URL 里的 name)。
 */
export function parseDiypJson(text: string, fallbackChannelId?: string): EpgProgram[] {
  let data: any
  try {
    data = JSON.parse(text)
  }
  catch {
    return []
  }
  const rawList = data?.epg_data
  if (!Array.isArray(rawList)) return []

  const programs: EpgProgram[] = []
  const today = new Date()
  for (const item of rawList) {
    const channelId = item.channel || fallbackChannelId || ''
    const title = String(item.title || '').trim()
    if (!channelId || !title) continue

    const start = parseDiypTime(item.start, today)
    const end = parseDiypTime(item.end, today)
    if (!start || !end) continue

    programs.push({ channelId, start, end, title })
  }
  return programs
}

/**
 * 解析 DIYP 时间字段: "HH:mm" 或 "YYYYMMDDHHmmss", 默认 +08:00 时区。
 */
function parseDiypTime(raw: unknown, today: Date): number {
  if (typeof raw !== 'string') return 0
  const s = raw.trim()

  // YYYYMMDDHHmmss (14 位数字)
  if (/^\d{14}$/.test(s)) {
    return parseXmltvTime(s, '+0800')
  }

  // HH:mm → 当天时间 (+08:00)
  const hm = s.match(/^(\d{1,2}):(\d{2})$/)
  if (hm) {
    const y = today.getFullYear()
    const mo = today.getMonth()
    const d = today.getDate()
    const h = parseInt(hm[1], 10)
    const mi = parseInt(hm[2], 10)
    // 构造北京时间然后转 UTC
    return Date.UTC(y, mo, d, h, mi, 0) - 8 * 60 * 60 * 1000
  }

  return 0
}

/**
 * 自动检测格式并解析 EPG 节目单 (XMLTV / DIYP JSON)。
 *
 * 检测策略: 尝试 JSON.parse 成功 → DIYP JSON; 否则 → XMLTV。
 *
 * @param text - 原始 EPG 文本
 * @param fallbackChannelId - DIYP JSON 无 channel 字段时的兜底 channelId
 */
export function parseEpg(text: string, fallbackChannelId?: string): EpgProgram[] {
  const trimmed = text.trim()
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return parseDiypJson(trimmed, fallbackChannelId)
  }
  return parseXmltv(trimmed)
}

function generateChannelId(sourceId: string, name: string, group: string, index: number): string {
  return `${sourceId}_${group}_${name}_${index}`
}
