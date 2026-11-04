import { describe, expect, it, vi } from 'vitest'
import {
  generateSecMsGec, rateToPercent, removeIncompatibleCharacters, escapeXml,
  splitTextByByteLength, buildEdgeWsUrl, buildSsmlRequest, buildSpeechConfigMessage,
  parseAudioFrame, parseTextFrame, edgeDateString, randomUuid, EdgeTtsEngine,
  utf8Encode, utf8Decode, edgeVoiceIsFemale,
  EDGE_VOICES, DEFAULT_EDGE_VOICE,
} from './edge-tts-engine'
import { EdgeSynthesisSession } from './edge-session'
import { setEdgeTtsBridge } from './edge-transport'
import type { EdgeTransport } from './edge-transport'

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

// ── 测试桩 ──

/** 桌面 FakeBridge：模拟 preload/main 的 TTS 帧桥（zplayer:tts:open/send/close + zplayer:tts:frame 推送），
 *  形态与 main.js/preload.cjs 真实接线一致，零真实网络 */
function createFakeBridge(opts: { openError?: string } = {}) {
  const channels: Array<{ id: string, sent: string[], closed: boolean }> = []
  const opens: string[] = []
  const closes: string[] = []
  let nextId = 1
  let frameHandler: ((payload: { channelId: string, frame: unknown }) => void) | null = null
  const api = {
    invoke: (channel: string, data: any) => {
      if (channel === 'zplayer:tts:open') {
        opens.push(String(data.url))
        if (opts.openError) return Promise.resolve({ ok: false, error: opts.openError })
        const ch = { id: `ch-${nextId++}`, sent: [] as string[], closed: false }
        channels.push(ch)
        return Promise.resolve({ ok: true, channelId: ch.id })
      }
      if (channel === 'zplayer:tts:send') {
        const ch = channels.find(c => c.id === data.channelId)
        if (ch) ch.sent.push(String(data.text))
        return Promise.resolve({ ok: true })
      }
      if (channel === 'zplayer:tts:close') {
        closes.push(String(data.channelId))
        const ch = channels.find(c => c.id === data.channelId)
        if (ch) ch.closed = true
        return Promise.resolve({ ok: true })
      }
      return Promise.reject(new Error(`fake bridge: unknown channel ${channel}`))
    },
    onTtsFrame: (cb: (payload: { channelId: string, frame: unknown }) => void) => {
      frameHandler = cb
      return () => { frameHandler = null }
    },
  }
  const ssmlCount = (chIdx = 0) => channels[chIdx]!.sent.filter(s => s.includes('Path:ssml')).length
  const ssmlVoices = (chIdx = 0) => channels[chIdx]!.sent
    .filter(s => s.includes('Path:ssml'))
    .map(s => /voice name='([^']+)'/.exec(s)?.[1])
  const emitText = (text: string, chIdx = 0) => frameHandler?.({ channelId: channels[chIdx]!.id, frame: { type: 'text', text } })
  const emitAudio = (payload: number[], chIdx = 0) => {
    // 与主进程形态一致：audio 载荷 = Edge 二进制帧（2 字节 header 长度 + header + mp3）的 base64
    const header = 'Path:audio\r\nContent-Type:audio/mpeg\r\n\r\n'
    const headerBytes = Array.from(header, c => c.charCodeAt(0))
    const frame = new Uint8Array(2 + headerBytes.length + payload.length)
    new DataView(frame.buffer).setUint16(0, headerBytes.length)
    frame.set(headerBytes, 2)
    frame.set(payload, 2 + headerBytes.length)
    let bin = ''
    for (const b of frame) bin += String.fromCharCode(b)
    frameHandler?.({ channelId: channels[chIdx]!.id, frame: { type: 'audio', data: btoa(bin) } })
  }
  const emitTurnEnd = (chIdx = 0) => emitText('Path:turn.end\r\n\r\n', chIdx)
  return { api, channels, opens, closes, ssmlCount, ssmlVoices, emitText, emitAudio, emitTurnEnd }
}

/** P1 Task 5 起桥走显式注入：把假 IPC 适配成 EdgeTtsBridge 注入，测试体保持原语义 */
function withWindow(api: unknown, fn: () => Promise<void> | void) {
  const a = api as { invoke: (channel: string, data: any) => Promise<unknown>, onTtsFrame: (cb: (payload: import('./edge-transport').BridgeFramePayload) => void) => () => void }
  setEdgeTtsBridge({
    open: (url: string) => a.invoke('zplayer:tts:open', { url }),
    send: (id: string, text: string) => a.invoke('zplayer:tts:send', { channelId: id, text }),
    close: (id: string) => a.invoke('zplayer:tts:close', { channelId: id }),
    onFrame: (cb: (payload: import('./edge-transport').BridgeFramePayload) => void) => a.onTtsFrame(cb),
  } as unknown as import('./edge-transport').EdgeTtsBridge)
  return Promise.resolve()
    .then(fn)
    .finally(() => setEdgeTtsBridge(null))
}

// ── EdgeTtsEngine：桌面 = Session + BridgeTransport（常驻通道，三端同款会话） ──

describe('EdgeTtsEngine 多角色音色（分声听书，桌面桥路径）', () => {
  it('方案开启：段内按说话人切 run 逐帧换声（旁白帧 + 男声对话帧 + 旁白帧）', async () => {
    const bridge = createFakeBridge()
    const engine = new EdgeTtsEngine()
    try {
      await withWindow(bridge.api, async () => {
        engine.setSpeakerPlan({
          enabled: true,
          maleVoice: 'zh-CN-YunxiNeural',
          femaleVoice: 'zh-CN-XiaoyiNeural',
          childVoice: 'zh-CN-XiaoyouNeural',
          overrides: {},
        })
        engine.speak('萧炎冷笑道：「三十年河东！」众人骇然。')
        await vi.waitFor(() => { expect(bridge.ssmlCount()).toBe(1) }, { timeout: 2000 })
        bridge.emitAudio([1])
        bridge.emitTurnEnd()
        await vi.waitFor(() => { expect(bridge.ssmlCount()).toBe(2) }, { timeout: 2000 })
        bridge.emitAudio([2])
        bridge.emitTurnEnd()
        await vi.waitFor(() => { expect(bridge.ssmlCount()).toBe(3) }, { timeout: 2000 })
        // run 结构：旁白(萧炎冷笑道：) → 对话(unknown+speaker 萧炎 → 男声) → 旁白(众人骇然。)
        expect(bridge.ssmlVoices()).toEqual([
          DEFAULT_EDGE_VOICE,
          'zh-CN-YunxiNeural',
          DEFAULT_EDGE_VOICE,
        ])
        // 首帧是 speech.config，全部帧走同一条常驻通道（一次 IPC open，无二次握手）
        expect(bridge.channels[0]!.sent[0]).toContain('Path:speech.config')
        expect(bridge.opens.length).toBe(1)
      })
    }
    finally {
      engine.destroy()
    }
  })

  it('方案关闭：与单声模式行为一致（全部帧用主语音）', async () => {
    const bridge = createFakeBridge()
    const engine = new EdgeTtsEngine()
    try {
      await withWindow(bridge.api, async () => {
        engine.setSpeakerPlan({
          enabled: false,
          maleVoice: 'zh-CN-YunxiNeural',
          femaleVoice: 'zh-CN-XiaoyiNeural',
          childVoice: 'zh-CN-XiaoyouNeural',
          overrides: {},
        })
        engine.speak('萧炎冷笑道：「三十年河东！」')
        await vi.waitFor(() => { expect(bridge.ssmlCount()).toBe(1) }, { timeout: 2000 })
        expect(bridge.ssmlVoices()).toEqual([DEFAULT_EDGE_VOICE])
      })
    }
    finally {
      engine.destroy()
    }
  })

  it('方案变更作废旧预取：speak 同段文本在同一条常驻通道上重新发起合成', async () => {
    const bridge = createFakeBridge()
    const engine = new EdgeTtsEngine()
    try {
      await withWindow(bridge.api, async () => {
        engine.setSpeakerPlan({ enabled: true, maleVoice: 'zh-CN-YunxiNeural', femaleVoice: 'zh-CN-XiaoyiNeural', childVoice: 'zh-CN-XiaoyouNeural', overrides: {} })
        engine.prefetch('段落甲')
        await vi.waitFor(() => { expect(bridge.ssmlCount()).toBe(1) }, { timeout: 2000 })
        engine.setSpeakerPlan({ enabled: false, maleVoice: 'zh-CN-YunxiNeural', femaleVoice: 'zh-CN-XiaoyiNeural', childVoice: 'zh-CN-XiaoyouNeural', overrides: {} })
        engine.speak('段落甲')
        // 在途预取完成后，新方案的重合成请求（priority 队头）在同一条通道上发出
        bridge.emitAudio([1])
        bridge.emitTurnEnd()
        await vi.waitFor(() => { expect(bridge.ssmlCount()).toBe(2) }, { timeout: 2000 })
        expect(bridge.opens.length).toBe(1) // 会话复用：无第二次握手
      })
    }
    finally {
      engine.destroy()
    }
  })

  it('桌面判定走 Session + BridgeTransport：open 失败按瞬时错误重试一次后 onError 报错', async () => {
    const bridge = createFakeBridge({ openError: 'Edge TTS 连接超时' })
    const errors: string[] = []
    const engine = new EdgeTtsEngine({ onError: (msg) => { errors.push(msg) } })
    try {
      await withWindow(bridge.api, async () => {
        engine.speak('测试段落')
        // 连接失败属瞬时错误 → 用新 token 重连重试一次（共 2 次 open），仍失败则报错
        await vi.waitFor(() => { expect(errors.length).toBeGreaterThan(0) }, { timeout: 3000 })
        expect(bridge.opens.length).toBe(2)
        expect(errors[0]).toContain('超时')
      })
    }
    finally {
      engine.destroy()
    }
  })

  it('桌面预取随会话复用：不再有「每预取一次 TLS 握手」的深度限 1（2026-10 会话化的刻意改进）', async () => {
    const bridge = createFakeBridge()
    const engine = new EdgeTtsEngine()
    try {
      await withWindow(bridge.api, async () => {
        engine.prefetch('段落甲')
        await vi.waitFor(() => { expect(bridge.ssmlCount()).toBe(1) }, { timeout: 2000 })
        engine.prefetch('段落乙') // 排进常驻会话队列（不再被 bridge 特例跳过）
        await new Promise(r => setTimeout(r, 80))
        expect(bridge.ssmlCount()).toBe(1) // 顺序合成：在途段完成前不发送
        bridge.emitAudio([1])
        bridge.emitTurnEnd()
        await vi.waitFor(() => { expect(bridge.ssmlCount()).toBe(2) }, { timeout: 2000 })
        expect(bridge.opens.length).toBe(1) // 两条预取共用一条连接，零额外握手
      })
    }
    finally {
      engine.destroy()
    }
  })

  it('stop() 关闭主进程通道（session.reset → transport.close → zplayer:tts:close）', async () => {
    const bridge = createFakeBridge()
    const engine = new EdgeTtsEngine()
    try {
      await withWindow(bridge.api, async () => {
        engine.speak('测试段落')
        await vi.waitFor(() => { expect(bridge.opens.length).toBe(1) }, { timeout: 2000 })
        engine.stop()
        expect(bridge.closes).toEqual([bridge.channels[0]!.id])
      })
    }
    finally {
      engine.destroy()
    }
  })
})

describe('EdgeTtsEngine 预取（桌面桥路径）', () => {
  it('speak() 命中预取缓存时不再发起新的合成请求（段间零等待的前提）', async () => {
    const bridge = createFakeBridge()
    const engine = new EdgeTtsEngine()
    try {
      await withWindow(bridge.api, async () => {
        engine.prefetch('段落甲')
        await vi.waitFor(() => { expect(bridge.ssmlCount()).toBe(1) }, { timeout: 2000 })
        engine.speak('段落甲') // 命中缓存 → 不发起新合成
        await new Promise(r => setTimeout(r, 50))
        expect(bridge.ssmlCount()).toBe(1)
        engine.speak('段落乙') // 未命中 → priority 插队
        bridge.emitAudio([1])
        bridge.emitTurnEnd()
        await vi.waitFor(() => { expect(bridge.ssmlCount()).toBe(2) }, { timeout: 2000 })
        expect(bridge.channels[0]!.sent[bridge.channels[0]!.sent.length - 1]).toContain('段落乙')
      })
    }
    finally {
      engine.destroy()
    }
  })

  it('stop() 作废全部预取：stop 后 speak 同段文本会重新发起合成', async () => {
    const bridge = createFakeBridge()
    const engine = new EdgeTtsEngine()
    try {
      await withWindow(bridge.api, async () => {
        engine.prefetch('段落甲')
        await vi.waitFor(() => { expect(bridge.ssmlCount()).toBe(1) }, { timeout: 2000 })
        engine.stop()
        engine.speak('段落甲')
        await vi.waitFor(() => { expect(bridge.opens.length).toBe(2) }, { timeout: 2000 })
        await vi.waitFor(() => { expect(bridge.ssmlCount(1)).toBe(1) }, { timeout: 2000 })
      })
    }
    finally {
      engine.destroy()
    }
  })
})

describe('EdgeTtsEngine 端到端（APP/H5 会话路径）', () => {
  it('多角色方案下真实发出的 SSML 帧逐帧换声', async () => {
    // 无 window（bridge 不可用）+ stub 全局 WebSocket 为 Mock —— 走 BrowserWsTransport +
    // ensureSession 常驻会话路径，与 APP 逻辑层 / H5 dev 的线上路径同构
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

// ── EdgeSynthesisSession：常驻连接 + 排队合成 ──

/** 模拟 EdgeTransport / 原始 WebSocket 双形态桩：
 *  - Session 直连路径（newSession 工厂）：Session 给 onText/onAudio 赋值、调 connect() → open() resolve
 *  - 浏览器路径（BrowserWsTransport 把它当 raw WebSocket new 出来）：transport 给 onopen/onmessage
 *    赋值，open() 触发 onopen —— 构造期即登记实例，与旧 MockWebSocket 行为一致 */
class MockWebSocket implements EdgeTransport {
  static instances: MockWebSocket[] = []
  onText: ((text: string) => void) | null = null
  onAudio: ((data: ArrayBuffer) => void) | null = null
  onError: ((message: string) => void) | null = null
  onClose: ((message: string) => void) | null = null
  // raw WebSocket 形态（BrowserWsTransport 赋值）
  onopen: (() => void) | null = null
  onmessage: ((ev: { data: unknown }) => void) | null = null
  onerror: (() => void) | null = null
  onclose: (() => void) | null = null
  binaryType = ''
  sent: string[] = []
  closed = false
  private resolveConnect: (() => void) | null = null
  private rejectConnect: ((err: Error) => void) | null = null

  constructor(public url = '') {
    MockWebSocket.instances.push(this)
  }

  connect(_url: string): Promise<void> {
    return new Promise((resolve, reject) => {
      this.resolveConnect = resolve
      this.rejectConnect = reject
    })
  }

  send(data: string) { this.sent.push(data) }
  close() { this.closed = true }
  open() {
    if (this.resolveConnect) this.resolveConnect()
    else this.onopen?.()
  }
  fail() {
    const msg = 'Edge TTS 连接失败（源站限流时请稍后再试）'
    this.onError?.(msg)
    this.onerror?.()
    this.rejectConnect?.(new Error(msg))
  }
  emitText(text: string) {
    if (this.onText) this.onText(text)
    else this.onmessage?.({ data: text })
  }
  emitAudio(payload: number[]) {
    const header = 'Path:audio\r\nContent-Type:audio/mpeg\r\n\r\n'
    const headerBytes = Array.from(header, c => c.charCodeAt(0))
    const frame = new Uint8Array(2 + headerBytes.length + payload.length)
    new DataView(frame.buffer).setUint16(0, headerBytes.length)
    frame.set(headerBytes, 2)
    frame.set(payload, 2 + headerBytes.length)
    if (this.onAudio) this.onAudio(frame.buffer)
    else this.onmessage?.({ data: frame.buffer })
  }
  emitTurnEnd() { this.emitText('Path:turn.end\r\n\r\n') }
}

const ssmlOf = (t: string) => `Path:ssml\r\n\r\n${t}`

function newSession() {
  MockWebSocket.instances = []
  const session = new EdgeSynthesisSession(() => ({ transport: new MockWebSocket(), kind: 'mock' }))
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
    await vi.waitFor(() => expect(ws.sent.some(s => s.includes('Path:speech.config'))).toBe(true))
    await vi.waitFor(() => expect(ws.sent.filter(s => s.includes('Path:ssml')).length).toBe(1))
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
    await vi.waitFor(() => expect(ws2.sent.filter(s => s.includes('Path:ssml')).length).toBe(1))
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
    await vi.waitFor(() => expect(ws.sent.filter(s => s.includes('Path:ssml')).length).toBe(1))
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
    await vi.waitFor(() => expect(ws.sent.filter(s => s.includes('Path:ssml')).length).toBe(1))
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
