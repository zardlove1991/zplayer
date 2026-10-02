/**
 * useMusicPlayer 门面单元测试 —— mock engine / shared/music / 下载与同步依赖
 * （避开 pinia 上下文，同 useAudioPlayer.test.ts 的 DI 式桩思路）。
 * media-session（播放仲裁）不 mock：门面的互斥 / MediaSession 同步走真实规则表。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, reactive, ref } from 'vue'

// ─── mocks（hoist 在所有 import 之前） ────────────────────────

// reactive：useMusicPlayer 内注册了 watch(() => musicStore.playing)（互斥让位），
// 普通对象属性不追踪，watch 永不触发 —— 生产里是 Pinia store，这里用 reactive 镜像。
const musicStoreMock: any = reactive({
  currentSong: null,
  playlist: [],
  playMode: 'sequence',
  playing: false,
  volume: 1,
  duration: 0,
  currentTime: 0,
  resumePosition: 0,
  preferredQuality: 'high',
  streamUrl: '',
  play: vi.fn((song: any) => { musicStoreMock.currentSong = song }),
  setPlaying: vi.fn((v: boolean) => { musicStoreMock.playing = v }),
  setStreamUrl: vi.fn(),
  setResumePosition: vi.fn(),
  updateTime: vi.fn(),
  updateDuration: vi.fn(),
  setLyric: vi.fn(),
  setPreferredQuality: vi.fn(),
  insertAfterCurrent: vi.fn(),
  removeAt: vi.fn(),
  clearQueue: vi.fn(),
})

vi.mock('@zplayer/shared/music', () => ({
  useMusicStore: () => musicStoreMock,
  useMusicFavoriteStore: () => ({ toggle: vi.fn() }),
  useMusicHistoryStore: () => ({ add: vi.fn() }),
  getMusicAdapter: vi.fn(() => ({
    source: 'kuwo',
    getDisplayName: () => 'kuwo',
    getStreamUrl: vi.fn(async () => 'https://stream.example/url'),
  })),
  fetchLyricsWithFallback: vi.fn(async () => ({ rawLrc: '', translation: '' })),
  buildSearchKeyword: vi.fn(() => 'kw'),
  matchSong: vi.fn(() => null),
  PLAY_MODE_LABEL: { sequence: '顺序', 'repeat-one': '单曲', shuffle: '随机' },
  QUALITY_LABEL: {},
}))

const engineState = {
  isPlaying: ref(false),
  currentTime: ref(0),
  duration: ref(0),
  volume: ref(1),
  playbackRate: ref(1),
  isLoading: ref(false),
  audioElement: ref<HTMLAudioElement | null>(null) as any,
}

const engineCallbacks: { onEnded?: () => void, onTimeUpdate?: (time: number) => void } = {}

const fakeEngine = {
  audioElement: engineState.audioElement,
  isPlaying: engineState.isPlaying,
  currentTime: engineState.currentTime,
  duration: engineState.duration,
  volume: engineState.volume,
  playbackRate: engineState.playbackRate,
  isLoading: engineState.isLoading,
  loadAudio: vi.fn(async () => {
    engineState.audioElement.value = { src: 'x', pause: () => {} } as any
  }),
  play: vi.fn(async () => {
    engineState.isPlaying.value = true
    return true
  }),
  pause: vi.fn(() => {
    engineState.isPlaying.value = false
  }),
  stop: vi.fn(() => {
    engineState.isPlaying.value = false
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

vi.mock('@zplayer/app-core/uni-shim/ui', () => ({ showToast: vi.fn() }))
vi.mock('@/utils/webdav', () => ({ scheduleDataSync: vi.fn() }))
vi.mock('@/utils/music-download', () => ({ getLocalPlayUrl: vi.fn(() => '') }))
vi.mock('@/stores/music-download', () => ({
  useMusicDownloadStore: () => ({ isDownloaded: vi.fn(() => false) }),
}))
vi.mock('./useDesktopLyric', () => ({
  useDesktopLyric: () => ({ syncVisibility: vi.fn() }),
}))

import { useMusicPlayer } from './useMusicPlayer'
import {
  getActiveMediaSessionKey,
  getActivePlayer,
  pauseOthers,
  registerPlayer,
} from './media-session'

function makeSong(): any {
  return { id: 's1', source: 'netease', title: '测试歌', artist: '歌手', isCollection: false, duration: 0, cover: '' }
}

function resetState() {
  musicStoreMock.currentSong = null
  musicStoreMock.playlist = []
  musicStoreMock.playing = false
  musicStoreMock.duration = 0
  musicStoreMock.currentTime = 0
  musicStoreMock.play.mockClear()
  musicStoreMock.setPlaying.mockClear()
  musicStoreMock.setStreamUrl.mockClear()
  musicStoreMock.updateTime.mockClear()
  musicStoreMock.updateDuration.mockClear()

  fakeEngine.loadAudio.mockClear()
  fakeEngine.play.mockClear()
  fakeEngine.pause.mockClear()
  fakeEngine.stop.mockClear()
  fakeEngine.seek.mockClear()
  fakeEngine.setVolume.mockClear()
  engineState.isPlaying.value = false
  engineState.currentTime.value = 0
  engineState.duration.value = 0
  engineState.volume.value = 1
  engineState.audioElement.value = null
  // 注意：engineCallbacks 不清 —— useMusicPlayer 是模块级单例，createPlayer 只跑一次，
  // 回调对象在首个用例创建时注入，清掉会让后续用例拿不到 onEnded。

  if ((globalThis as any).navigator?.mediaSession) {
    ;(globalThis as any).navigator.mediaSession.metadata = null
    ;(globalThis as any).navigator.mediaSession.playbackState = 'none'
  }
}

describe('useMusicPlayer 门面（睡眠定时器 / pauseForTts / stopForSleep / 播放仲裁）', () => {
  beforeEach(() => {
    // Node ≥21 有全局 navigator 但无 mediaSession / MediaMetadata（test-setup 只在
    // navigator 缺失时垫），updateMediaSession 的 'mediaSession' in navigator 守卫
    // 一旦放行就会 new MediaMetadata —— 这里补齐两件套。
    const nav = (globalThis as any).navigator
    if (nav && !nav.mediaSession) {
      nav.mediaSession = {
        metadata: null,
        playbackState: 'none',
        setActionHandler: vi.fn(),
        setPositionState: vi.fn(),
      }
    }
    if (typeof (globalThis as any).MediaMetadata === 'undefined') {
      ;(globalThis as any).MediaMetadata = class {
        title = ''
        artist = ''
        album = ''
        artwork: any[] = []
        constructor(init: any = {}) { Object.assign(this, init) }
      }
    }
    resetState()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('pauseForTts：真播中 → 引擎真暂停 + store playing=false + MediaSession 同步 paused', () => {
    const p = useMusicPlayer()
    musicStoreMock.currentSong = makeSong()
    musicStoreMock.playing = true
    engineState.isPlaying.value = true

    p.pauseForTts()

    expect(fakeEngine.pause).toHaveBeenCalledOnce()
    expect(musicStoreMock.playing).toBe(false)
    expect((globalThis as any).navigator.mediaSession.playbackState).toBe('paused')
  })

  it('pauseForTts：未在播 → no-op（不误触引擎 / MediaSession）', () => {
    const p = useMusicPlayer()
    p.pauseForTts()
    expect(fakeEngine.pause).not.toHaveBeenCalled()
  })

  it('stopForSleep：整停引擎 + store + MediaSession 同步', () => {
    const p = useMusicPlayer()
    musicStoreMock.currentSong = makeSong()
    musicStoreMock.playing = true
    engineState.isPlaying.value = true

    p.stopForSleep()

    expect(fakeEngine.stop).toHaveBeenCalledOnce()
    expect(musicStoreMock.playing).toBe(false)
    expect((globalThis as any).navigator.mediaSession.playbackState).toBe('paused')
  })

  it('setSleepTimer(15)：到点整停一次后定时器自清', () => {
    vi.useFakeTimers()
    const p = useMusicPlayer()
    musicStoreMock.currentSong = makeSong()
    musicStoreMock.playing = true

    p.setSleepTimer(15)
    expect(p.sleepRemaining.value).toBe(15)

    vi.advanceTimersByTime(30 * 60_000)

    expect(fakeEngine.stop).toHaveBeenCalledOnce()
    expect(musicStoreMock.playing).toBe(false)
    expect(p.sleepRemaining.value).toBe(0)
  })

  it('setSleepTimer(null) 取消定时：到点不再触发', () => {
    vi.useFakeTimers()
    const p = useMusicPlayer()
    p.setSleepTimer(15)
    p.setSleepTimer(null)

    vi.advanceTimersByTime(60 * 60_000)

    expect(fakeEngine.stop).not.toHaveBeenCalled()
    expect(p.sleepRemaining.value).toBe(0)
  })

  it('setSleepTimer(-1) 播完本曲：handleEnded 拦截整停，不切下一首', () => {
    const p = useMusicPlayer()
    musicStoreMock.currentSong = makeSong()
    musicStoreMock.playing = true
    p.setSleepTimer(-1)
    expect(p.sleepRemaining.value).toBe(-1)

    engineCallbacks.onEnded?.()

    expect(fakeEngine.stop).toHaveBeenCalledOnce()
    expect(musicStoreMock.playing).toBe(false)
    expect(musicStoreMock.play).not.toHaveBeenCalled()
  })

  it('setSleepTimer(0) 关闭播完本曲：handleEnded 走常规连播路径', () => {
    const p = useMusicPlayer()
    p.setSleepTimer(-1)
    p.setSleepTimer(0)

    engineCallbacks.onEnded?.()

    expect(fakeEngine.stop).not.toHaveBeenCalled()
    expect(p.sleepRemaining.value).toBe(0)
  })

  it('播放仲裁集成：pauseOthers("tts") → music controller 让位（pauseForTts 语义）', () => {
    const p = useMusicPlayer()
    musicStoreMock.currentSong = makeSong()
    musicStoreMock.playing = true
    engineState.isPlaying.value = true

    pauseOthers('tts')

    expect(fakeEngine.pause).toHaveBeenCalledOnce()
    expect(musicStoreMock.playing).toBe(false)
  })

  it('playing watch：music 真播 → 其它播放器按规则表让位（audio stop / tts pause）', async () => {
    useMusicPlayer()
    const audioStop = vi.fn()
    const ttsPause = vi.fn()
    registerPlayer('audio', { isActive: () => true, pause: vi.fn(), stop: audioStop })
    registerPlayer('tts', { isActive: () => true, pause: ttsPause, stop: vi.fn() })

    musicStoreMock.playing = true
    await nextTick()

    expect(audioStop).toHaveBeenCalledOnce()
    expect(ttsPause).toHaveBeenCalledOnce()

    musicStoreMock.playing = false
    await nextTick()
    expect(audioStop).toHaveBeenCalledOnce()
  })

  it('playSong：入口 requestFocus 接管 Media Session + 成功后 playbackState=playing', async () => {
    const p = useMusicPlayer()
    const song = makeSong()

    await p.playSong(song, [song])

    expect(getActiveMediaSessionKey()).toBe('music')
    expect(fakeEngine.loadAudio).toHaveBeenCalledWith('https://stream.example/url')
    expect(fakeEngine.play).toHaveBeenCalledOnce()
    expect((globalThis as any).navigator.mediaSession.playbackState).toBe('playing')
  })

  it('nudgeVolume：经 arbiter 活跃控制器在当前音量上步进并夹紧到 [0,1]（App 全局快捷键路径）', () => {
    useMusicPlayer()
    engineState.volume.value = 0.8
    getActivePlayer()?.nudgeVolume?.(0.05)
    // 0.8 + 0.05 = 0.8500000000000001（浮点），公式与原 App.vue 快捷键完全一致，只验夹紧不验舍入
    expect(fakeEngine.setVolume.mock.lastCall?.[0]).toBeCloseTo(0.85)

    engineState.volume.value = 0.98
    getActivePlayer()?.nudgeVolume?.(0.05)
    expect(fakeEngine.setVolume).toHaveBeenLastCalledWith(1)
  })
})
