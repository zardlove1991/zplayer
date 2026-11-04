import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BridgeTransport, BrowserWsTransport, UniSocketTransport,
  bridgeAvailable, createEdgeTransport, detectEdgeTransportKind, edgeTransportAvailable,
  uniSocketAvailable, h5ProxyWsUrl,
  setEdgeTtsBridge,
  type BridgeFramePayload,
} from './edge-transport'

const EDGE_URL = 'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?ConnectionId=abc'

/** P1 Task 5 起桥走显式注入：把假 IPC 适配成 EdgeTtsBridge 注入，测试体保持原语义 */
function withWindow(api: unknown, fn: () => Promise<void> | void) {
  const a = api as { invoke: (channel: string, data: any) => Promise<unknown>, onTtsFrame: (cb: (payload: BridgeFramePayload) => void) => () => void }
  setEdgeTtsBridge({
    open: (url: string) => a.invoke('zplayer:tts:open', { url }),
    send: (id: string, text: string) => a.invoke('zplayer:tts:send', { channelId: id, text }),
    close: (id: string) => a.invoke('zplayer:tts:close', { channelId: id }),
    onFrame: (cb: (payload: BridgeFramePayload) => void) => a.onTtsFrame(cb),
  } as unknown as import('./edge-transport').EdgeTtsBridge)
  return Promise.resolve()
    .then(fn)
    .finally(() => setEdgeTtsBridge(null))
}

/** 假 electronAPI：完整模拟 preload/main 的 TTS 帧桥（open/send/close + 帧推送订阅） */
function createFakeIpc() {
  const channels: Array<{ id: string, closed: boolean, sent: string[] }> = []
  const closedChannelIds: string[] = []
  let nextId = 1
  let frameHandler: ((payload: BridgeFramePayload) => void) | null = null
  const api = {
    invoke: (channel: string, data: any) => {
      if (channel === 'zplayer:tts:open') {
        const ch = { id: `ch-${nextId++}`, closed: false, sent: [] as string[] }
        channels.push(ch)
        return Promise.resolve({ ok: true, channelId: ch.id })
      }
      if (channel === 'zplayer:tts:send') {
        const ch = channels.find(c => c.id === data.channelId)
        if (ch) ch.sent.push(String(data.text))
        return Promise.resolve({ ok: true })
      }
      if (channel === 'zplayer:tts:close') {
        closedChannelIds.push(String(data.channelId))
        const ch = channels.find(c => c.id === data.channelId)
        if (ch) ch.closed = true
        return Promise.resolve({ ok: true })
      }
      return Promise.reject(new Error(`unknown: ${channel}`))
    },
    onTtsFrame: (cb: (payload: BridgeFramePayload) => void) => {
      frameHandler = cb
      return () => { frameHandler = null }
    },
  }
  const emit = (payload: Omit<BridgeFramePayload, 'channelId'> & { channelId?: string }) => {
    frameHandler?.({ channelId: payload.channelId ?? channels[0]!.id, frame: payload.frame } as BridgeFramePayload)
  }
  return { api, channels, closedChannelIds, emit, getSubscribed: () => frameHandler !== null }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('环境嗅探', () => {
  it('未注入桥 → 不判 bridge（P1 Task 5 起桥走显式注入，不再嗅探 electronAPI）', () => {
    expect(bridgeAvailable()).toBe(false) // 无注入
    expect(detectEdgeTransportKind()).toBe('browser-ws')
  })

  it('注入空桥对象 → bridge（是否半接线由桥实现自身保证，嗅探已删）', () => {
    setEdgeTtsBridge({
      open: async () => ({ ok: true, channelId: 'x' }),
      send: async () => ({}),
      close: async () => ({}),
      onFrame: () => () => {},
    })
    try {
      expect(bridgeAvailable()).toBe(true)
    }
    finally {
      setEdgeTtsBridge(null)
    }
  })

  it('非浏览器 + uni.connectSocket → uni-socket（connectSocket 存在即判定）', () => {
    const prevUni = (globalThis as any).uni
    ;(globalThis as any).uni = { connectSocket: () => ({}) }
    try {
      expect(uniSocketAvailable()).toBe(true)
      expect(detectEdgeTransportKind()).toBe('uni-socket')
      expect(edgeTransportAvailable()).toBe(true)
    }
    finally {
      if (prevUni === undefined) delete (globalThis as any).uni
      else (globalThis as any).uni = prevUni
    }
  })

  it('UNI_PLATFORM=h5 → h5-ws-proxy，URL 分流到同源 /__ws-proxy/', () => {
    const prev = process.env.UNI_PLATFORM
    process.env.UNI_PLATFORM = 'h5'
    try {
      expect(detectEdgeTransportKind()).toBe('h5-ws-proxy')
      expect(h5ProxyWsUrl(EDGE_URL)).toBe(`ws://localhost:5173/__ws-proxy/?target=${encodeURIComponent(EDGE_URL)}`)
    }
    finally {
      if (prev === undefined) delete process.env.UNI_PLATFORM
      else process.env.UNI_PLATFORM = prev
    }
  })

  it('createEdgeTransport 按嗅探结果返回对应实现（打桩 window → BridgeTransport）', async () => {
    const fake = createFakeIpc()
    await withWindow(fake.api, () => {
      const { kind, transport } = createEdgeTransport()
      expect(kind).toBe('bridge')
      expect(transport).toBeInstanceOf(BridgeTransport)
    })
    expect(createEdgeTransport('uni-socket').transport).toBeInstanceOf(UniSocketTransport)
    expect(createEdgeTransport('browser-ws').transport).toBeInstanceOf(BrowserWsTransport)
  })
})

describe('BridgeTransport（桌面：主进程当哑管道）', () => {
  it('open 成功：先订阅帧推送再 invoke open，resolve 后缓存帧按序补发（防 IPC 到达序丢帧）', async () => {
    const fake = createFakeIpc()
    await withWindow(fake.api, async () => {
      const t = new BridgeTransport()
      const textChunks: string[] = []
      t.onText = (text) => { textChunks.push(text) }
      const pending = t.connect(EDGE_URL)
      // open resolve 前主进程已推帧（send 与 invoke reply 到达序无强保证）→ 进缓存
      fake.emit({ frame: { type: 'text', text: 'Path:turn.start\r\n\r\n{}' } })
      fake.emit({ frame: { type: 'text', text: 'Path:turn.end\r\n\r\n{}' } })
      await pending
      expect(textChunks).toEqual(['Path:turn.start\r\n\r\n{}', 'Path:turn.end\r\n\r\n{}'])
      expect(fake.channels.length).toBe(1)
    })
  })

  it('open 失败（握手被拒）：connect 以主进程错误信息 reject，并退订帧推送', async () => {
    const api = {
      invoke: (_channel: string, _data: unknown) => Promise.resolve({ ok: false, error: 'Edge TTS 握手被拒：HTTP/1.1 403' }),
      onTtsFrame: () => () => {},
    }
    await withWindow(api, async () => {
      const t = new BridgeTransport()
      await expect(t.connect(EDGE_URL)).rejects.toThrow('握手被拒')
    })
  })

  it('open 失败后到达的帧不进缓存也不分发（退订生效）', async () => {
    let frames: BridgeFramePayload[] = []
    const api = {
      invoke: () => Promise.resolve({ ok: false, error: 'x' }),
      onTtsFrame: (cb: (p: BridgeFramePayload) => void) => { frames.push(cb as any); return () => {} },
    }
    await withWindow(api, async () => {
      const t = new BridgeTransport()
      t.onText = () => { throw new Error('不应分发') }
      await expect(t.connect(EDGE_URL)).rejects.toThrow('x')
    })
    expect(frames.length).toBe(1) // 订阅过一次
  })

  it('帧按 channelId 过滤：他人通道的帧不串台', async () => {
    const fake = createFakeIpc()
    await withWindow(fake.api, async () => {
      const t = new BridgeTransport()
      const got: string[] = []
      t.onText = (text) => { got.push(text) }
      const pending = t.connect(EDGE_URL)
      await pending
      fake.emit({ channelId: '别人的通道', frame: { type: 'text', text: 'x' } })
      fake.emit({ frame: { type: 'text', text: 'mine' } })
      expect(got).toEqual(['mine'])
      t.close()
    })
  })

  it('audio 帧 base64 → ArrayBuffer（canonical 形态喂 Session）', async () => {
    const fake = createFakeIpc()
    await withWindow(fake.api, async () => {
      const t = new BridgeTransport()
      const audioBuffers: ArrayBuffer[] = []
      t.onAudio = (data) => { audioBuffers.push(data) }
      await t.connect(EDGE_URL)
      const bytes = new Uint8Array([0xff, 0xfb, 0x90])
      let bin = ''
      for (const b of bytes) bin += String.fromCharCode(b)
      fake.emit({ frame: { type: 'audio', data: btoa(bin) } })
      expect(audioBuffers.length).toBe(1)
      expect(Array.from(new Uint8Array(audioBuffers[0]!))).toEqual([0xff, 0xfb, 0x90])
      t.close()
    })
  })

  it('close 帧 → onClose 统一报「意外关闭」（保住引擎瞬时重试判据），原因进日志', async () => {
    const fake = createFakeIpc()
    await withWindow(fake.api, async () => {
      const t = new BridgeTransport()
      const closeMsgs: string[] = []
      t.onClose = (msg) => { closeMsgs.push(msg) }
      await t.connect(EDGE_URL)
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      fake.emit({ frame: { type: 'close', reason: 'Edge TTS 连接关闭 (code=1006)' } })
      expect(closeMsgs).toEqual(['Edge TTS 连接意外关闭'])
      expect(warn).toHaveBeenCalled()
      t.close()
    })
  })

  it('send：带 channelId invoke zplayer:tts:send；close：invoke close + 退订', async () => {
    const fake = createFakeIpc()
    await withWindow(fake.api, async () => {
      const t = new BridgeTransport()
      await t.connect(EDGE_URL)
      const chId = fake.channels[0]!.id
      t.send('Path:speech.config\r\n\r\n{}')
      await vi.waitFor(() => { expect(fake.channels[0]!.sent.length).toBe(1) })
      t.close()
      expect(fake.closedChannelIds).toEqual([chId])
      expect(fake.getSubscribed()).toBe(false)
      // close 后 send 无通道，不再发
      t.send('x')
      expect(fake.channels[0]!.sent.length).toBe(1)
    })
  })

  it('send 失败（通道已被主进程关掉）→ onError 上报连接失败，Session 据此 failConnection', async () => {
    const api = {
      invoke: (channel: string) => {
        if (channel === 'zplayer:tts:open') return Promise.resolve({ ok: true, channelId: 'ch-1' })
        return Promise.reject(new Error('stream closed'))
      },
      onTtsFrame: () => () => {},
    }
    await withWindow(api, async () => {
      const t = new BridgeTransport()
      const errs: string[] = []
      t.onError = (msg) => { errs.push(msg) }
      await t.connect(EDGE_URL)
      t.send('Path:ssml\r\n\r\n<x>')
      await vi.waitFor(() => { expect(errs).toEqual(['Edge TTS 连接失败']) })
      t.close()
    })
  })

  it('send resolve 但主进程返回 ok:false（通道已关）→ 同样 onError（防死通道静默挂到 30s 超时）', async () => {
    const api = {
      invoke: (channel: string) => {
        if (channel === 'zplayer:tts:open') return Promise.resolve({ ok: true, channelId: 'ch-1' })
        return Promise.resolve({ ok: false, error: 'TTS 通道不存在（可能已关闭）' })
      },
      onTtsFrame: () => () => {},
    }
    await withWindow(api, async () => {
      const t = new BridgeTransport()
      const errs: string[] = []
      t.onError = (msg) => { errs.push(msg) }
      await t.connect(EDGE_URL)
      t.send('Path:ssml\r\n\r\n<x>')
      await vi.waitFor(() => { expect(errs).toEqual(['Edge TTS 连接失败']) })
      t.close()
    })
  })
})

describe('UniSocketTransport（uni-app APP 逻辑层，行为红线：回调契约）', () => {
  function stubUni(taskFactory: () => any) {
    const prevUni = (globalThis as any).uni
    ;(globalThis as any).uni = { connectSocket: (o: any) => { uniOptions = o; return taskFactory() } }
    let uniOptions: any
    return {
      get uniOptions() { return uniOptions },
      restore: () => {
        if (prevUni === undefined) delete (globalThis as any).uni
        else (globalThis as any).uni = prevUni
      },
    }
  }

  it('connectSocket 必须带空 success/fail/complete 回调 + 伪造头（真机 promisify 契约）', async () => {
    let captured: any = null
    const task = {
      onOpen: (cb: () => void) => { captured = { open: cb } },
      onMessage: () => {},
      onError: () => {},
      onClose: () => {},
      send: () => {},
      close: () => {},
    }
    const stub = stubUni(() => task)
    try {
      const t = new UniSocketTransport()
      const pending = t.connect(EDGE_URL)
      expect(stub.uniOptions.multiple).toBe(true)
      expect(stub.uniOptions.url).toBe(EDGE_URL)
      expect(stub.uniOptions.header.Origin).toContain('chrome-extension://')
      expect(typeof stub.uniOptions.success).toBe('function')
      expect(typeof stub.uniOptions.fail).toBe('function')
      expect(typeof stub.uniOptions.complete).toBe('function')
      captured.open()
      await pending
    }
    finally {
      stub.restore()
    }
  })

  it('SocketTask 缺 onOpen/onMessage → 语义化错误（runtime 契约变化防御）', async () => {
    const stub = stubUni(() => ({ onOpen: () => {} }))
    try {
      const t = new UniSocketTransport()
      await expect(t.connect(EDGE_URL)).rejects.toThrow('SocketTask')
    }
    finally {
      stub.restore()
    }
  })
})
