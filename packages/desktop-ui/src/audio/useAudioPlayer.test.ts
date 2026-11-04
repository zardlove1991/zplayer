/**
 * useAudioPlayer 单元测试 —— mock engine / musicPlayer / TTS / shared/audio（避开 pinia 上下文）。
 *
 * vitest node 环境 + 不挂 vue app 的怪异行为：useStore() 即使 setActivePinia 后仍报"no active Pinia"。
 * 整体 mock 掉 @zplayer/shared/audio 的两个 store 工厂，返回行为镜像真实 store 的 mock 对象。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'

// ─── mocks（hoist 在所有 import 之前） ────────────────────────

const musicStoreMock: any = { currentSong: null }
vi.mock('@zplayer/shared/music', () => ({
  useMusicStore: () => musicStoreMock,
}))

const historyState: { store: Record<string, any> } = { store: {} }
const historyMock = {
  get: vi.fn((showId: string, episodeId: string) => historyState.store[`${showId}::${episodeId}`]),
  upsertProgress: vi.fn((showId: string, episodeId: string, position: number, duration: number) => {
    const key = `${showId}::${episodeId}`
    const prev = historyState.store[key]
    const safeDur = duration > 0 && Number.isFinite(duration) ? duration : 0
    const progress = safeDur > 0 ? Math.min(1, Math.max(0, position / safeDur)) : 0
    historyState.store[key] = {
      showId,
      episodeId,
      position: Math.max(0, Math.floor(position)),
      duration: Math.floor(safeDur),
      lastPlayedAt: Date.now(),
      completedAt: prev?.completedAt,
      progress,
    }
  }),
  markCompleted: vi.fn((showId: string, episodeId: string) => {
    const key = `${showId}::${episodeId}`
    const prev = historyState.store[key]
    if (!prev) return
    historyState.store[key] = {
      ...prev,
      completedAt: Date.now(),
      progress: 1,
      position: prev.duration,
    }
  }),
  remove: vi.fn(),
  clear: vi.fn(),
  add: vi.fn(),
  enforceLimit: vi.fn(),
}

const settingMock: any = {
  // Pinia 在 setup-style store 里把 ref 自动 unwrap 到 store 对象上（普通访问 = 值）。
  // mock 也保持直接是值，避免 useAudioPlayer 多写 .value。
  defaultPlaybackRate: 1,
  skipHeadSeconds: 0,
  skipEndSeconds: 0,
  autoPlayNext: true,
}
settingMock.setDefaultPlaybackRate = vi.fn((v: number) => {
  settingMock.defaultPlaybackRate = Math.min(3, Math.max(0.5, Number(v.toFixed(2))))
})
settingMock.setSkipHead = vi.fn((v: number) => {
  settingMock.skipHeadSeconds = Math.max(0, Math.min(120, Math.round(v)))
})
settingMock.setSkipEnd = vi.fn((v: number) => {
  settingMock.skipEndSeconds = Math.max(0, Math.min(600, Math.round(v)))
})
settingMock.setAutoPlayNext = vi.fn((v: boolean) => {
  settingMock.autoPlayNext = v
})

vi.mock('@zplayer/shared/audio', async (importOriginal) => {
  const actual = await importOriginal<any>()
  return {
    ...actual,
    useAudioHistoryStore: () => historyMock,
    useAudioSettingStore: () => settingMock,
    // createPlayer 现在会用 useAudio().loadPlayUrl 兜底现取 lrts/netease 直链；
    // 真实实现走 pinia（本文件不建 pinia，见文件头注释），桩掉即可
    useAudio: () => ({ loadPlayUrl: vi.fn().mockResolvedValue('') }),
  }
})

const engineState = {
  isPlaying: ref(false),
  currentTime: ref(0),
  duration: ref(0),
  volume: ref(1),
  playbackRate: ref(1),
  isLoading: ref(false),
  audioElement: ref<HTMLAudioElement | null>(null) as any,
}

const engineCallbacks: {
  onEnded?: () => void
  onTimeUpdate?: (time: number) => void
  onPlay?: () => void
  onPause?: () => void
  onError?: (e: any) => void
} = {}

const fakeEngine = {
  audioElement: engineState.audioElement,
  isPlaying: engineState.isPlaying,
  currentTime: engineState.currentTime,
  duration: engineState.duration,
  volume: engineState.volume,
  playbackRate: engineState.playbackRate,
  isLoading: engineState.isLoading,
  loadAudio: vi.fn().mockImplementation(async (src: string) => {
    engineState.audioElement.value = { src, pause: () => {} } as any
  }),
  play: vi.fn().mockImplementation(async () => {
    engineState.isPlaying.value = true
    return true
  }),
  pause: vi.fn().mockImplementation(() => {
    engineState.isPlaying.value = false
  }),
  stop: vi.fn().mockImplementation(() => {
    engineState.isPlaying.value = false
    engineState.currentTime.value = 0
  }),
  seek: vi.fn(),
  setVolume: vi.fn(),
  setRate: vi.fn(),
  cycleRate: vi.fn(),
  destroy: vi.fn(),
}

vi.mock('@zplayer/app-core/composables/useAudioEngine', () => ({
  useAudioEngine: (cb: any) => {
    Object.assign(engineCallbacks, cb)
    return fakeEngine
  },
}))

const musicPlayerMock = { stopMusic: vi.fn() }
vi.mock('@/composables/useMusicPlayer', () => ({
  useMusicPlayer: () => musicPlayerMock,
}))

const ttsMock = { isActive: ref(false), pause: vi.fn() }
vi.mock('@zplayer/shared/novel', async (importOriginal) => {
  const actual = await importOriginal<any>()
  return { ...actual, useNovelTtsGlobal: () => ttsMock }
})

import { useAudioPlayer, resetAudioPlayer } from './useAudioPlayer'
import { registerPlayer } from '@/composables/media-session'

// ─── 测试数据 ────────────────────────
function makeShow(): any {
  return {
    id: 'https://example.com/podcast.xml',
    sourceKind: 'rss',
    feedUrl: 'https://example.com/podcast.xml',
    title: '示例播客',
    author: '主播',
    cover: 'https://example.com/cover.jpg',
    description: '',
    medium: 'podcast',
    lastFetchedAt: 0,
  }
}
function makeEp(id: string, audioUrl = `https://example.com/${id}.mp3`): any {
  return {
    id,
    showId: 'https://example.com/podcast.xml',
    title: `Ep ${id}`,
    audioUrl,
    mimeType: 'audio/mpeg',
  }
}

function resetMocks() {
  historyState.store = {}
  historyMock.get.mockClear()
  historyMock.upsertProgress.mockClear()
  historyMock.markCompleted.mockClear()
  historyMock.remove.mockClear()
  historyMock.clear.mockClear()

  settingMock.defaultPlaybackRate = 1
  settingMock.skipHeadSeconds = 0
  settingMock.skipEndSeconds = 0
  settingMock.autoPlayNext = true
  settingMock.setDefaultPlaybackRate.mockClear()
  settingMock.setSkipHead.mockClear()
  settingMock.setSkipEnd.mockClear()
  settingMock.setAutoPlayNext.mockClear()

  fakeEngine.loadAudio.mockClear()
  fakeEngine.play.mockClear()
  fakeEngine.pause.mockClear()
  fakeEngine.stop.mockClear()
  fakeEngine.seek.mockClear()
  fakeEngine.setVolume.mockClear()
  fakeEngine.setRate.mockClear()
  fakeEngine.cycleRate.mockClear()
  fakeEngine.destroy.mockClear()
  musicPlayerMock.stopMusic.mockClear()
  ttsMock.pause.mockClear()
  ttsMock.isActive.value = false
  musicStoreMock.currentSong = null
  engineState.isPlaying.value = false
  engineState.currentTime.value = 0
  engineState.duration.value = 0
  engineState.isLoading.value = false
  engineState.audioElement.value = null
  for (const k of Object.keys(engineCallbacks)) delete (engineCallbacks as any)[k]
}

describe('useAudioPlayer', () => {
  beforeEach(() => {
    resetMocks()
    resetAudioPlayer()
    // 播放仲裁（media-session）：useAudioPlayer 的三方互斥已改走 arbiter 规则表
    // （pauseOthers('audio') / yieldTo('audio','tts')），这里注册与生产 controller
    // 同守卫语义的 music / tts 桩；audio 由被测对象在 createPlayer 里自注册。
    registerPlayer('music', {
      isActive: () => !!musicStoreMock.currentSong,
      pause: () => {},
      stop: () => { if (musicStoreMock.currentSong) musicPlayerMock.stopMusic() },
    })
    registerPlayer('tts', {
      isActive: () => ttsMock.isActive.value,
      pause: () => { if (ttsMock.isActive.value) ttsMock.pause() },
      stop: () => {},
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('playEpisode loads audio and starts engine.play', async () => {
    const p = useAudioPlayer()
    const ep = makeEp('e1')
    const show = makeShow()
    await p.playEpisode(ep, show)

    expect(fakeEngine.loadAudio).toHaveBeenCalledWith(ep.audioUrl)
    expect(fakeEngine.play).toHaveBeenCalledOnce()
    expect(p.currentEpisode.value?.id).toBe('e1')
    expect(p.currentShow.value?.feedUrl).toBe(show.feedUrl)
    expect(p.isPlaying.value).toBe(true)
  })

  it('三方互斥：music 在播时 audio 启动会调 musicPlayer.stopMusic', async () => {
    musicStoreMock.currentSong = { id: 'm1', source: 'netease', title: 'song', artist: 'a' }
    const p = useAudioPlayer()
    await p.playEpisode(makeEp('e1'), makeShow())
    expect(musicPlayerMock.stopMusic).toHaveBeenCalledOnce()
  })

  it('三方互斥：TTS active 时 audio 启动会调 tts.pause', async () => {
    ttsMock.isActive.value = true
    const p = useAudioPlayer()
    await p.playEpisode(makeEp('e1'), makeShow())
    expect(ttsMock.pause).toHaveBeenCalledOnce()
  })

  it('三方互斥：music 和 TTS 都未 active 时互斥不触发', async () => {
    const p = useAudioPlayer()
    await p.playEpisode(makeEp('e1'), makeShow())
    expect(musicPlayerMock.stopMusic).not.toHaveBeenCalled()
    expect(ttsMock.pause).not.toHaveBeenCalled()
  })

  it('续播：history.position > 5 且未完成时 engine.seek 被调到该位置', async () => {
    historyMock.upsertProgress('https://example.com/podcast.xml', 'e1', 123, 1000)
    const p = useAudioPlayer()
    await p.playEpisode(makeEp('e1'), makeShow())
    await nextTick()
    expect(fakeEngine.seek).toHaveBeenCalledWith(123)
  })

  it('续播：completedAt 已设置时不 seek（视为播完过）', async () => {
    historyMock.upsertProgress('https://example.com/podcast.xml', 'e1', 800, 1000)
    historyMock.markCompleted('https://example.com/podcast.xml', 'e1')
    const p = useAudioPlayer()
    await p.playEpisode(makeEp('e1'), makeShow())
    await nextTick()
    expect(fakeEngine.seek).not.toHaveBeenCalled()
  })

  it('续播：position < 5s 时不 seek（阈值过滤）', async () => {
    historyMock.upsertProgress('https://example.com/podcast.xml', 'e1', 2, 1000)
    const p = useAudioPlayer()
    await p.playEpisode(makeEp('e1'), makeShow())
    await nextTick()
    expect(fakeEngine.seek).not.toHaveBeenCalled()
  })

  it('续播：无 history 时按 setting.skipHeadSeconds 应用 seek', async () => {
    settingMock.skipHeadSeconds = 30
    const p = useAudioPlayer()
    await p.playEpisode(makeEp('e1'), makeShow())
    await nextTick()
    expect(fakeEngine.seek).toHaveBeenCalledWith(30)
  })

  it('续播：skipHead 0 + 无 history 时不 seek', async () => {
    const p = useAudioPlayer()
    await p.playEpisode(makeEp('e1'), makeShow())
    await nextTick()
    expect(fakeEngine.seek).not.toHaveBeenCalled()
  })

  it('onTimeUpdate 节流：5s 内多次触发只写一次 history', async () => {
    const show = makeShow()
    const ep = makeEp('e1')
    const p = useAudioPlayer()
    await p.playEpisode(ep, show)
    historyMock.upsertProgress.mockClear()

    engineState.currentTime.value = 10
    engineCallbacks.onTimeUpdate?.(10)
    engineCallbacks.onTimeUpdate?.(11)
    engineCallbacks.onTimeUpdate?.(12)
    expect(historyMock.upsertProgress).toHaveBeenCalledTimes(1)
    expect(historyMock.upsertProgress).toHaveBeenCalledWith(show.feedUrl, ep.id, 10, 0)
  })

  it('seekTo 立即写 history', async () => {
    const show = makeShow()
    const ep = makeEp('e1')
    const p = useAudioPlayer()
    await p.playEpisode(ep, show)
    historyMock.upsertProgress.mockClear()

    p.seekTo(60)
    expect(fakeEngine.seek).toHaveBeenCalledWith(60)
    expect(historyMock.upsertProgress).toHaveBeenCalledWith(show.feedUrl, ep.id, 60, 0)
  })

  it('togglePlay 暂停时立即写一次 history', async () => {
    const show = makeShow()
    const ep = makeEp('e1')
    const p = useAudioPlayer()
    await p.playEpisode(ep, show)
    engineState.isPlaying.value = true
    engineState.currentTime.value = 50
    historyMock.upsertProgress.mockClear()

    p.togglePlay()
    expect(fakeEngine.pause).toHaveBeenCalledOnce()
    expect(historyMock.upsertProgress).toHaveBeenCalledWith(show.feedUrl, ep.id, 50, 0)
  })

  it('togglePlay 播放时暂停 TTS', async () => {
    ttsMock.isActive.value = true
    const p = useAudioPlayer()
    await p.playEpisode(makeEp('e1'), makeShow())
    ttsMock.pause.mockClear()
    engineState.isPlaying.value = false

    p.togglePlay()
    expect(ttsMock.pause).toHaveBeenCalledOnce()
  })

  it('next / prev 按 playlist 顺序', async () => {
    const p = useAudioPlayer()
    const show = makeShow()
    const list = [makeEp('e1'), makeEp('e2'), makeEp('e3')]
    await p.playEpisode(list[0], show, list)
    expect(p.playlistIndex.value).toBe(0)

    p.next()
    await nextTick()
    expect(p.playlistIndex.value).toBe(1)
    expect(p.currentEpisode.value?.id).toBe('e2')
    expect(fakeEngine.loadAudio).toHaveBeenLastCalledWith(list[1].audioUrl)

    p.prev()
    await nextTick()
    expect(p.playlistIndex.value).toBe(0)
    expect(p.currentEpisode.value?.id).toBe('e1')
  })

  it('next 到末尾时停止', async () => {
    const p = useAudioPlayer()
    const show = makeShow()
    const list = [makeEp('e1'), makeEp('e2')]
    await p.playEpisode(list[0], show, list)
    p.next()
    await nextTick()
    p.next()
    await nextTick()
    expect(fakeEngine.stop).toHaveBeenCalled()
    expect(p.currentEpisode.value).toBeNull()
  })

  it('prev 在第一集时不动作', async () => {
    const p = useAudioPlayer()
    const show = makeShow()
    const list = [makeEp('e1'), makeEp('e2')]
    await p.playEpisode(list[0], show, list)
    fakeEngine.loadAudio.mockClear()

    p.prev()
    await nextTick()
    expect(fakeEngine.loadAudio).not.toHaveBeenCalled()
  })

  it('onEnded + autoPlayNext=true 播下一集', async () => {
    settingMock.autoPlayNext = true
    const p = useAudioPlayer()
    const show = makeShow()
    const list = [makeEp('e1'), makeEp('e2')]
    await p.playEpisode(list[0], show, list)

    engineCallbacks.onEnded?.()
    await nextTick()
    expect(historyMock.markCompleted).toHaveBeenCalledWith(show.feedUrl, 'e1')
    expect(p.currentEpisode.value?.id).toBe('e2')
  })

  it('onEnded + autoPlayNext=false 标记完成并 stop', async () => {
    settingMock.autoPlayNext = false
    const p = useAudioPlayer()
    const show = makeShow()
    await p.playEpisode(makeEp('e1'), show, [makeEp('e1')])

    fakeEngine.stop.mockClear()
    engineCallbacks.onEnded?.()
    expect(historyMock.markCompleted).toHaveBeenCalledWith(show.feedUrl, 'e1')
    expect(fakeEngine.stop).toHaveBeenCalled()
    expect(p.currentEpisode.value).toBeNull()
  })

  it('setRate / cycleRate / setVolume 转发到 engine', () => {
    const p = useAudioPlayer()
    p.setRate(1.5)
    expect(fakeEngine.setRate).toHaveBeenCalledWith(1.5)

    p.cycleRate()
    expect(fakeEngine.cycleRate).toHaveBeenCalledOnce()

    p.setVolume(0.3)
    expect(fakeEngine.setVolume).toHaveBeenCalledWith(0.3)
  })

  it('defaultPlaybackRate 在 playEpisode 时应用到 engine', async () => {
    settingMock.defaultPlaybackRate = 1.25
    const p = useAudioPlayer()
    await p.playEpisode(makeEp('e1'), makeShow())
    expect(fakeEngine.setRate).toHaveBeenCalledWith(1.25)
  })

  it('stop 清空状态', async () => {
    const p = useAudioPlayer()
    await p.playEpisode(makeEp('e1'), makeShow())

    p.stop()
    expect(fakeEngine.stop).toHaveBeenCalled()
    expect(p.currentEpisode.value).toBeNull()
    expect(p.currentShow.value).toBeNull()
    expect(p.playlistIndex.value).toBe(-1)
    expect(p.isPlaying.value).toBe(false)
  })

  it('睡眠定时到点后暂停并保存进度', async () => {
    vi.useFakeTimers()
    const p = useAudioPlayer()
    const show = makeShow()
    const ep = makeEp('e1')
    await p.playEpisode(ep, show)
    engineState.currentTime.value = 45
    historyMock.upsertProgress.mockClear()

    p.setSleepTimer(1)
    vi.advanceTimersByTime(60_000)

    expect(fakeEngine.pause).toHaveBeenCalledOnce()
    expect(historyMock.upsertProgress).toHaveBeenCalledWith(show.feedUrl, ep.id, 45, 0)
    expect(p.sleepRemaining.value).toBe(0)
    expect(p.sleepMinutes.value).toBe(0)
  })

  it('stop 会取消睡眠定时', async () => {
    vi.useFakeTimers()
    const p = useAudioPlayer()
    await p.playEpisode(makeEp('e1'), makeShow())
    p.setSleepTimer(15)
    p.stop()
    vi.advanceTimersByTime(15 * 60_000)

    expect(fakeEngine.pause).not.toHaveBeenCalled()
    expect(p.sleepRemaining.value).toBe(0)
  })

  it('getResumePosition 返回 history.position（未完成且 > 5s）', () => {
    historyMock.upsertProgress('https://example.com/podcast.xml', 'e1', 300, 600)
    const p = useAudioPlayer()
    expect(p.getResumePosition(makeEp('e1'), makeShow())).toBe(300)
  })

  it('getResumePosition 对已完成 / 短进度返回 0', () => {
    historyMock.upsertProgress('https://example.com/podcast.xml', 'e1', 2, 600)
    const p = useAudioPlayer()
    expect(p.getResumePosition(makeEp('e1'), makeShow())).toBe(0)

    historyMock.upsertProgress('https://example.com/podcast.xml', 'e1', 500, 600)
    historyMock.markCompleted('https://example.com/podcast.xml', 'e1')
    expect(p.getResumePosition(makeEp('e1'), makeShow())).toBe(0)
  })

  it('单例：多次调用 useAudioPlayer() 返回同一个 instance', () => {
    const a = useAudioPlayer()
    const b = useAudioPlayer()
    expect(a).toBe(b)
  })
})
