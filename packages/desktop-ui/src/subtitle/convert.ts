// apps/desktop/src/subtitle/convert.ts
// 字幕格式转换纯函数层（设计：docs/FEATURE-SUBTITLE-TORRENT-DESKTOP-DESIGN.md §1.3）。
// 全部零依赖、可 vitest 直测。坏 cue 跳过并计数进 warnings，绝不 throw 中断整份字幕。

export type SubtitleFormat = 'srt' | 'vtt' | 'rt' | 'ass'

export interface ConvertResult {
  /** 保证以 "WEBVTT" 头开头、时间戳 HH:MM:SS.mmm */
  vtt: string
  cueCount: number
  /** 非空时 UI toast 提示（如「3 条坏时间戳 cue 被跳过」） */
  warnings: string[]
}

export interface VttCue {
  /** 秒 */
  start: number
  end: number
  text: string
}

/** 秒 → VTT 时间戳 HH:MM:SS.mmm */
function formatTimestamp(sec: number): string {
  const clamped = Math.max(0, sec)
  const h = Math.floor(clamped / 3600)
  const m = Math.floor((clamped % 3600) / 60)
  const s = Math.floor(clamped % 60)
  const ms = Math.round((clamped - Math.floor(clamped)) * 1000)
  const p = (n: number, w = 2) => String(n).padStart(w, '0')
  return `${p(h)}:${p(m)}:${p(s)}.${p(ms, 3)}`
}

/** "HH:MM:SS,mmm" / "HH:MM:SS.mmm" / "MM:SS.mmm" → 秒；非法返回 NaN */
function parseTimestamp(raw: string): number {
  const m = raw.trim().match(/^(?:(\d{1,3}):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})$/)
  if (!m) return NaN
  const h = m[1] ? Number(m[1]) : 0
  return h * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, '0')) / 1000
}

/** 剥 BOM + 统一 CRLF → LF */
function normalizeText(text: string): string {
  return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
}

/** srt → vtt。容错：可选序号、CRLF、逗号毫秒、缺尾部空行。 */
export function srtToVtt(input: string): ConvertResult {
  const text = normalizeText(input)
  const warnings: string[] = []
  const blocks = text.split(/\n{2,}/)
  const cues: VttCue[] = []
  let skipped = 0

  for (const block of blocks) {
    const lines = block.split('\n').filter(l => l.trim() !== '')
    if (lines.length === 0) continue
    const timeIdx = lines.findIndex(l => l.includes('-->'))
    if (timeIdx === -1) continue
    const arrowParts = lines[timeIdx].split('-->')
    const rawStart = arrowParts[0] ?? ''
    const rawEnd = (arrowParts[1] ?? '').trim().split(/\s+/)[0] ?? ''
    const start = parseTimestamp(rawStart)
    const end = parseTimestamp(rawEnd)
    if (Number.isNaN(start) || Number.isNaN(end) || end <= start) {
      skipped++
      continue
    }
    const body = lines.slice(timeIdx + 1).join('\n').trim()
    if (!body) continue
    cues.push({ start, end, text: body })
  }
  if (skipped > 0) warnings.push(`${skipped} 条无法解析的时间轴行被跳过`)
  if (cues.length === 0 && blocks.some(b => b.includes('-->'))) {
    warnings.push('没有解析到任何有效字幕行')
  }
  return { vtt: cuesToVtt(cues), cueCount: cues.length, warnings }
}

/** RealText(.rt) 尽力转换：<time begin=H:MM:SS.m> 起 cue、<clear/> 结束、剥内联 tag。 */
export function rtToVtt(input: string): ConvertResult {
  const text = normalizeText(input)
  const warnings: string[] = []
  const cues: VttCue[] = []
  // <time begin="1:23.456"> 起点标记（begin 值带不带引号都支持）；<clear/> 或下一个 <time> 结束上一条
  const timeRe = /<time\s+begin=["']?(\d{1,3}:\d{1,2}(?::\d{1,2})?(?:\.\d{1,3})?)["']?[^>]*>/gi
  const markers: Array<{ pos: number, start: number }> = []
  for (const m of text.matchAll(timeRe)) {
    const parts = m[1].split(':').map(Number)
    if (parts.some(Number.isNaN)) continue
    const start = parts.length === 3
      ? parts[0] * 3600 + parts[1] * 60 + parts[2]
      : parts[0] * 60 + parts[1]
    markers.push({ pos: m.index + m[0].length, start })
  }
  for (let i = 0; i < markers.length; i++) {
    const cur = markers[i]
    const nextMarker = markers[i + 1]
    const clearIdx = text.indexOf('<clear', cur.pos)
    const endPos = nextMarker
      ? Math.min(nextMarker.pos, clearIdx !== -1 ? clearIdx : nextMarker.pos)
      : (clearIdx !== -1 ? clearIdx : text.length)
    // rt 无结束时间：兜底 5s（与下一条起点取更小）
    const rawEnd = nextMarker ? nextMarker.start : cur.start + 5
    const end = Math.max(cur.start + 0.5, Math.min(rawEnd, cur.start + 5))
    const body = text.slice(cur.pos, endPos).replace(/<[^>]+>/g, '').trim()
    if (!body) continue
    cues.push({ start: cur.start, end, text: body })
  }
  if (cues.length === 0) warnings.push('没有解析到任何有效字幕行（.rt 为尽力转换）')
  return { vtt: cuesToVtt(cues), cueCount: cues.length, warnings }
}

/** ASS 时间 "H:MM:SS.cc"（厘秒）→ 秒；非法返回 NaN */
function parseAssTimestamp(raw: string): number {
  const m = raw.trim().match(/^(\d+):(\d{1,2}):(\d{1,2})[.,](\d{1,3})$/)
  if (!m) return NaN
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, '0')) / 1000
}

/**
 * ASS/SSA → vtt（基础对话转换）：提取 Dialogue 行的文本与时间轴，
 * 剥 {…} 覆盖标签（字体/定位/特效），\N、\n 换行，\h 空格。
 * 样式/定位/特效不保留——目标是「能看懂」，不是「还原排版」。
 */
export function assToVtt(input: string): ConvertResult {
  const text = normalizeText(input)
  const warnings: string[] = []
  const cues: VttCue[] = []
  let skipped = 0

  for (const line of text.split('\n')) {
    if (!line.startsWith('Dialogue:')) continue
    // Dialogue: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text(可含逗号)
    const fields = line.slice('Dialogue:'.length).split(',')
    if (fields.length < 10) {
      skipped++
      continue
    }
    const start = parseAssTimestamp(fields[1] ?? '')
    const end = parseAssTimestamp(fields[2] ?? '')
    if (Number.isNaN(start) || Number.isNaN(end)) {
      skipped++
      continue
    }
    const body = fields
      .slice(9)
      .join(',')
      .replace(/\{[^}]*\}/g, '') // {...} 覆盖标签
      .replace(/\\N|\\n/g, '\n')
      .replace(/\\h/g, ' ')
      .trim()
    if (!body || end <= start) {
      skipped++
      continue
    }
    cues.push({ start, end, text: body })
  }
  if (cues.length === 0) warnings.push('没有解析到任何有效对话行（.ass 为基础文本转换，特效排版不保留）')
  return { vtt: cuesToVtt(cues), cueCount: cues.length, warnings }
}

/** cue 数组 → WEBVTT 文本 */
function cuesToVtt(cues: VttCue[]): string {
  const body = cues
    .map(c => `${formatTimestamp(c.start)} --> ${formatTimestamp(c.end)}\n${c.text}`)
    .join('\n\n')
  return `WEBVTT\n\n${body}${body ? '\n' : ''}`
}

/** vtt 规范化（补 WEBVTT 头、剥 BOM）+ 解析 cue 供 overlay 渲染 */
export function parseVttCues(vtt: string): { cues: VttCue[], warnings: string[] } {
  const text = normalizeText(vtt)
  const warnings: string[] = []
  const lines = text.split('\n')
  const cues: VttCue[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i] ?? ''
    if (line.includes('-->')) {
      const arrowParts = line.split('-->')
      const start = parseTimestamp(arrowParts[0] ?? '')
      const rawEnd = (arrowParts[1] ?? '').trim().split(/\s+/)[0] ?? ''
      const end = parseTimestamp(rawEnd)
      if (Number.isNaN(start) || Number.isNaN(end)) {
        i++
        continue
      }
      const body: string[] = []
      i++
      while (i < lines.length && (lines[i] ?? '').trim() !== '' && !(lines[i] ?? '').includes('-->')) {
        body.push(lines[i] ?? '')
        i++
      }
      const textContent = body.join('\n').trim()
      if (textContent) cues.push({ start, end: Math.max(end, start), text: textContent })
      continue
    }
    i++
  }
  if (cues.length === 0) warnings.push('没有解析到任何有效字幕行')
  return { cues, warnings }
}

/** 按扩展名/内容嗅探格式：转成 vtt 后统一解析出 cue（返回形状恒为 { cues, warnings }） */
export function toVttCues(name: string, text: string): { cues: VttCue[], warnings: string[] } {
  const lower = name.toLowerCase()
  if (lower.endsWith('.rt') || text.includes('<time begin=')) {
    const converted = rtToVtt(text)
    return { cues: parseVttCues(converted.vtt).cues, warnings: converted.warnings }
  }
  // .ass/.ssa 特效字幕：基础对话转换（样式/定位不保留），解析为空才报错
  if (lower.endsWith('.ass') || lower.endsWith('.ssa') || text.includes('[Script Info]')) {
    const converted = assToVtt(text)
    return { cues: parseVttCues(converted.vtt).cues, warnings: converted.warnings }
  }
  if (lower.endsWith('.srt') || !/^WEBVTT/m.test(text)) {
    const converted = srtToVtt(text)
    return { cues: parseVttCues(converted.vtt).cues, warnings: converted.warnings }
  }
  return parseVttCues(text)
}

/** 字节 → 文本：BOM → utf-8 严格 → gb18030 → throw（调用方 toast「无法识别编码」） */
export function decodeSubtitleBytes(bytes: Uint8Array): { text: string, encoding: string } {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: new TextDecoder('utf-8').decode(bytes.slice(3)), encoding: 'utf-8 (BOM)' }
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder('utf-16le').decode(bytes.slice(2)), encoding: 'utf-16le (BOM)' }
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: new TextDecoder('utf-16be').decode(bytes.slice(2)), encoding: 'utf-16be (BOM)' }
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'utf-8' }
  } catch {
    // Electron 渲染层 Chromium 带 full-ICU，gb18030 必可用
    return { text: new TextDecoder('gb18030').decode(bytes), encoding: 'gb18030' }
  }
}
