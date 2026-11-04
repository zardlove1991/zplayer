import { afterEach, describe, expect, it, vi } from 'vitest'
import { bridgeAvailable, detectEdgeTransportKind, setEdgeTtsBridge } from './edge-transport'
import type { EdgeTtsBridge } from './edge-transport'

afterEach(() => setEdgeTtsBridge(null))

describe('Edge TTS 显式桥注入（P1 Task 5）', () => {
  it('注入后 bridgeAvailable 为 true 且 kind=bridge', () => {
    const bridge: EdgeTtsBridge = {
      open: vi.fn(async () => ({ ok: true, channelId: 'test-channel' })),
      send: vi.fn(async () => ({ ok: true })),
      close: vi.fn(async () => ({ ok: true })),
      onFrame: vi.fn(() => vi.fn()),
    }
    setEdgeTtsBridge(bridge)
    expect(bridgeAvailable()).toBe(true)
    expect(detectEdgeTransportKind()).toBe('bridge')
  })

  it('未注入时 bridgeAvailable 为 false（不再嗅探 electronAPI）', () => {
    setEdgeTtsBridge(null)
    expect(bridgeAvailable()).toBe(false)
  })
})
