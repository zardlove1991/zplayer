// usePlaybackTimeline 锁序单测（候选 7 第 1 步）。
// onTimeUpdate 七段顺序与 early-return 即契约（AB → 字幕 → 快跳隐藏 → 片尾提示 →
// resume-wait → autoSkipOutro → OP 自动跳 → 5s 节流），本文件锁五条时序不变量 +
// resolveStartAt 纯函数行为。行为参照收编前 Player.vue:1278-1325。
import { describe, expect, it, beforeEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

import { usePlayerStore, useIntroSkip } from '@zplayer/shared/video'
import { usePlaybackTimeline, resolveStartAt, type PlaybackTimelineDeps } from './usePlaybackTimeline'

function makeVideo(overrides: { currentTime?: number, duration?: number } = {}) {
  return {
    currentTime: overrides.currentTime ?? 0,
    duration: overrides.duration ?? 1000,
    pause: vi.fn(),
  } as unknown as HTMLVideoElement
}

function makeDeps(video: HTMLVideoElement, overrides: Partial<PlaybackTimelineDeps> = {}) {
  const seek = vi.fn()
  const deps: PlaybackTimelineDeps = {
    getVideo: () => video,
    getPlayer: () => ({ seek, notice: vi.fn() }),
    playerStore: usePlayerStore(),
    introSkip: useIntroSkip(),
    session: () => 1,
    filmName: () => '测试剧',
    playerNotice: vi.fn(),
    ensureSubtitle: vi.fn(),
    persistProgress: vi.fn(),
    isTorrent: () => false,
    roomFollower: () => false,
    hasNextEpisode: () => true,
    gotoNextEpisode: vi.fn(),
    notify: vi.fn(),
    ...overrides,
  }
  return { deps, seek }
}

beforeEach(() => {
  setActivePinia(createPinia())
})

describe('resolveStartAt（onMetadata 起播点纯函数）', () => {
  const opPlan = { op: { start: 10, end: 90 }, source: 'behavior' as const }

  it('续播点在 OP 区间内 → 起播于 op.end', () => {
    expect(resolveStartAt(opPlan, 1000, 50, true)).toBe(90)
  })

  it('续播点在 OP 之外 → 原值返回', () => {
    expect(resolveStartAt(opPlan, 1000, 120, true)).toBe(120)
  })

  it('无 OP 计划或 canAutoSkip=false → 原值返回', () => {
    expect(resolveStartAt(null, 1000, 50, true)).toBe(50)
    expect(resolveStartAt(opPlan, 1000, 50, false)).toBe(50)
  })

  it('op.end 超 duration 时钳到 duration-1；opEnd<=0 不动', () => {
    expect(resolveStartAt({ op: { start: 10, end: 2000 }, source: 'behavior' }, 1000, 50, true)).toBe(999)
    expect(resolveStartAt({ op: { start: 0, end: 0 }, source: 'behavior' }, 1000, 50, true)).toBe(50)
  })

  it('片尾 2s 内不续播（批次 A5）：续播点 >= duration-2 → 从 0 开始', () => {
    expect(resolveStartAt(null, 1000, 1000, true)).toBe(0)
    expect(resolveStartAt(null, 1000, 999, true)).toBe(0)
    expect(resolveStartAt(null, 1000, 998, true)).toBe(0)
    expect(resolveStartAt(null, 1000, 997, true)).toBe(997)
    // duration 未知（NaN/0）时不做片尾判断，维持原值
    expect(resolveStartAt(null, Number.NaN, 500, true)).toBe(500)
    expect(resolveStartAt(null, 0, 500, true)).toBe(500)
  })

  it('片尾续播点 + OP 自动跳过：重置到 0 后仍按 OP 计划起播于 op.end', () => {
    expect(resolveStartAt(opPlan, 1000, 999, true)).toBe(90)
  })
})

describe('onTimeUpdate 七段锁序', () => {
  it('resume-wait 期：字幕仍渲染、进度不落盘；AB 命中时回跳且早于字幕段', () => {
    const video = makeVideo({ currentTime: 260, duration: 1000 })
    const { deps } = makeDeps(video)
    const tl = usePlaybackTimeline(deps)
    tl.resetForEpisode(500) // seekTime=500 未续播到位
    tl.abLoop.value = { a: 100, b: 700 }

    // AB 不命中（260 < 700）：字幕段执行（在 resume-wait 之前）、resume-wait return（不落盘）
    tl.onTimeUpdate({ video, player: { seek: vi.fn(), notice: vi.fn() } })
    expect(deps.ensureSubtitle).toHaveBeenCalledWith(260)
    expect(deps.persistProgress).not.toHaveBeenCalled()
    expect(tl.hasResumed.value).toBe(true) // 260 >= 500*0.5 → 置位后 return

    // AB 命中（750 >= 700）：回跳 A 点且 return —— 字幕段不得执行（AB 段更靠前）
    const video2 = makeVideo({ currentTime: 750, duration: 1000 })
    const deps2 = makeDeps(video2).deps
    const tl2 = usePlaybackTimeline(deps2)
    tl2.abLoop.value = { a: 100, b: 700 }
    tl2.onTimeUpdate({ video: video2, player: { seek: vi.fn(), notice: vi.fn() } })
    expect(video2.currentTime).toBe(100)
    expect(deps2.ensureSubtitle).not.toHaveBeenCalled()
  })

  it('快跳按钮：time>180 或 time<5 时隐藏', () => {
    const video = makeVideo({ currentTime: 200, duration: 1000 })
    const { deps } = makeDeps(video)
    const tl = usePlaybackTimeline(deps)
    tl.showQuickSkip.value = true
    tl.onTimeUpdate({ video, player: { seek: vi.fn(), notice: vi.fn() } })
    expect(tl.showQuickSkip.value).toBe(false)

    const video2 = makeVideo({ currentTime: 3, duration: 1000 })
    const deps2 = makeDeps(video2).deps
    const tl2 = usePlaybackTimeline(deps2)
    tl2.showQuickSkip.value = true
    tl2.onTimeUpdate({ video: video2, player: { seek: vi.fn(), notice: vi.fn() } })
    expect(tl2.showQuickSkip.value).toBe(false)
  })

  it('autoSkipOutro 在 OP 自动跳之前：进入片尾区 → 切集且不再 seek OP', () => {
    const video = makeVideo({ currentTime: 950, duration: 1000 })
    const { deps, seek } = makeDeps(video)
    const playerStore = usePlayerStore()
    playerStore.autoSkipIntroOutro = true
    playerStore.autoPlayNext = true
    const tl = usePlaybackTimeline(deps)
    // 手动标记片尾 tail=100s → ed.start=900
    deps.introSkip.recordBehavior('测试剧', undefined, 100)
    tl.applyPlanNow()
    // livePlan 带 OP：若段序错乱（OP 在片尾前），会先 seek(op.end) 而不是切集
    tl.livePlan.value = { ...tl.livePlan.value!, op: { start: 10, end: 90 } }
    tl.onTimeUpdate({ video, player: { seek, notice: vi.fn() } })

    expect(deps.gotoNextEpisode).toHaveBeenCalledTimes(1)
    expect(deps.persistProgress).toHaveBeenCalledWith(900, 1000)
    expect(video.pause).toHaveBeenCalled()
    expect(tl.hasSkippedOutro.value).toBe(true)
    expect(seek).not.toHaveBeenCalled() // OP 段未执行
  })

  it('OP 自动跳：区间内 seek(op.end) 并隐藏快跳按钮', () => {
    const video = makeVideo({ currentTime: 30, duration: 1000 })
    const { deps, seek } = makeDeps(video)
    const playerStore = usePlayerStore()
    playerStore.autoSkipIntroOutro = true
    const tl = usePlaybackTimeline(deps)
    deps.introSkip.recordBehavior('测试剧', 90) // head=90 → op={start:0,end:90}
    tl.applyPlanNow()
    tl.onTimeUpdate({ video, player: { seek, notice: vi.fn() } })
    expect(seek).toHaveBeenCalledWith(90)
    expect(tl.showQuickSkip.value).toBe(false)
  })

  it('5s 节流：窗口内第二次 timeupdate 不重复落盘（lastSaveTime 不随换集复位）', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-03T12:00:00Z'))
    try {
      const video = makeVideo({ currentTime: 300, duration: 1000 })
      const { deps } = makeDeps(video)
      const playerStore = usePlayerStore()
      playerStore.autoSkipIntroOutro = false
      const tl = usePlaybackTimeline(deps)
      const player = { seek: vi.fn(), notice: vi.fn() }

      tl.onTimeUpdate({ video, player }) // 第一拍落盘
      expect(deps.persistProgress).toHaveBeenCalledTimes(1)

      vi.advanceTimersByTime(3000)
      tl.onTimeUpdate({ video, player }) // 3s 后：节流窗口内
      expect(deps.persistProgress).toHaveBeenCalledTimes(1)

      vi.advanceTimersByTime(3000)
      tl.onTimeUpdate({ video, player }) // 距首拍 6s：再落
      expect(deps.persistProgress).toHaveBeenCalledTimes(2)
    }
    finally {
      vi.useRealTimers()
    }
  })
})

describe('标记与跳过动作', () => {
  it('markIntro/markOutro 经 recordBehavior 记录并用 playerNotice 提示', () => {
    const video = makeVideo({ currentTime: 75, duration: 1000 })
    const { deps } = makeDeps(video)
    const tl = usePlaybackTimeline(deps)
    tl.markIntroFromCurrent()
    expect(deps.introSkip.hasMark('测试剧', 'head')).toBe(true)
    expect(deps.playerNotice).toHaveBeenCalledWith(expect.stringContaining('已标记片头结束点 1:15'))

    const video2 = makeVideo({ currentTime: 900, duration: 1000 })
    const deps2 = makeDeps(video2).deps
    const tl2 = usePlaybackTimeline(deps2)
    tl2.markOutroFromCurrent()
    expect(deps2.introSkip.hasMark('测试剧', 'tail')).toBe(true)
    expect(deps2.playerNotice).toHaveBeenCalledWith(expect.stringContaining('已标记片尾起点'))
  })

  it('skipOutro：无下一集（autoPlayNext 关）时暂停而非切集', () => {
    const video = makeVideo({ currentTime: 950, duration: 1000 })
    const { deps } = makeDeps(video)
    const playerStore = usePlayerStore()
    playerStore.autoPlayNext = false
    const tl = usePlaybackTimeline(deps)
    tl.showOutroSkip.value = true
    tl.skipOutro()
    expect(tl.showOutroSkip.value).toBe(false)
    expect(deps.gotoNextEpisode).not.toHaveBeenCalled()
    expect(video.pause).toHaveBeenCalled()
  })
})
