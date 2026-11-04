import { parseLyrics } from './composables/useMusicLyrics'

/**
 * 逐字歌词模型与解析。YRC 格式与降级策略对齐 mygo-cloudmusic lyrics.go：
 * 行 `[startMs,durMs]`、词 `(startMs,durMs,0)文本`；无 YRC 时按字数把行时长
 * 的 85% 比例摊给各词（留 15% 换气）；翻译按时间就近挂载（1.5s 容差）——
 * YRC 行时间与 LRC 存在偏差，不能按行号对齐。
 */

export interface LyricWord {
  text: string
  start: number
  end: number
}

export interface WordLyricLine {
  time: number
  end: number
  text: string
  translation?: string
  words: LyricWord[]
  /** words 是否来自逐字时间轴（false=按字数推算） */
  timed: boolean
}

const YRC_LINE = /^\[(\d+),(\d+)\]/
/** 单条词时间轴：`词内注意`——必须整段匹配才可信 */
const YRC_WORD = /^\((\d+),(\d+),\d+\)([^(]*)$/

export function parseYRC(yrc: string): WordLyricLine[] {
  const out: WordLyricLine[] = []
  for (const raw of yrc.split('\n')) {
    const m = raw.match(YRC_LINE)
    if (!m)
      continue
    const start = Number(m[1]) / 1000
    const line: WordLyricLine = {
      time: start,
      end: start + Number(m[2]) / 1000,
      text: '',
      words: [],
      timed: true,
    }
    // 行头之后整段按 g 正则切词（match 全量返回，比 while+exec 直观且无状态）
    for (const seg of raw.slice(m[0].length).match(/\((\d+),(\d+),\d+\)([^(]*)/g) ?? []) {
      const w = seg.match(YRC_WORD)
      if (!w)
        continue
      const ws = Number(w[1]) / 1000
      const text = w[3]
      if (!text.trim()) {
        // 词间空格并入前词（对齐 mygo parseYRC）
        if (line.words.length)
          line.words[line.words.length - 1].text += ' '
        continue
      }
      line.words.push({ text, start: ws, end: ws + Number(w[2]) / 1000 })
    }
    line.text = line.words.map(x => x.text).join('').trim()
    if (line.text)
      out.push(line)
  }
  out.sort((a, b) => a.time - b.time)
  return out
}

function isCJK(ch: string): boolean {
  const cp = ch.codePointAt(0) ?? 0
  return (cp >= 0x4E00 && cp <= 0x9FFF) // CJK 统一表意
    || (cp >= 0x3400 && cp <= 0x4DBF) // 扩展 A
    || (cp >= 0x3040 && cp <= 0x30FF) // 平假名/片假名
    || (cp >= 0xAC00 && cp <= 0xD7AF) // 谚文音节
}

/** 无逐字时间轴时：CJK 单字成词、拉丁串按空格，按有效字数摊分行时长的 85% */
export function spreadWords(text: string, start: number, end: number): LyricWord[] {
  const words: string[] = []
  let cur = ''
  const flush = () => {
    if (cur) {
      words.push(cur)
      cur = ''
    }
  }
  for (const ch of text) {
    if (/\s/.test(ch)) {
      if (cur) {
        cur += ' ' // 空格随前词（与 parseYRC 语义一致）
        flush()
      }
    }
    else if (isCJK(ch)) {
      flush()
      words.push(ch)
    }
    else {
      cur += ch
    }
  }
  flush()
  if (!words.length)
    return []
  const counts = words.map(x => [...x.trim()].length || 1)
  const total = counts.reduce((a, b) => a + b, 0)
  const span = (end - start) * 0.85
  let at = start
  return words.map((x, i) => {
    const d = (span * counts[i]) / total
    const word = { text: x, start: at, end: at + d }
    at += d
    return word
  })
}

/** 行尾 grace 窗（秒）：末词最晚在行结束前这么多时点亮，见 isWordSung 末词分支 */
const LAST_WORD_TAIL_GRACE_S = 0.5

/**
 * 该行第 wi 个词在 t 时刻是否已唱（行级推算词同样适用）。
 * 末词除词起点外，再以「行尾 grace 窗」兜底：距行结束不足 0.5s 时视为已唱。
 * 不能写成 `|| t >= line.end`——那是死条件：line.end 恒晚于末词 start，t 攒到
 * line.end 前必先满足词 start（且行 end≈下一行起点，真到了早切行）。YRC 行
 * dur 常短于词时间轴（末词贴行尾/溢出），无兜底时末词会黑到切行瞬间才跳亮。
 */
export function isWordSung(line: WordLyricLine, wi: number, t: number): boolean {
  const w = line.words[wi]
  if (!w)
    return false
  if (wi < line.words.length - 1)
    return t >= w.start
  return t >= w.start || t >= line.end - LAST_WORD_TAIL_GRACE_S
}

/** 组装逐字行：YRC 优先，降级行级推算；翻译就近挂载（1.5s 容差，只填空行） */
export function buildWordLines(lrc: string, translation: string, yrc: string): WordLyricLine[] {
  let lines = yrc ? parseYRC(yrc) : []
  if (!lines.length) {
    const basic = parseLyrics(lrc).filter(l => l.text)
    lines = basic.map((l, i) => {
      const next = basic[i + 1]
      const end = Math.min(l.time + 6, next ? next.time : l.time + 6)
      return {
        time: l.time,
        end,
        text: l.text,
        words: spreadWords(l.text, l.time, end),
        timed: false,
      }
    })
  }
  for (const t of parseLyrics([translation].join(''))) {
    if (!t.text)
      continue
    let best = -1
    let bestGap = 1.5
    for (let i = 0; i < lines.length; i++) {
      // 只在空行里就近匹配（调研 §3.5「只填空行」）：已挂载行不参与，
      // 否则第二条译文挤进同一行、真正该挂的行漏挂
      if (lines[i].translation)
        continue
      const gap = Math.abs(lines[i].time - t.time)
      if (gap < bestGap) {
        best = i
        bestGap = gap
      }
    }
    if (best >= 0)
      lines[best].translation = t.text
  }
  return lines
}