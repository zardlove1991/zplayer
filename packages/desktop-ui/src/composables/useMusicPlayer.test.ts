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
  cyclePlayMode: vi.fn(() => {
    const order = ['sequence', 'repeat-one', 'shuffle']
    const idx = order.indexOf(musicStoreMock.playMode)
    musicStoreMock.playMode = order[(idx + 1) % order.length]
    return musicStoreMock.playMode
  }),
  // store 队列算术镜像（真实实现在 shared stores/music.ts，三端 C9 起共用）。
  // 门面 next/prev/handleEnded 的接线测试需要它有真实语义。
  next: vi.fn(() => {
    const { currentSong, playlist } = musicStoreMock
    if (!currentSong || !playlist.length) return null
    const idx = playlist.findIndex((s: any) => s.id === currentSong.id && s.source === currentSong.source)
    if (idx < 0 || idx >= playlist.length - 1) return null
    return playlist[idx + 1]
  }),
  prev: vi.fn(() => {
    const { currentSong, playlist } = musicStoreMock
    if (!currentSong || !playlist.length) return null
    const idx = playlist.findIndex((s: any) => s.id === currentSong.id && s.source === currentSong.source)
    if (idx <= 0) return null
    return playlist[idx - 1]
  }),
  pickNext: vi.fn(({ auto }: { auto: boolean }) => {
    const { currentSong, playlist, playMode } = musicStoreMock
    if (!currentSong || !playlist.length) return null
    if (playMode === 'repeat-one' && auto) return currentSong
    if (playMode === 'shuffle') {
      if (playlist.length === 1) return currentSong
      const pool = playlist.filter((s: any) => !(s.id === currentSong.id && s.source === currentSong.source))
      if (!pool.length) return currentSong
      return pool[Math.floor(Math.random() * pool.length)]
    }
    return musicStoreMock.next()
  }),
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
  // C9 收编：跨源兜底上移 shared，门面经此接线；isSameSong 给真实实现（纯比较）
  tryCrossSource: vi.fn(async () => null),
  isSameSong: (a: any, b: any) => a.id === b.id && a.source === b.source,
  PLAY_MODE_LABEL: { sequence: '顺序', 'repeat-one': '单曲', shuffle: '随机' },
  QUALITY_LABEL: {},
  // T5 音量合成器接线存根：方法全部 no-op，setUser 转发 apply 保持「setUser → engine.setVolume」链路可断言
  createVolumeController: (apply: (v: number) => void) => ({
    setUser: (v: number) => apply(v),
    setTrackGain: () => {},
    setNormalize: () => {},
    fadeTo: () => {},
    cancelFade: () => {},
    currentVolume: () => 1,
    applyNow: () => apply(1),
    dispose: () => {},
  }),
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
import { fetchLyricsWithFallback, getMusicAdapter, tryCrossSource } from '@zplayer/shared/music'
import { showToast } from '@zplayer/app-core/uni-shim/ui'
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
  musicStoreMock.playMode = 'sequence'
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

  it('playSong：song.url 直链直接起播，不走 adapter / 跨源 / 歌词', async () => {
    const p = useMusicPlayer()
    vi.mocked(getMusicAdapter).mockClear()
    vi.mocked(tryCrossSource).mockClear()
    vi.mocked(fetchLyricsWithFallback).mockClear()
    const song: any = {
      ...makeSong(),
      id: 'dav:acc1:/song.mp3',
      source: 'webdav',
      url: 'http://127.0.0.1:1234/dav?token=t&path=%2Fsong.mp3',
    }

    await p.playSong(song, [song])

    expect(fakeEngine.loadAudio).toHaveBeenCalledWith(song.url)
    // 直链歌曲没有音乐源可取流 / 兜底 / 搜歌词——乱搜只会白打网络
    expect(getMusicAdapter).not.toHaveBeenCalled()
    expect(tryCrossSource).not.toHaveBeenCalled()
    expect(fetchLyricsWithFallback).not.toHaveBeenCalled()
  })

  it('playSong：直链歌曲带刮削歌词时直接 setLyric，仍不发起适配器搜索', async () => {
    const p = useMusicPlayer()
    vi.mocked(musicStoreMock.setLyric).mockClear()
    vi.mocked(fetchLyricsWithFallback).mockClear()
    const song: any = {
      ...makeSong(),
      id: 'dav:acc1:/song.flac',
      source: 'webdav',
      url: 'http://127.0.0.1:1234/dav?token=t&path=%2Fsong.flac',
      lyricText: '[00:00.00]刮到的歌词',
      lyricTranslation: '翻译',
    }

    await p.playSong(song, [song])

    expect(musicStoreMock.setLyric).toHaveBeenCalledWith('[00:00.00]刮到的歌词', '翻译', undefined)
    expect(fetchLyricsWithFallback).not.toHaveBeenCalled()
  })

  it('nudgeVolume 外部音量走 user 因子（musicStore.volume）——引擎空间直写塌缩回归锁', () => {
    useMusicPlayer()
    musicStoreMock.volume = 0.8
    getActivePlayer()?.nudgeVolume?.(0.05)
    expect(musicStoreMock.volume).toBeCloseTo(0.85)
    getActivePlayer()?.nudgeVolume?.(10)
    expect(musicStoreMock.volume).toBe(1) // clamp high
    getActivePlayer()?.nudgeVolume?.(-10)
    expect(musicStoreMock.volume).toBe(0) // clamp low
  })
})

describe('useMusicPlayer 队列算术接线 + 跨源兜底接线（C9 收编）', () => {
  beforeEach(() => {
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
    vi.mocked(showToast).mockClear()
    vi.mocked(tryCrossSource).mockClear()
  })

  it('手动下一首（顺序中间）→ 播下一首', () => {
    const p = useMusicPlayer()
    const songs = [makeSong(), { ...makeSong(), id: 's2' }, { ...makeSong(), id: 's3' }]
    musicStoreMock.playlist = songs
    musicStoreMock.currentSong = songs[0]

    p.next()

    expect(musicStoreMock.play).toHaveBeenCalledWith(songs[1], expect.anything())
  })

  it('随机模式不重摇当前曲（C9 bug① 回归：Math.random=0 旧实现会命中当前曲）', () => {
    const p = useMusicPlayer()
    const s1 = makeSong()
    const s2 = { ...makeSong(), id: 's2' }
    musicStoreMock.playlist = [s1, s2]
    musicStoreMock.currentSong = s1
    musicStoreMock.playMode = 'shuffle'
    const spy = vi.spyOn(Math, 'random').mockReturnValue(0)

    p.next()
    spy.mockRestore()

    expect(musicStoreMock.play).toHaveBeenCalledWith(s2, expect.anything())
  })

  it('repeat-one 手动下一首进顺序下一首，不再原地踏步（C9 bug② 回归）', () => {
    const p = useMusicPlayer()
    const s1 = makeSong()
    const s2 = { ...makeSong(), id: 's2' }
    musicStoreMock.playlist = [s1, s2]
    musicStoreMock.currentSong = s1
    musicStoreMock.playMode = 'repeat-one'

    p.next()

    expect(musicStoreMock.play).toHaveBeenCalledWith(s2, expect.anything())
  })

  it('顺序末尾手动下一首：无动作不环绕（与 mobile 对齐）', () => {
    const p = useMusicPlayer()
    musicStoreMock.playlist = [makeSong()]
    musicStoreMock.currentSong = musicStoreMock.playlist[0]
    musicStoreMock.playMode = 'sequence'

    p.next()

    expect(musicStoreMock.play).not.toHaveBeenCalled()
  })

  it('首曲手动上一首：无动作不环绕（与 mobile 对齐）', () => {
    const p = useMusicPlayer()
    const s1 = makeSong()
    const s2 = { ...makeSong(), id: 's2' }
    musicStoreMock.playlist = [s1, s2]
    musicStoreMock.currentSong = s1

    p.prev()

    expect(musicStoreMock.play).not.toHaveBeenCalled()
  })

  it('cyclePlayMode 委托 store（删除门面本地 modes 数组副本）', () => {
    const p = useMusicPlayer()
    musicStoreMock.playMode = 'sequence'
    p.cyclePlayMode()
    expect(musicStoreMock.playMode).toBe('repeat-one')
  })

  it('handleEnded：repeat-one 自然播完 seek(0) 重播，不重新取流', () => {
    const p = useMusicPlayer()
    musicStoreMock.currentSong = makeSong()
    musicStoreMock.playlist = [makeSong()]
    musicStoreMock.playMode = 'repeat-one'

    engineCallbacks.onEnded?.()

    expect(fakeEngine.seek).toHaveBeenCalledWith(0)
    expect(fakeEngine.play).toHaveBeenCalledOnce()
    expect(musicStoreMock.play).not.toHaveBeenCalled()
    expect(fakeEngine.loadAudio).not.toHaveBeenCalled()
  })

  it('handleEnded：顺序中间自动连播下一首（随机模式同路径）', () => {
    const p = useMusicPlayer()
    const s1 = makeSong()
    const s2 = { ...makeSong(), id: 's2' }
    musicStoreMock.playlist = [s1, s2]
    musicStoreMock.currentSong = s1
    musicStoreMock.playMode = 'sequence'

    engineCallbacks.onEnded?.()

    expect(musicStoreMock.play).toHaveBeenCalledWith(s2, expect.anything())
  })

  it('handleEnded：顺序末尾 → 干净停止 setPlaying(false)，不环绕（与 mobile 对齐）', () => {
    const p = useMusicPlayer()
    musicStoreMock.currentSong = makeSong()
    musicStoreMock.playlist = [makeSong()]
    musicStoreMock.playMode = 'sequence'

    engineCallbacks.onEnded?.()

    expect(musicStoreMock.setPlaying).toHaveBeenCalledWith(false)
    expect(musicStoreMock.play).not.toHaveBeenCalled()
  })

  it('playSong 原源失败 → shared tryCrossSource 兜底接线（URL/提示/歌词源跟随）', async () => {
    const p = useMusicPlayer()
    const song = makeSong()
    const fallbackSong = { ...makeSong(), id: 'fb1', source: 'kuwo' }
    vi.mocked(getMusicAdapter).mockImplementationOnce(() => ({
      source: 'netease',
      getDisplayName: () => 'netease',
      getStreamUrl: vi.fn(async () => ''),
    }) as any)
    vi.mocked(tryCrossSource).mockResolvedValueOnce({ song: fallbackSong, url: 'https://fallback.example/url' })

    await p.playSong(song, [song])

    expect(tryCrossSource).toHaveBeenCalledWith(song, 'high')
    expect(fakeEngine.loadAudio).toHaveBeenCalledWith('https://fallback.example/url')
    expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringContaining('已切换到') }))
    expect(fetchLyricsWithFallback).toHaveBeenCalledWith(fallbackSong)
  })

  it('playSong 并发竞态：慢的旧请求解析完成后不得劫持新歌（requestId 守卫，TV 版同款）', async () => {
    const p = useMusicPlayer()
    const songA = { ...makeSong(), id: 'A' }
    const songB = { ...makeSong(), id: 'B' }
    let releaseA!: (url: string) => void
    const gate = new Promise<string>((r) => { releaseA = r })
    // A 的原源取流挂起在 gate；B 立即成功（C9 后兜底等待窗口秒级，守卫必须掐断迟到链）
    vi.mocked(getMusicAdapter).mockImplementation(() => ({
      source: 'netease',
      getDisplayName: () => 'netease',
      getStreamUrl: vi.fn(async (songId: string) => (songId === 'A' ? gate : 'https://b.example/url')),
    }) as any)
    try {
      const pa = p.playSong(songA, [songA, songB])
      const pb = p.playSong(songB, [songA, songB])
      await pb

      expect(fakeEngine.loadAudio).toHaveBeenCalledWith('https://b.example/url')

      releaseA('https://a.example/url')
      await pa

      expect(fakeEngine.loadAudio).not.toHaveBeenCalledWith('https://a.example/url')
      expect(musicStoreMock.setStreamUrl).toHaveBeenLastCalledWith('https://b.example/url')
      expect(fakeEngine.play).toHaveBeenCalledOnce()
    }
    finally {
      // 恢复默认桩，避免污染后续用例
      vi.mocked(getMusicAdapter).mockImplementation(() => ({
        source: 'kuwo',
        getDisplayName: () => 'kuwo',
        getStreamUrl: vi.fn(async () => 'https://stream.example/url'),
      }) as any)
    }
  })

  it('stopMusic/stopForSleep 使在途 playSong 过期：睡眠到点后迟到的兜底不得再起播', async () => {
    const p = useMusicPlayer()
    const songA = { ...makeSong(), id: 'A' }
    let releaseA!: (url: string) => void
    const gate = new Promise<string>((r) => { releaseA = r })
    vi.mocked(getMusicAdapter).mockImplementation(() => ({
      source: 'netease',
      getDisplayName: () => 'netease',
      getStreamUrl: vi.fn(async (songId: string) => (songId === 'A' ? gate : 'https://stream.example/url')),
    }) as any)
    try {
      const pa = p.playSong(songA, [songA])

      p.stopForSleep()
      releaseA('https://stream.example/url')
      await pa

      // 整停后迟到解析：不得 loadAudio / 不得置 playing
      expect(fakeEngine.loadAudio).not.toHaveBeenCalled()
      expect(musicStoreMock.playing).toBe(false)
    }
    finally {
      vi.mocked(getMusicAdapter).mockImplementation(() => ({
        source: 'kuwo',
        getDisplayName: () => 'kuwo',
        getStreamUrl: vi.fn(async () => 'https://stream.example/url'),
      }) as any)
    }
  })
})
