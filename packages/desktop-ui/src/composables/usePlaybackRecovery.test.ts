// 播放恢复链编排单测（批次 D）：决策执行 / hint vs 终态 / 自动换源一次性 / 阻断态 / 会话重置。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { usePlaybackRecovery } from '@zplayer/app-core/composables/usePlaybackRecovery'
import type { HlsRecoveryActions } from '@zplayer/app-core/utils/createDPlayerLoader'

function makeDeps(overrides: Partial<Parameters<typeof usePlaybackRecovery>[0]> = {}) {
  const hint = vi.fn()
  const setTerminalError = vi.fn()
  const autoSwitchSource = vi.fn(async () => true)
  return {
    deps: {
      hint,
      setTerminalError,
      autoSwitchSource,
      isAutoSwitchBlocked: () => false,
      blockReason: () => '',
      ...overrides,
    },
    hint,
    setTerminalError,
    autoSwitchSource,
  }
}

/** actions 桩：记录调用 */
function makeActions() {
  const calls: string[] = []
  return {
    calls,
    startLoad: vi.fn((delayMs: number) => calls.push(`startLoad:${delayMs}`)),
    recoverMedia: vi.fn((swapAudio: boolean) => calls.push(`recoverMedia:${swapAudio}`)),
  } as unknown as HlsRecoveryActions & { calls: string[] }
}

const netErr = { type: 'networkError', details: 'fragLoadError', message: '视频分片加载失败' }
const mediaErr = { type: 'mediaError', details: 'bufferAppendError', message: '媒体解码错误' }
const hardErr = { type: 'networkError', details: 'manifestParsingError', message: '播放列表格式无法解析' }

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('usePlaybackRecovery 决策执行', () => {
  it('网络错误 → hint + 延时 startLoad（不设终态遮罩）', async () => {
    const { deps, hint, setTerminalError } = makeDeps()
    const r = usePlaybackRecovery(deps)
    r.bindSession()
    const actions = makeActions()

    r.onHlsError(netErr, actions)
    expect(hint).toHaveBeenCalledWith(expect.stringContaining('第 1 次'))
    expect(setTerminalError).not.toHaveBeenCalled()
    expect(actions.calls).toEqual([]) // 退避 800ms 未到

    await vi.advanceTimersByTimeAsync(800)
    expect(actions.calls).toEqual(['startLoad:0'])
  })

  it('mediaError → recoverMedia（第 2 次带 swapAudio）', () => {
    const { deps } = makeDeps()
    const r = usePlaybackRecovery(deps)
    r.bindSession()
    const actions = makeActions()

    r.onHlsError(mediaErr, actions)
    expect(actions.calls).toEqual(['recoverMedia:false'])
    r.onHlsError(mediaErr, actions)
    expect(actions.calls).toEqual(['recoverMedia:false', 'recoverMedia:true'])
  })

  it('硬失败且未开播 → 终态遮罩（不自动换源）', () => {
    const { deps, setTerminalError, autoSwitchSource } = makeDeps()
    const r = usePlaybackRecovery(deps)
    r.bindSession()
    r.onHlsError(hardErr, makeActions())
    expect(setTerminalError).toHaveBeenCalledWith(expect.stringContaining('视频加载失败'))
    expect(autoSwitchSource).not.toHaveBeenCalled()
  })

  it('硬失败且已开播 → 自动换源一次；换过仍失败 → 终态', async () => {
    const { deps, hint, setTerminalError, autoSwitchSource } = makeDeps()
    const r = usePlaybackRecovery(deps)
    r.bindSession()
    r.onPlay() // 播放已开始
    const actions = makeActions()

    r.onHlsError(hardErr, actions)
    expect(autoSwitchSource).toHaveBeenCalledTimes(1)
    expect(hint).toHaveBeenCalledWith(expect.stringContaining('正在自动换源'))

    await Promise.resolve() // autoSwitchSource promise 链
    expect(setTerminalError).not.toHaveBeenCalled()

    // 第二次致命失败（网络重试耗尽）→ 已用过自动换源 → 终态
    for (let i = 0; i < 4; i++) r.onHlsError(netErr, actions)
    expect(setTerminalError).toHaveBeenCalledWith(expect.stringContaining('自动换源后仍失败'))
    expect(autoSwitchSource).toHaveBeenCalledTimes(1)
  })

  it('自动换源失败（无候选/切换失败）→ 终态', async () => {
    const { deps, setTerminalError } = makeDeps({ autoSwitchSource: vi.fn(async () => false) })
    const r = usePlaybackRecovery(deps)
    r.bindSession()
    r.onPlay()
    r.onHlsError(hardErr, makeActions())
    await vi.advanceTimersByTimeAsync(0)
    await Promise.resolve()
    await Promise.resolve()
    expect(setTerminalError).toHaveBeenCalledWith(expect.stringContaining('自动换源失败'))
  })

  it('自动换源在途的追加致命错误被忽略——第一次切换可能马上成功，不误判终态', async () => {
    let resolveSwitch!: (ok: boolean) => void
    const autoSwitchSource = vi.fn(() => new Promise<boolean>((res) => { resolveSwitch = res }))
    const { deps, setTerminalError } = makeDeps({ autoSwitchSource })
    const r = usePlaybackRecovery(deps)
    r.bindSession()
    r.onPlay()
    const actions = makeActions()

    r.onHlsError(hardErr, actions) // 派发第一次自动换源（挂起未结算）
    for (let i = 0; i < 4; i++) r.onHlsError(netErr, actions) // 在途期间旧 loader 追加致命错
    expect(autoSwitchSource).toHaveBeenCalledTimes(1)
    expect(setTerminalError).not.toHaveBeenCalled()

    resolveSwitch(true)
    await Promise.resolve()
    await Promise.resolve()
    expect(setTerminalError).not.toHaveBeenCalled() // 切换成功：没有误报「仍失败」
  })

  it('注入的 autoSwitchSource 抛异常 → 复位并回终态（不静默挂起）', () => {
    const { deps, setTerminalError } = makeDeps({
      autoSwitchSource: vi.fn(() => { throw new Error('boom') }),
    })
    const r = usePlaybackRecovery(deps)
    r.bindSession()
    r.onPlay()
    r.onHlsError(hardErr, makeActions())
    // 同步 throw 在 IIFE 的 catch 里就地处理：终态给出，pending 已复位
    expect(setTerminalError).toHaveBeenCalledWith(expect.stringContaining('自动换源失败'))
    expect(setTerminalError).toHaveBeenCalledTimes(1)
  })

  it('阻断态（观影室跟随/DLNA）→ 提示原因 + 终态，不自动换源', () => {
    const { deps, hint, setTerminalError, autoSwitchSource } = makeDeps({
      isAutoSwitchBlocked: () => true,
      blockReason: () => '投屏播放中',
    })
    const r = usePlaybackRecovery(deps)
    r.bindSession()
    r.onPlay()
    r.onHlsError(hardErr, makeActions())
    expect(autoSwitchSource).not.toHaveBeenCalled()
    expect(hint).toHaveBeenCalledWith('投屏播放中，已暂停自动换源')
    expect(setTerminalError).toHaveBeenCalledWith(expect.stringContaining('投屏播放中'))
  })
})

describe('usePlaybackRecovery 生命周期', () => {
  it('dispose 取消在途退避定时器', async () => {
    const { deps } = makeDeps()
    const r = usePlaybackRecovery(deps)
    r.bindSession()
    const actions = makeActions()
    r.onHlsError(netErr, actions)
    r.dispose()
    await vi.advanceTimersByTimeAsync(5000)
    expect(actions.calls).toEqual([])
  })

  it('bindSession 重置计数与自动换源额度（换集新会话）', async () => {
    const { deps } = makeDeps()
    const r = usePlaybackRecovery(deps)
    r.bindSession()
    r.onPlay()
    const actions = makeActions()
    // 第一会话：耗尽网络重试 → 已用掉自动换源额度
    for (let i = 0; i < 4; i++) r.onHlsError(netErr, actions)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(deps.autoSwitchSource).toHaveBeenCalledTimes(1)

    // 第二会话（换集重建 loader）：网络错误重新从第 1 次退避开始（hint 文案带「第 1 次」）
    r.bindSession()
    r.onPlay()
    r.onHlsError(netErr, actions)
    expect(deps.hint).toHaveBeenLastCalledWith(expect.stringContaining('第 1 次'))
    // 硬失败直接触发换源——额度也随会话重置
    r.onHlsError(hardErr, actions)
    expect(deps.autoSwitchSource).toHaveBeenCalledTimes(2)
  })

  it('onHealthy：frag-buffered 置 mediaHealthy + playbackStarted；frag-loaded 只清计数', () => {
    const { deps } = makeDeps()
    const r = usePlaybackRecovery(deps)
    r.bindSession()
    // 起播前硬失败 → 终态；frag-buffered 后已是「已开播」
    r.onHealthy('frag-loaded')
    r.onHlsError(hardErr, makeActions())
    // 判定起播失败用的是 playbackStarted——frag-loaded 不置位
    r.onHealthy('frag-buffered')
    r.onHlsError(hardErr, makeActions())
    expect(deps.autoSwitchSource).toHaveBeenCalledTimes(1)
  })

  it('recover-media 决策后 isMediaHealthy=false；frag-buffered 判愈恢复 true（黑屏有声守卫）', () => {
    const { deps } = makeDeps()
    const r = usePlaybackRecovery(deps)
    r.bindSession()
    expect(r.isMediaHealthy()).toBe(true)
    r.onHlsError(mediaErr, makeActions()) // → recover-media：视频轨嫌疑中
    expect(r.isMediaHealthy()).toBe(false)
    r.onHealthy('frag-buffered') // 分片真正进 MSE buffer 才算判愈
    expect(r.isMediaHealthy()).toBe(true)
  })
})
