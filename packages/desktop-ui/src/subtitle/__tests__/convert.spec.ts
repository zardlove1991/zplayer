import { describe, it, expect } from 'vitest'
import {
  srtToVtt,
  rtToVtt,
  parseVttCues,
  decodeSubtitleBytes,
  toVttCues,
  assToVtt,
} from '../convert'
const SRT_SAMPLE = `1
00:00:01,000 --> 00:00:03,500
Hello world

2
00:00:04,000 --> 00:00:06,000
第二行字幕
`
const SRT_CRLF = SRT_SAMPLE.replace(/\n/g, '\r\n')

// GBK 编码的「你好」字节（iconv 预生成向量：你=0xC4 0xE3，好=0xBA 0xC3）
const GBK_NIHAO = new Uint8Array([0xC4, 0xE3, 0xBA, 0xC3])

describe('srtToVtt', () => {
  it('标准样例：cue 数与文本', () => {
    const r = srtToVtt(SRT_SAMPLE)
    expect(r.cueCount).toBe(2)
    expect(r.vtt.startsWith('WEBVTT')).toBe(true)
    expect(r.vtt).toContain('00:00:01.000 --> 00:00:03.500')
    expect(r.vtt).toContain('Hello world')
    expect(r.vtt).toContain('第二行字幕')
  })

  it('CRLF 归一化 + 逗号毫秒', () => {
    expect(srtToVtt(SRT_CRLF).cueCount).toBe(2)
  })

  it('无序号块也能解析', () => {
    const r = srtToVtt('00:00:01,000 --> 00:00:02,000\n无序号\n\n00:00:03,000 --> 00:00:04,000\n第二条')
    expect(r.cueCount).toBe(2)
  })

  it('坏时间戳跳过并计数进 warnings', () => {
    const r = srtToVtt('1\nbad --> worse\n内容\n\n2\n00:00:01,000 --> 00:00:02,000\n好的')
    expect(r.cueCount).toBe(1)
    expect(r.warnings.some(w => w.includes('1'))).toBe(true)
  })

  it('缺尾部空行：最后一条不丢', () => {
    const r = srtToVtt('1\n00:00:01,000 --> 00:00:02,000\n结尾无换行')
    expect(r.cueCount).toBe(1)
  })

  it('roundtrip：parseVttCues 对转换输出解析一致', () => {
    const { vtt } = srtToVtt(SRT_SAMPLE)
    const { cues } = parseVttCues(vtt)
    expect(cues).toHaveLength(2)
    expect(cues[0].start).toBeCloseTo(1, 3)
    expect(cues[1].text).toBe('第二行字幕')
  })
})

describe('rtToVtt', () => {
  it('基本样例：<time begin> + <clear/> 边界', () => {
    const rt = '<time begin="0:01.000"/>你好<clear/><time begin="0:04.000"/>世界<clear/>'
    const r = rtToVtt(rt)
    expect(r.cueCount).toBe(2)
    const { cues } = parseVttCues(r.vtt)
    expect(cues[0].text).toBe('你好')
    expect(cues[1].start).toBeCloseTo(4, 3)
  })

  it('内联 tag 剥离', () => {
    const rt = '<time begin="0:01.000"/><b>粗体</b>文字<clear/>'
    const r = rtToVtt(rt)
    expect(r.cueCount).toBe(1)
    const { cues } = parseVttCues(r.vtt)
    expect(cues[0].text).toBe('粗体文字')
  })
})

describe('parseVttCues', () => {
  it('标准 WEBVTT 解析', () => {
    const { cues } = parseVttCues('WEBVTT\n\n00:01:00.000 --> 00:01:05.000\n分钟位')
    expect(cues).toHaveLength(1)
    expect(cues[0].start).toBe(60)
  })

  it('空内容 / 非 WEBVTT 输入', () => {
    expect(parseVttCues('WEBVTT\n\n').cues).toHaveLength(0)
    expect(parseVttCues('随便什么').cues).toHaveLength(0)
  })
})

describe('decodeSubtitleBytes', () => {
  it('UTF-8 直解', () => {
    const bytes = new TextEncoder().encode('hello')
    expect(decodeSubtitleBytes(bytes).encoding).toBe('utf-8')
  })

  it('UTF-8 BOM 剥除', () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('x')])
    expect(decodeSubtitleBytes(bytes).encoding).toContain('BOM')
  })

  it('GBK 字节正确解码为中文（无 ICU 环境该用例失败即环境问题）', () => {
    const r = decodeSubtitleBytes(GBK_NIHAO)
    expect(r.encoding).toBe('gb18030')
    expect(r.text).toBe('你好')
  })
})

describe('toVttCues 嗅探', () => {
  it('.srt 后缀走 srt 解析', () => {
    expect(toVttCues('a.srt', SRT_SAMPLE).cues).toHaveLength(2)
  })

  it('无 WEBVTT 头的裸内容走 srt 兜底', () => {
    expect(toVttCues('unknown.sub', SRT_SAMPLE).cues).toHaveLength(2)
  })

  it('含 WEBVTT 头走 vtt 解析', () => {
    expect(toVttCues('a.vtt', 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nhi').cues).toHaveLength(1)
  })

  it('.ass 特效字幕：基础对话转换（样式不保留）', () => {
    const ass = '[Script Info]\nTitle: x\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\\i1}你好{\\i0}世界\nDialogue: 0,0:00:03.00,0:00:04.00,Default,,0,0,0,,第二\\N行'
    const { cues } = toVttCues('a.ass', ass)
    expect(cues).toHaveLength(2)
    expect(cues[0].text).toBe('你好世界')
    expect(cues[1].text).toBe('第二\n行')
  })
})
