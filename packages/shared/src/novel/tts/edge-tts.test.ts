import { describe, expect, it, vi } from 'vitest'
import {
  generateSecMsGec, rateToPercent, removeIncompatibleCharacters, escapeXml,
  splitTextByByteLength, buildEdgeWsUrl, buildSsmlRequest, buildSpeechConfigMessage,
  parseAudioFrame, parseTextFrame, edgeDateString, randomUuid, EdgeTtsEngine,
  EdgeSynthesisSession, utf8Encode, utf8Decode, edgeVoiceIsFemale,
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

  it('edgeVoiceIsFemale 按内置标签判定（unknown 对话取旁白对立声部用）', () => {
    expect(edgeVoiceIsFemale('zh-CN-XiaoxiaoNeural')).toBe(true)
    expect(edgeVoiceIsFemale('zh-CN-YunxiNeural')).toBe(false)
    expect(edgeVoiceIsFemale('not-exist')).toBe(false)
  })
})

describe('EdgeTtsEngine 多角色音色（分声听书）', () => {
  function withWindow(api: unknown, fn: () => Promise<void> | void) {
    const prevWindow = (globalThis as any).window
    ;(globalThis as any).window = { electronAPI: api }
    return Promise.resolve()
      .then(fn)
      .finally(() => {
        if (prevWindow === undefined) delete (globalThis as any).window
        else (globalThis as any).window = prevWindow
      })
  }

  it('方案开启：段内按说话人切 run 逐帧换声（旁白帧 + 男声对话帧 + 旁白帧）', async () => {
    let captured: { messages: string[] } | null = null
    const api = {
      invoke: (_channel: string, data: unknown) => {
        captured = data as { messages: string[] }
        return new Promise(() => { /* 挂起，只关心发出的帧 */ })
      },
    }
    const engine = new EdgeTtsEngine()
    try {
      await withWindow(api, async () => {
        engine.setSpeakerPlan({
          enabled: true,
          maleVoice: 'zh-CN-YunxiNeural',
          femaleVoice: 'zh-CN-XiaoyiNeural',
          childVoice: 'zh-CN-XiaoyouNeural',
          overrides: {},
        })
        engine.speak('萧炎冷笑道：「三十年河东！」众人骇然。')
        await vi.waitFor(() => { expect(captured).toBeTruthy() }, { timeout: 2000 })
        const ssml = captured!.messages.filter(m => m.includes('Path:ssml'))
        // run 结构：旁白(萧炎冷笑道：) → 对话(unknown+speaker 萧炎 → 男声) → 旁白(众人骇然。)
        expect(ssml.length).toBe(3)
        expect(ssml[0]).toContain(`voice name='${DEFAULT_EDGE_VOICE}'`)
        expect(ssml[1]).toContain("voice name='zh-CN-YunxiNeural'")
        expect(ssml[2]).toContain(`voice name='${DEFAULT_EDGE_VOICE}'`)
        // 三帧在同一个 bridge 请求里（一次 IPC 顺序合成拼接）
        expect(captured!.messages[0]).toContain('Path:speech.config')
      })
    }
    finally {
      engine.destroy()
    }
  })

  it('方案关闭：与单声模式行为一致（全部帧用主语音）', async () => {
    let captured: { messages: string[] } | null = null
    const api = {
      invoke: (_channel: string, data: unknown) => {
        captured = data as { messages: string[] }
        return new Promise(() => { /* 挂起 */ })
      },
    }
    const engine = new EdgeTtsEngine()
    try {
      await withWindow(api, async () => {
        engine.setSpeakerPlan({
          enabled: false,
          maleVoice: 'zh-CN-YunxiNeural',
          femaleVoice: 'zh-CN-XiaoyiNeural',
          childVoice: 'zh-CN-XiaoyouNeural',
          overrides: {},
        })
        engine.speak('萧炎冷笑道：「三十年河东！」')
        await vi.waitFor(() => { expect(captured).toBeTruthy() }, { timeout: 2000 })
        const ssml = captured!.messages.filter(m => m.includes('Path:ssml'))
        expect(ssml.length).toBe(1)
        expect(ssml[0]).toContain(`voice name='${DEFAULT_EDGE_VOICE}'`)
      })
    }
    finally {
      engine.destroy()
    }
  })

  it('方案变更作废旧预取：speak 同段文本重新发起合成', async () => {
    let invokeCount = 0
    const api = {
      invoke: (_channel: string, _data: unknown) => {
        invokeCount++
        return new Promise(() => { /* 挂起，模拟主进程合成中 */ })
      },
    }
    const engine = new EdgeTtsEngine()
    try {
      await withWindow(api, async () => {
        engine.setSpeakerPlan({ enabled: true, maleVoice: 'zh-CN-YunxiNeural', femaleVoice: 'zh-CN-XiaoyiNeural', childVoice: 'zh-CN-XiaoyouNeural', overrides: {} })
        engine.prefetch('段落甲')
        await vi.waitFor(() => { expect(invokeCount).toBe(1) }, { timeout: 2000 })
        engine.setSpeakerPlan({ enabled: false, maleVoice: 'zh-CN-YunxiNeural', femaleVoice: 'zh-CN-XiaoyiNeural', childVoice: 'zh-CN-XiaoyouNeural', overrides: {} })
        engine.speak('段落甲')
        await vi.waitFor(() => { expect(invokeCount).toBe(2) }, { timeout: 2000 })
      })
    }
    finally {
      engine.destroy()
    }
  })

  it('合成失败必须可见：超时重试后 onError 报错，不再静默当「本段读完」跳过', async () => {
    const errors: string[] = []
    let invokeCount = 0
    const api = {
      invoke: (_channel: string, _data: unknown) => {
        invokeCount++
        return Promise.resolve({ ok: false, error: 'Edge TTS 连接超时', retryable: false })
      },
    }
    const engine = new EdgeTtsEngine({ onError: (msg) => { errors.push(msg) } })
    try {
      await withWindow(api, async () => {
        engine.speak('测试段落')
        // 超时/无音频属瞬时错误 → 重试一次（共 2 次 invoke），仍失败则报错
        await vi.waitFor(() => { expect(errors.length).toBeGreaterThan(0) }, { timeout: 3000 })
        expect(invokeCount).toBe(2)
        expect(errors[0]).toContain('超时')
      })
    }
    finally {
      engine.destroy()
    }
  })

  it('bridge 路径预取深度限 1：防播放 + 双预取每段 3 次突发握手触发限流', async () => {
    let invokeCount = 0
    const api = {
      invoke: (_channel: string, _data: unknown) => {
        invokeCount++
        return new Promise(() => { /* 挂起，模拟合成中 */ })
      },
    }
    const engine = new EdgeTtsEngine()
    try {
      await withWindow(api, async () => {
        engine.prefetch('段落甲')
        await vi.waitFor(() => { expect(invokeCount).toBe(1) }, { timeout: 2000 })
        engine.prefetch('段落乙') // bridge 路径已有 1 条在途预取 → 跳过
        await new Promise(r => setTimeout(r, 80))
        expect(invokeCount).toBe(1)
      })
    }
    finally {
      engine.destroy()
    }
  })

  it('端到端（APP/H5 会话路径）：多角色方案下真实发出的 SSML 帧逐帧换声', async () => {    // 无 window（bridge 不可用）+ stub 全局 WebSocket 为 Mock —— 走 ensureSession 常驻会话路径，
    // 与 APP 逻辑层 / H5 dev 的线上路径同构
    MockWebSocket.instances = []
    vi.stubGlobal('WebSocket', MockWebSocket)
    const engine = new EdgeTtsEngine()
    try {
      engine.setSpeakerPlan({
        enabled: true,
        maleVoice: 'zh-CN-YunxiNeural',
        femaleVoice: 'zh-CN-XiaoyiNeural',
        childVoice: 'zh-CN-XiaoyouNeural',
        overrides: {},
      })
      engine.speak('萧炎冷笑道：「三十年河东！」众人骇然。')
      await vi.waitFor(() => { expect(MockWebSocket.instances.length).toBe(1) }, { timeout: 2000 })
      const ws = MockWebSocket.instances[0]!
      ws.open()
      // 第一帧（旁白）发出 → 音频+turn.end 驱动后续两帧
      await vi.waitFor(() => { expect(ws.sent.filter(s => s.includes('Path:ssml')).length).toBe(1) }, { timeout: 2000 })
      ws.emitAudio([1])
      ws.emitTurnEnd()
      await vi.waitFor(() => { expect(ws.sent.filter(s => s.includes('Path:ssml')).length).toBe(2) }, { timeout: 2000 })
      ws.emitAudio([2])
      ws.emitTurnEnd()
      await vi.waitFor(() => { expect(ws.sent.filter(s => s.includes('Path:ssml')).length).toBe(3) }, { timeout: 2000 })
      const voices = ws.sent
        .filter(s => s.includes('Path:ssml'))
        .map(s => /voice name='([^']+)'/.exec(s)?.[1])
      // 旁白(默认主语音) → 对话(unknown+speaker 萧炎 → 男声) → 旁白
      expect(voices).toEqual(['zh-CN-XiaoxiaoNeural', 'zh-CN-YunxiNeural', 'zh-CN-XiaoxiaoNeural'])
      // 顺序喂完音频，请求按序 resolve（多帧拼接不丢帧）
      ws.emitAudio([3])
      ws.emitTurnEnd()
    }
    finally {
      engine.destroy()
      vi.unstubAllGlobals()
    }
  })
})

describe('EdgeTtsEngine 桥接取消', () => {
  it('stop() 用 electronAPI.abortTts 通知主进程取消（2026-09:通用 send 透传已删,走专用桥）', async () => {
    const sent: Array<{ channel: string, data: unknown }> = []
    let invokeCalled = false
    const api = {
      invoke: (_channel: string, _data: unknown) => {
        invokeCalled = true
        return new Promise(() => { /* 挂起，模拟主进程尚未返回 */ })
      },
      abortTts: (requestId: string) => { sent.push({ channel: 'zplayer:tts:abort', data: requestId }) },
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

describe('EdgeTtsEngine 预取', () => {
  function stubHangingBridge() {
    let invokeCount = 0
    const api = {
      invoke: (_channel: string, _data: unknown) => {
        invokeCount++
        return new Promise(() => { /* 挂起，模拟主进程合成中 */ })
      },
      send: () => { /* noop */ },
    }
    return { api, getCount: () => invokeCount }
  }

  function withWindow(api: unknown, fn: () => Promise<void> | void) {
    const prevWindow = (globalThis as any).window
    ;(globalThis as any).window = { electronAPI: api }
    return Promise.resolve()
      .then(fn)
      .finally(() => {
        if (prevWindow === undefined) delete (globalThis as any).window
        else (globalThis as any).window = prevWindow
      })
  }

  it('speak() 命中预取缓存时不再发起新的合成请求（段间零等待的前提）', async () => {
    const { api, getCount } = stubHangingBridge()
    const engine = new EdgeTtsEngine()
    try {
      await withWindow(api, async () => {
        engine.prefetch('段落甲')
        await vi.waitFor(() => { expect(getCount()).toBe(1) }, { timeout: 2000 })
        engine.speak('段落甲') // 命中缓存 → 不发起新合成
        await new Promise(r => setTimeout(r, 50))
        expect(getCount()).toBe(1)
        engine.speak('段落乙') // 未命中 → 现场合成
        await vi.waitFor(() => { expect(getCount()).toBe(2) }, { timeout: 2000 })
      })
    }
    finally {
      engine.destroy()
    }
  })

  it('stop() 作废全部预取：stop 后 speak 同段文本会重新发起合成', async () => {
    const { api, getCount } = stubHangingBridge()
    const engine = new EdgeTtsEngine()
    try {
      await withWindow(api, async () => {
        engine.prefetch('段落甲')
        await vi.waitFor(() => { expect(getCount()).toBe(1) }, { timeout: 2000 })
        engine.stop()
        engine.speak('段落甲')
        await vi.waitFor(() => { expect(getCount()).toBe(2) }, { timeout: 2000 })
      })
    }
    finally {
      engine.destroy()
    }
  })
})

// ── EdgeSynthesisSession：常驻连接 + 排队合成 ──

/** 模拟 WebSocket：记录 send 的帧、测试里手动触发 open/error/消息 */
class MockWebSocket {
  static instances: MockWebSocket[] = []
  onopen: (() => void) | null = null
  onmessage: ((ev: { data: unknown }) => void) | null = null
  onerror: (() => void) | null = null
  onclose: (() => void) | null = null
  binaryType = ''
  sent: string[] = []
  closed = false
  constructor(public url: string) {
    MockWebSocket.instances.push(this)
  }
  send(data: string) { this.sent.push(data) }
  close() { this.closed = true }
  open() { this.onopen?.() }
  fail() { this.onerror?.() }
  emitText(text: string) { this.onmessage?.({ data: text }) }
  emitAudio(payload: number[]) {
    const header = 'Path:audio\r\nContent-Type:audio/mpeg\r\n\r\n'
    const headerBytes = Array.from(header, c => c.charCodeAt(0))
    const frame = new Uint8Array(2 + headerBytes.length + payload.length)
    new DataView(frame.buffer).setUint16(0, headerBytes.length)
    frame.set(headerBytes, 2)
    frame.set(payload, 2 + headerBytes.length)
    this.onmessage?.({ data: frame.buffer })
  }
  emitTurnEnd() { this.emitText('Path:turn.end\r\n\r\n') }
}

const ssmlOf = (t: string) => `Path:ssml\r\n\r\n${t}`

function newSession() {
  MockWebSocket.instances = []
  const session = new EdgeSynthesisSession(url => new MockWebSocket(url) as unknown as WebSocket)
  return session
}

describe('EdgeSynthesisSession（常驻连接）', () => {
  it('同一连接顺序合成多段，段间不重连（段间零握手的核心前提）', async () => {
    const session = newSession()
    const p1 = session.request([ssmlOf('第一段')])
    const p2 = session.request([ssmlOf('第二段')])
    await vi.waitFor(() => expect(MockWebSocket.instances.length).toBe(1))
    const ws = MockWebSocket.instances[0]!
    ws.open()
    expect(ws.sent.some(s => s.includes('Path:speech.config'))).toBe(true)
    expect(ws.sent.filter(s => s.includes('Path:ssml')).length).toBe(1)
    ws.emitAudio([1, 2, 3])
    ws.emitTurnEnd()
    expect(Array.from(await p1)).toEqual([1, 2, 3])
    expect(ws.closed).toBe(false)
    expect(ws.sent.filter(s => s.includes('Path:ssml')).length).toBe(2)
    ws.emitAudio([4, 5])
    ws.emitTurnEnd()
    expect(Array.from(await p2)).toEqual([4, 5])
    expect(MockWebSocket.instances.length).toBe(1)
    session.destroy()
  })

  it('连接失败：当前请求以可重试错误拒绝，下一次请求自动重连', async () => {
    const session = newSession()
    const p1 = session.request([ssmlOf('a')])
    await vi.waitFor(() => expect(MockWebSocket.instances.length).toBe(1))
    MockWebSocket.instances[0]!.fail()
    await expect(p1).rejects.toThrow('连接失败')
    const p2 = session.request([ssmlOf('b')])
    await vi.waitFor(() => expect(MockWebSocket.instances.length).toBe(2))
    const ws2 = MockWebSocket.instances[1]!
    ws2.open()
    ws2.emitAudio([9])
    ws2.emitTurnEnd()
    await expect(p2).resolves.toBeInstanceOf(Uint8Array)
    session.destroy()
  })

  it('priority 请求插到队头，但不打断在途/排队预取（真机教训：清队列会丢掉刚预取的段）', async () => {
    const session = newSession()
    const pa = session.request([ssmlOf('在途段')])
    const pb = session.request([ssmlOf('排队预取')])
    await vi.waitFor(() => expect(MockWebSocket.instances.length).toBe(1))
    const ws = MockWebSocket.instances[0]!
    ws.open()
    // 在途段进行中，priority 请求进来
    ws.emitAudio([1])
    const pc = session.request([ssmlOf('直播段')], true)
    // 在途段不被掐断，正常完成
    ws.emitTurnEnd()
    expect(Array.from(await pa)).toEqual([1])
    expect(ws.closed).toBe(false)
    // priority 排队头：下一个发的是直播段，且复用同一条连接（无重连）
    expect(ws.sent[ws.sent.length - 1]).toContain('直播段')
    ws.emitAudio([2, 3])
    ws.emitTurnEnd()
    expect(Array.from(await pc)).toEqual([2, 3])
    // 排队预取保留，在其后合成
    expect(ws.sent[ws.sent.length - 1]).toContain('排队预取')
    ws.emitAudio([4])
    ws.emitTurnEnd()
    expect(Array.from(await pb)).toEqual([4])
    expect(MockWebSocket.instances.length).toBe(1)
    session.destroy()
  })

  it('超长段落多分片：同一连接 turn.end 后发下一条分片，音频按序拼接', async () => {
    const session = newSession()
    const p = session.request([ssmlOf('分片1'), ssmlOf('分片2')])
    await vi.waitFor(() => expect(MockWebSocket.instances.length).toBe(1))
    const ws = MockWebSocket.instances[0]!
    ws.open()
    expect(ws.sent.filter(s => s.includes('Path:ssml')).length).toBe(1)
    ws.emitAudio([1])
    ws.emitTurnEnd()
    expect(ws.sent.filter(s => s.includes('Path:ssml')).length).toBe(2)
    ws.emitAudio([2])
    ws.emitTurnEnd()
    expect(Array.from(await p)).toEqual([1, 2])
    session.destroy()
  })
})

describe('APP 逻辑层降级（无 TextEncoder/TextDecoder/WebCrypto）', () => {
  // 安卓 APP-VUE 逻辑层是独立 V8 isolate，没有浏览器 Web API（2026-09-06 安卓听书
  // "TextEncoder is not defined" 的根因）。这组用例把三个全局 stub 掉，锁死手写
  // UTF-8 + @noble SHA-256 降级路径与原生路径产出一致。
  function stubAppLikeGlobals() {
    vi.stubGlobal('TextEncoder', undefined)
    vi.stubGlobal('TextDecoder', undefined)
    vi.stubGlobal('crypto', undefined)
  }

  it('generateSecMsGec 降级路径产出与原生同向量', async () => {
    stubAppLikeGlobals()
    try {
      const token = await generateSecMsGec(Date.UTC(2026, 7, 9, 10, 0, 0))
      expect(token).toBe('148B697B0D0DBA600028BC93A7631CD1C9668D23D63A39EF49AB531A6155669A')
    }
    finally {
      vi.unstubAllGlobals()
    }
  })

  it('utf8Encode/utf8Decode 手写实现与原生互转一致（含代理对）', () => {
    const text = '中文 abc 🙂 换行\n制表\t'
    const native = new TextEncoder().encode(text)
    stubAppLikeGlobals()
    try {
      const fallback = utf8Encode(text)
      expect(Array.from(fallback)).toEqual(Array.from(native))
      expect(utf8Decode(fallback)).toBe(text)
    }
    finally {
      vi.unstubAllGlobals()
    }
  })

  it('splitTextByByteLength 降级路径长中文切分不破坏 UTF-8 且重拼一致', () => {
    stubAppLikeGlobals()
    try {
      const long = '中'.repeat(1500) // 4500 bytes > 4096，走切分 + 手写 utf8Decode 路径
      const parts = splitTextByByteLength(long)
      expect(parts.length).toBeGreaterThan(1)
      expect(parts.join('')).toBe(long)
    }
    finally {
      vi.unstubAllGlobals()
    }
  })

  it('parseAudioFrame 降级路径解出 header 与音频体', () => {
    stubAppLikeGlobals()
    try {
      const header = 'Path:audio\r\nContent-Type:audio/mpeg\r\n\r\n'
      // 无 TextEncoder，手写 ASCII 编码构造帧
      const headerBytes = new Uint8Array(Array.from(header, c => c.charCodeAt(0)))
      const mp3 = new Uint8Array([0xff, 0xfb, 0x90, 0x00])
      const buf = new Uint8Array(2 + headerBytes.length + mp3.length)
      new DataView(buf.buffer).setUint16(0, headerBytes.length)
      buf.set(headerBytes, 2)
      buf.set(mp3, 2 + headerBytes.length)
      const frame = parseAudioFrame(buf.buffer.slice(0))
      expect(frame?.path).toBe('audio')
      expect(frame?.contentType).toBe('audio/mpeg')
      expect(Array.from(frame?.data ?? [])).toEqual([0xff, 0xfb, 0x90, 0x00])
    }
    finally {
      vi.unstubAllGlobals()
    }
  })
})
