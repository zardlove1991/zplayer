import { describe, expect, it } from 'vitest'
import type { WordLyricLine } from '../word-lyrics'
import { buildWordLines, isWordSung, parseYRC, spreadWords } from '../word-lyrics'

describe('parseYRC', () => {
  it('解析行/词时间轴，词间空格并入前词', () => {
    const yrc = [
      '[10200,6000](10200,600,0)一(10800,500,0)句(11300,800,0)话(12100,700,0) ',
      '[17200,4000](17200,900,0)唱(18100,600,0)到(18700,1000,0)',
    ].join('\n')
    const lines = parseYRC(yrc)
    expect(lines).toHaveLength(2)
    expect(lines[0].time).toBeCloseTo(10.2, 3)
    expect(lines[0].end).toBeCloseTo(16.2, 3)
    expect(lines[0].timed).toBe(true)
    // 第 4 项 (12100,700,0) 后跟纯空格 → 并入前词「话」
    expect(lines[0].words.map(w => w.text)).toEqual(['一', '句', '话 '])
    expect(lines[0].text).toBe('一句话')
    expect(lines[1].words[0].start).toBeCloseTo(17.2, 3)
  })

  it('非歌词行（元数据 JSON 行）跳过', () => {
    expect(parseYRC('{"t":0,"c":[["ti","歌名"]]}\n[0,1000](0,500,0)词')).toHaveLength(1)
  })

  it('空串返回空数组', () => {
    expect(parseYRC('')).toEqual([])
  })
})

describe('spreadWords', () => {
  it('CJK 单字成词、拉丁按空格分词（空格随前词），占行时长 85%', () => {
    const words = spreadWords('hello 世界 ok', 10, 20)
    expect(words.map(w => w.text)).toEqual(['hello ', '世', '界', 'ok'])
    const span = words.at(-1)!.end - words[0].start
    expect(span).toBeLessThanOrEqual(10 * 0.85 + 1e-6)
  })

  it('按字数比例分摊时长', () => {
    const words = spreadWords('甲乙丙丁', 0, 8) // 4 字 → 每字 8*0.85/4=1.7s
    expect(words[0].start).toBe(0)
    expect(words[1].start - words[0].start).toBeCloseTo(1.7, 3)
  })

  it('空文本返回空数组', () => {
    expect(spreadWords('', 0, 5)).toEqual([])
  })
})

describe('buildWordLines', () => {
  it('有 YRC 用逐字时间轴；翻译 1.5s 容差就近挂载', () => {
    const lrc = '[00:10.20]一句话\n[00:17.20]唱到'
    const tlyric = '[00:10.50]one line\n[00:19.00]too far' // 第二条距 17.2s 超 1.5s → 丢弃
    const yrc = '[10200,6000](10200,600,0)一'
    const lines = buildWordLines(lrc, tlyric, yrc)
    expect(lines).toHaveLength(1)
    expect(lines[0].timed).toBe(true)
    expect(lines[0].translation).toBe('one line')
  })

  it('无 YRC 降级行级 + spreadWords 推算（timed=false）', () => {
    const lines = buildWordLines('[00:00.00]甲乙\n[00:06.00]丙', '', '')
    expect(lines).toHaveLength(2)
    expect(lines[0].timed).toBe(false)
    expect(lines[0].words.map(w => w.text)).toEqual(['甲', '乙'])
    expect(lines[0].end).toBeCloseTo(6, 3) // 下一行起点截断
  })

  it('翻译挂到最近空行且不覆盖已挂载行', () => {
    const lines = buildWordLines('[00:01.00]A\n[00:02.00]B', '[00:01.10]甲\n[00:01.20]乙', '')
    expect(lines[0].translation).toBe('甲')
    expect(lines[1].translation).toBe('乙')
  })
})

describe('isWordSung', () => {
  const line: WordLyricLine = {
    time: 10,
    end: 12,
    text: '甲乙丙',
    words: [
      { text: '甲', start: 10, end: 10.4 },
      { text: '乙', start: 10.6, end: 11 },
      // 末词贴行尾（词 end 溢出行 end——YRC 行 dur 短于词时间轴时的常态）
      { text: '丙', start: 11.8, end: 12.1 },
    ],
    timed: true,
  }

  it('非末词按词起点判定', () => {
    expect(isWordSung(line, 0, 10)).toBe(true)
    expect(isWordSung(line, 1, 10.5)).toBe(false)
    expect(isWordSung(line, 1, 10.6)).toBe(true)
  })

  it('末词在行尾 grace 窗内点亮（旧 `|| t >= line.end` 恒被词 start 吸收，兜底从未生效）', () => {
    expect(isWordSung(line, 2, 11.6)).toBe(true) // < start(11.8) 但进入 line.end-0.5(11.5) 窗口
  })

  it('末词窗外不提前：grace 窗起点前仍按词起点判定', () => {
    expect(isWordSung(line, 2, 11.4)).toBe(false)
    expect(isWordSung(line, 2, 11.85)).toBe(true)
  })
})