// useChannelProbe 编排单测（批次 F 审查 #6 回归）：in-flight 短路 + TTL 过滤 + 批量跳过。
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { setChannelProbeTransport } from '../../channel-probe'
import type { ChannelProbeTransport } from '../../channel-probe'
import { useChannelProbe } from '../useChannelProbe'
import type { Channel } from '../../types'

function ch(id: string, url: string): Channel {
  return { id, name: id, group: 'g', routes: [{ url }], iptvSourceId: 'src1' }
}

/** 慢 transport：每次 fetch 挂 30ms，计数网络命中次数（清单回 media，分片回 206+128KB）。 */
function slowTransport() {
  let hits = 0
  const transport: ChannelProbeTransport = {
    async fetch(url) {
      hits++
      await new Promise(r => setTimeout(r, 30))
      if (/\.m3u8/.test(url)) {
        return {
          status: 200,
          body: '#EXTM3U\nseg1.ts\n',
          contentType: 'application/vnd.apple.mpegurl',
          finalUrl: url,
          bytesRead: 0,
          elapsedMs: 10,
        }
      }
      return { status: 206, body: '', finalUrl: url, bytesRead: 128 * 1024, elapsedMs: 100 }
    },
  }
  return { transport, hits: () => hits }
}

beforeEach(() => {
  setActivePinia(createPinia())
})

afterEach(() => {
  // 还原为「未注入」态（module-level 单例，污染会波及本文件后续用例）
  setChannelProbeTransport(null as unknown as ChannelProbeTransport)
})

describe('useChannelProbe', () => {
  it('probeOne 落结果；in-flight 短路：第二并发调用不打网络（审查 #6）', async () => {
    const { transport, hits } = slowTransport()
    setChannelProbeTransport(transport)
    const { probeOne } = useChannelProbe()
    const c = ch('c1', 'https://a/x.m3u8')

    const p1 = probeOne(c)
    const p2 = probeOne(c) // 在途：应短路（async 包装，await 后是 undefined 且不打网络）
    expect(await p2).toBeUndefined()
    const r1 = await p1
    expect(r1?.status).toBe('ok')
    // 清单 1 + 分片可达性 1 + 吞吐采样 1 = 3 次网络（无重复轮）
    expect(hits()).toBe(3)
  })

  it('probeMany 默认跳过新鲜结论与在途频道；都新鲜时零网络', async () => {
    const { transport, hits } = slowTransport()
    setChannelProbeTransport(transport)
    const { probeMany, probeOne } = useChannelProbe()
    const c1 = ch('c1', 'https://a/1.m3u8')
    const c2 = ch('c2', 'https://a/2.m3u8')

    // c1 在途单测 → probeMany 只该挑 c2（在途短路，不打双份）
    const inFlight = probeOne(c1)
    await probeMany([c1, c2])
    await inFlight
    const afterFirst = hits()
    expect(afterFirst).toBe(6) // c1、c2 各 3 次，无重复

    // 两台都有新鲜结论（TTL 30min）→ 再跑一轮零网络
    await probeMany([c1, c2])
    expect(hits()).toBe(afterFirst)
  })

  it('transport 未注入：probeOne/probeMany 直接返回不打网络', async () => {
    const { probeOne, probeMany } = useChannelProbe()
    expect(await probeOne(ch('c1', 'https://a/1.m3u8'))).toBeUndefined()
    await probeMany([ch('c1', 'https://a/1.m3u8')])
  })
})
