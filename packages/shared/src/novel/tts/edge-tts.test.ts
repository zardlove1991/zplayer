import { describe, expect, it, vi } from 'vitest'
import {
  generateSecMsGec, rateToPercent, removeIncompatibleCharacters, escapeXml,
  splitTextByByteLength, buildEdgeWsUrl, buildSsmlRequest, buildSpeechConfigMessage,
  parseAudioFrame, parseTextFrame, edgeDateString, randomUuid, EdgeTtsEngine,
  EDGE_VOICES, DEFAULT_EDGE_VOICE,
} from './edge-tts-engine'

describe('generateSecMsGec', () => {
  it('固定时间向量（与 rany2/edge-tts 算法一致，.NET SHA256 交叉验证）', async () => {
    const token = await generateSecMsGec(Date.UTC(2026, 7, 9, 10, 0, 0))
    expect(token).toBe('148B697B0D0DBA600028BC93A7631CD1C9668D23D63A39EF49AB531A6155669A')
  })

  it('同一 5 分钟窗口内 token 不变，跨窗口变化', async () => {
    const a = await generateSecMsGec(Date.UTC(2026, 7, 9, 10, 4, 59, 999))
    const b = await generateSecMsGec(Date.UTC(2026, 7, 9, 10, 0, 0))
    const c = await generateSecMsGec(Date.UTC(2026, 7, 9, 10, 5, 1))
    expect(a).toBe(b)
    expect(c).not.toBe(b)
  })
})

describe('rateToPercent', () => {
  it('语速映射并夹取到 -50% ~ +100%', () => {
    expect(rateToPercent(1)).toBe('0%')
    expect(rateToPercent(0.75)).toBe('-25%')
    expect(rateToPercent(1.5)).toBe('+50%')
    expect(rateToPercent(2)).toBe('+100%')
    expect(rateToPercent(3)).toBe('+100%')
    expect(rateToPercent(0.1)).toBe('-50%')
    expect(rateToPercent(0.5)).toBe('-50%')
  })
})

describe('文本清洗', () => {
  it('移除不兼容控制字符（0-8 / 11-12 / 14-31 → 空格），保留换行制表符', () => {
    expect(removeIncompatibleCharacters('a\u000bb\u0007c')).toBe('a b c')
    expect(removeIncompatibleCharacters('正常文本\n\t')).toBe('正常文本\n\t')
  })

  it('XML 转义 & < >', () => {
    expect(escapeXml('a & b < c > d')).toBe('a &amp; b &lt; c &gt; d')
  })
})

describe('splitTextByByteLength', () => {
  it('短文本不切分', () => {
    expect(splitTextByByteLength('短文本')).toEqual(['短文本'])
  })

  it('长中文按字节边界切分且不破坏 UTF-8，重拼不变', () => {
    const long = '中'.repeat(1500) // 4500 bytes > 4096
    const parts = splitTextByByteLength(long)
    expect(parts.length).toBeGreaterThan(1)
    for (const p of parts) {
      expect(new TextEncoder().encode(p).length).toBeLessThanOrEqual(4096)
    }
    expect(parts.join('')).toBe(long)
  })

  it('优先在空格处切分', () => {
    const text = ('word '.repeat(900) + 'x'.repeat(300))
    const parts = splitTextByByteLength(text)
    expect(parts.length).toBeGreaterThan(1)
    expect(parts.every(p => !p.startsWith(' ') && !p.endsWith(' '))).toBe(true)
  })
})

describe('SSML / 消息帧', () => {
  it('speech.config 帧包含输出格式与时间戳', () => {
    const msg = buildSpeechConfigMessage(new Date(Date.UTC(2026, 7, 9, 10, 0, 0)))
    expect(msg).toContain('Path:speech.config')
    expect(msg).toContain('audio-24khz-48kbitrate-mono-mp3')
    expect(msg).toContain('GMT+0000')
  })

  it('SSML 帧包含语音、语速与转义文本', () => {
    const msg = buildSsmlRequest('a & b', 'zh-CN-XiaoxiaoNeural', '+50%', new Date(Date.UTC(2026, 7, 9, 10, 0, 0)))
    expect(msg).toContain('Path:ssml')
    expect(msg).toContain("voice name='zh-CN-XiaoxiaoNeural'")
    expect(msg).toContain("rate='+50%'")
    expect(msg).toContain('a &amp; b')
    expect(msg.endsWith('</speak>')).toBe(true)
    expect(msg).toContain('Z\r\nPath:ssml')
  })

  it('构造带鉴权参数的 WS URL', () => {
    const url = buildEdgeWsUrl('abc123', 'TOKEN', '1-143.0.3650.75')
    expect(url).toBe(
      'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1'
      + '?TrustedClientToken=6A5AA1D4EAFF4E9FB37E23D68491D6F4'
      + '&Sec-MS-GEC=TOKEN&Sec-MS-GEC-Version=1-143.0.3650.75&ConnectionId=abc123',
    )
  })

  it('edgeDateString 符合 Edge 服务格式', () => {
    const s = edgeDateString(new Date(Date.UTC(2026, 7, 9, 10, 0, 0)))
    expect(/^[A-Z][a-z]{2} [A-Z][a-z]{2} \d{2} \d{4} \d{2}:\d{2}:\d{2} GMT\+0000 \(Coordinated Universal Time\)$/.test(s)).toBe(true)
  })
})

describe('帧解析', () => {
  it('解析文本帧 Path', () => {
    expect(parseTextFrame('Path:turn.end\r\n\r\n{}').path).toBe('turn.end')
    expect(parseTextFrame('X-Timestamp:x\r\nPath:response\r\n\r\n').path).toBe('response')
  })

  it('解析二进制音频帧', () => {
    // 线上格式：2 字节大端 header 长度（已包含末尾 \r\n\r\n）+ header + MP3，body 紧跟 header 之后
    const header = 'Path:audio\r\nContent-Type:audio/mpeg\r\n\r\n'
    const mp3 = new Uint8Array([0xff, 0xfb, 0x90, 0x00])
    const headerLen = new TextEncoder().encode(header).length
    const buf = new Uint8Array(2 + headerLen + mp3.length)
    new DataView(buf.buffer).setUint16(0, headerLen)
    buf.set(new TextEncoder().encode(header), 2)
    buf.set(mp3, 2 + headerLen)
    const frame = parseAudioFrame(buf.buffer.slice(0))
    expect(frame?.path).toBe('audio')
    expect(frame?.contentType).toBe('audio/mpeg')
    expect(Array.from(frame?.data ?? [])).toEqual([0xff, 0xfb, 0x90, 0x00])
  })

  it('无音频体（终止帧）返回空 data', () => {
    const header = 'Path:audio\r\n\r\n'
    const headerLen = new TextEncoder().encode(header).length
    const buf = new Uint8Array(2 + headerLen)
    new DataView(buf.buffer).setUint16(0, headerLen)
    buf.set(new TextEncoder().encode(header), 2)
    const frame = parseAudioFrame(buf.buffer.slice(0))
    expect(frame?.data.length).toBe(0)
  })
})

describe('randomUuid', () => {
  it('返回 32 位无横线 UUID（Edge X-RequestId / ConnectionId 要求）', () => {
    expect(randomUuid()).toMatch(/^[0-9a-f]{32}$/)
    expect(randomUuid().length).toBe(32)
    expect(randomUuid()).not.toContain('-')
    expect(randomUuid()).not.toBe(randomUuid())
  })
})

describe('语音列表', () => {
  it('中文优先、id 唯一、默认语音唯一', () => {
    expect(EDGE_VOICES.some(v => v.id === DEFAULT_EDGE_VOICE)).toBe(true)
    expect(EDGE_VOICES[0].lang.startsWith('zh')).toBe(true)
    expect(new Set(EDGE_VOICES.map(v => v.id)).size).toBe(EDGE_VOICES.length)
    expect(EDGE_VOICES.filter(v => v.default).length).toBe(1)
  })
})

describe('EdgeTtsEngine 桥接取消', () => {
  it('stop() 用 electronAPI.send 通知主进程取消（invoke 无法触达 ipcMain.on）', async () => {
    const sent: Array<{ channel: string, data: unknown }> = []
    let invokeCalled = false
    const api = {
      invoke: (_channel: string, _data: unknown) => {
        invokeCalled = true
        return new Promise(() => { /* 挂起，模拟主进程尚未返回 */ })
      },
      send: (channel: string, data: unknown) => { sent.push({ channel, data }) },
    }
    const prevWindow = (globalThis as any).window
    ;(globalThis as any).window = { electronAPI: api }
    const engine = new EdgeTtsEngine()
    try {
      engine.speak('测试段落')
      await vi.waitFor(() => { expect(invokeCalled).toBe(true) }, { timeout: 2000 })
      engine.stop()
      expect(sent).toHaveLength(1)
      expect(sent[0].channel).toBe('zplayer:tts:abort')
      expect(String(sent[0].data)).toMatch(/^[0-9a-f]{32}$/)
    }
    finally {
      if (prevWindow === undefined) delete (globalThis as any).window
      else (globalThis as any).window = prevWindow
    }
  })
})
