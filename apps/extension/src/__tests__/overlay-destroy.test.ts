// @vitest-environment happy-dom
// overlay 生命周期测试：mountTakeoverOverlay 的 onDestroyed 语义——
// 用户点 ✕ 关闭（handle.destroy()）必须通知调用方（content script 清 overlayHandle），
// 重复 destroy 幂等（destroyed 标记已拦截，回调只发一次）。
// hls.js / dplayer mock 掉：本测试不触发播放路径（port 不发 done），只走 mount/destroy。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Recognition } from '../recognition'

vi.mock('hls.js', () => ({
  default: class MockHls {
    static isSupported() { return true }
    static Events = { MANIFEST_PARSED: 'manifest-parsed', ERROR: 'error' }
    destroy() {}
    loadSource() {}
    attachMedia() {}
    on() {}
  },
}))
vi.mock('dplayer', () => ({
  default: class MockDPlayer {
    video = document.createElement('video')
    destroy() {}
  },
}))

import { mountTakeoverOverlay } from '../content/overlay'

const REC: Recognition = { title: '测试剧', season: 1, episode: 2, confidence: 'high' }

function stubChrome() {
  const port = {
    name: 'takeover',
    onMessage: { addListener: () => {} },
    onDisconnect: { addListener: () => {} },
    postMessage: () => {},
    disconnect: () => {},
  }
  ;(globalThis as any).chrome = {
    runtime: { connect: () => port },
    storage: { local: { get: async () => ({}) } },
  }
}

describe('mountTakeoverOverlay onDestroyed', () => {
  beforeEach(() => {
    stubChrome()
    document.getElementById('zplayer-ext-overlay-host')?.remove()
  })

  it('destroy() 触发 onDestroyed 回调一次；重复 destroy 幂等不再触发', () => {
    const onDestroyed = vi.fn()
    const handle = mountTakeoverOverlay(REC, { onDestroyed })

    // 挂载即进 DOM
    expect(document.getElementById('zplayer-ext-overlay-host')).not.toBeNull()

    handle.destroy()
    expect(onDestroyed).toHaveBeenCalledTimes(1)
    expect(document.getElementById('zplayer-ext-overlay-host')).toBeNull() // host 已拆

    handle.destroy() // 二次关闭（迟到的回调/双击）
    expect(onDestroyed).toHaveBeenCalledTimes(1)
  })

  it('不传 opts 保持兼容（无回调不炸）', () => {
    const handle = mountTakeoverOverlay(REC)
    expect(() => handle.destroy()).not.toThrow()
  })
})
