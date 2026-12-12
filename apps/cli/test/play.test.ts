import { describe, expect, it } from 'vitest'
import type { Site } from '@zplayer/shared/cli-kit'
import { createResolveBridge, resolveEpisodeMedia, type PlayContext } from '../src/play/resolve-bridge'

const site: Site = { id: 's1', name: '测试源', url: 'https://a.example/vod', type: 't1', enabled: true }

describe('resolve-bridge（Node 解析链）', () => {
  it('直链 m3u8 直接返回，不经播放页解析（与 probePlay 同口径）', async () => {
    const ctx: PlayContext = {
      site,
      videoId: 'v1',
      flagIndex: 0,
      playFlags: ['L1'],
      playUrls: [['第1集$https://cdn.example/a.m3u8', '第2集$https://cdn.example/b.m3u8']],
    }
    const first = await resolveEpisodeMedia(ctx, 0)
    const second = await resolveEpisodeMedia(ctx, 1)
    expect(first?.url).toBe('https://cdn.example/a.m3u8')
    expect(second?.url).toBe('https://cdn.example/b.m3u8')
  })

  it('无对应线路/集号返回 null，不抛错', async () => {
    const ctx: PlayContext = { site, videoId: 'v1', flagIndex: 0, playFlags: ['L1'], playUrls: [[]] }
    expect(await resolveEpisodeMedia(ctx, 3)).toBeNull()
  })

  it('桥按 shareId 解析并回传；未注册的 shareId 回语义化错误', async () => {
    const ctx: PlayContext = {
      site,
      videoId: 'v1',
      flagIndex: 0,
      playFlags: ['L1'],
      playUrls: [['第1集$https://cdn.example/a.m3u8']],
    }
    const bridge = createResolveBridge()
    bridge.register('share-1', ctx)
    const results: Array<{ reqId: string, result: { url?: string, error?: string } }> = []
    await bridge.requestResolve({ reqId: 'r1', shareId: 'share-1', epIndex: 0 }, (reqId, result) => results.push({ reqId, result }))
    expect(results[0]).toEqual({ reqId: 'r1', result: { url: 'https://cdn.example/a.m3u8' } })

    await bridge.requestResolve({ reqId: 'r2', shareId: 'missing', epIndex: 0 }, (reqId, result) => results.push({ reqId, result }))
    expect(results[1].result.error).toContain('上下文已失效')
    bridge.unregister('share-1')
  })
})
