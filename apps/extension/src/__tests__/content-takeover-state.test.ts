// @vitest-environment happy-dom
// content script 接管状态机测试（P0 修复回归锁）：用户关闭接管覆盖层后，插件在当前 tab 不得失能——
// ① overlayActive 如实归 false（popup 不再显示「已接管」）
// ② 浮条重新出现（SPA 重识别不被 overlayHandle 卡死）
// ③ popup「接管当前页」可再次生效（mountTakeoverOverlay 二次调用）
// ④ 浮条重现尊重「本页不再提示」。
// 单用例时间线驱动（状态跨断言连续，避免跨用例残留态）；
// overlay mock 捕获 onDestroyed 回调，手动触发模拟用户点 ✕。
import { beforeAll, describe, expect, it, vi } from 'vitest'

type MountOpts = { onDestroyed?: () => void }
let lastMountOpts: MountOpts | undefined
const mountMock = vi.fn((_rec: unknown, opts?: MountOpts) => {
  lastMountOpts = opts
  return { destroy: () => { opts?.onDestroyed?.() } }
})
vi.mock('../content/overlay', () => ({
  mountTakeoverOverlay: (...args: unknown[]) => mountMock(...args as [unknown, MountOpts?]),
}))

let onMessageListener: ((msg: any, sender: unknown, sendResponse: (r: unknown) => void) => unknown) | undefined

async function loadContent() {
  ;(globalThis as any).chrome = {
    runtime: {
      onMessage: { addListener: (fn: typeof onMessageListener) => { onMessageListener = fn } },
    },
    storage: {
      local: { get: async () => ({}) }, // pill-enabled 未设置 → 默认开
      onChanged: { addListener: () => {} },
    },
  }
  await import('../content/index')
}

function fire(msg: any): Promise<any> {
  return new Promise((resolve) => {
    onMessageListener!(msg, {}, (r) => resolve(r))
  })
}

describe('content script 接管状态机', () => {
  beforeAll(async () => {
    // 爱奇艺正片页 + 带集数标题 → recognize high 置信命中
    window.location.href = 'https://www.iqiyi.com/v_testvideo123.html'
    document.title = '测试连续剧第2集-高清全集在线观看-爱奇艺'
    await loadContent()
    // 等 content 顶层异步 IIFE（读 pill 开关）里的首轮 recheck 跑完 → lastRec 非空
    await new Promise(r => setTimeout(r, 20))
  })

  it('关闭覆盖层后插件不失能：状态归位、浮条重现、可再接管、dismiss 被尊重', async () => {
    // 接管 → overlayActive true
    await fire({ type: 'takeover' })
    expect(mountMock).toHaveBeenCalledTimes(1)
    expect((await fire({ type: 'get-status' })).overlayActive).toBe(true)

    // 用户点 ✕ 关闭（overlay destroy → onDestroyed）
    lastMountOpts!.onDestroyed!()

    // ① 状态归位：popup 不再谎报「已接管」
    expect((await fire({ type: 'get-status' })).overlayActive).toBe(false)

    // ② 浮条重现（onDestroyed 强制重识别当前页）
    await vi.waitFor(() => {
      expect(document.getElementById('zplayer-ext-pill-host')).not.toBeNull()
    })

    // ④ dismiss 浮条（本页不再提示）→ 浮条消失
    document.getElementById('zplayer-ext-pill-host')!.shadowRoot!.querySelector<HTMLButtonElement>('.dismiss')!.click()
    expect(document.getElementById('zplayer-ext-pill-host')).toBeNull()

    // ③ 可再次接管（mountTakeoverOverlay 二次调用）
    await fire({ type: 'takeover' })
    expect(mountMock).toHaveBeenCalledTimes(2)
    expect((await fire({ type: 'get-status' })).overlayActive).toBe(true)

    // 再关闭 → dismissedForUrl 生效：浮条不再重现
    lastMountOpts!.onDestroyed!()
    await new Promise(r => setTimeout(r, 20))
    expect(document.getElementById('zplayer-ext-pill-host')).toBeNull()
  })
})
