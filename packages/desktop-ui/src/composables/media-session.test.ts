import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  activateMediaSession,
  bindMediaSessionController,
  deactivateMediaSession,
  getActiveMediaSessionKey,
  getActivePlayer,
  pauseAll,
  pauseOthers,
  registerPlayer,
  requestFocus,
  resetMediaSessionDispatcherForTests,
  yieldTo,
} from './media-session'
import type { PlaybackArbiterController } from './media-session'

const handlers = new Map<string, (details?: any) => void>()

beforeEach(() => {
  handlers.clear()
  resetMediaSessionDispatcherForTests()
  ;(globalThis as any).navigator.mediaSession = {
    metadata: null,
    playbackState: 'none',
    setActionHandler: vi.fn((action: string, handler?: (details?: any) => void) => {
      handlers.set(action, handler ?? (() => {}))
    }),
    setPositionState: vi.fn(),
  }
})

describe('media session dispatcher', () => {
  it('routes actions to the active player', () => {
    const music = {
      togglePlay: vi.fn(),
      previousTrack: vi.fn(),
      nextTrack: vi.fn(),
      seekTo: vi.fn(),
    }
    const audio = {
      togglePlay: vi.fn(),
      previousTrack: vi.fn(),
      nextTrack: vi.fn(),
      seekTo: vi.fn(),
    }

    bindMediaSessionController('music', music)
    bindMediaSessionController('audio', audio)
    activateMediaSession('music')
    handlers.get('play')?.()
    handlers.get('previoustrack')?.()
    handlers.get('nexttrack')?.()
    handlers.get('seekto')?.({ seekTime: 12 })

    expect(music.togglePlay).toHaveBeenCalledOnce()
    expect(music.previousTrack).toHaveBeenCalledOnce()
    expect(music.nextTrack).toHaveBeenCalledOnce()
    expect(music.seekTo).toHaveBeenCalledWith(12)
    expect(audio.togglePlay).not.toHaveBeenCalled()

    activateMediaSession('audio')
    handlers.get('pause')?.()
    expect(audio.togglePlay).toHaveBeenCalledOnce()
    expect(music.togglePlay).toHaveBeenCalledOnce()
  })

  it('falls back to music after the active audio player stops', () => {
    const music = {
      togglePlay: vi.fn(),
      previousTrack: vi.fn(),
      nextTrack: vi.fn(),
      seekTo: vi.fn(),
    }
    const audio = {
      togglePlay: vi.fn(),
      previousTrack: vi.fn(),
      nextTrack: vi.fn(),
      seekTo: vi.fn(),
    }
    bindMediaSessionController('music', music)
    bindMediaSessionController('audio', audio)
    activateMediaSession('audio')
    deactivateMediaSession('audio')

    handlers.get('play')?.()
    expect(audio.togglePlay).not.toHaveBeenCalled()
    expect(music.togglePlay).toHaveBeenCalledOnce()
  })
})

// ─── 播放仲裁（playback arbiter）──────────────────────────────

function makeArbiterController(overrides: Partial<PlaybackArbiterController> = {}): PlaybackArbiterController {
  return {
    isActive: vi.fn(() => true),
    pause: vi.fn(),
    stop: vi.fn(),
    ...overrides,
  }
}

describe('playback arbiter', () => {
  let music: PlaybackArbiterController
  let audio: PlaybackArbiterController
  let tts: PlaybackArbiterController

  beforeEach(() => {
    music = makeArbiterController()
    audio = makeArbiterController()
    tts = makeArbiterController()
    registerPlayer('music', music)
    registerPlayer('audio', audio)
    registerPlayer('tts', tts)
  })

  it('规则表 music 行：pauseOthers("music") → tts pause + audio stop', () => {
    pauseOthers('music')
    expect(tts.pause).toHaveBeenCalledOnce()
    expect(audio.stop).toHaveBeenCalledOnce()
    expect(music.pause).not.toHaveBeenCalled()
    expect(music.stop).not.toHaveBeenCalled()
  })

  it('规则表 audio 行：pauseOthers("audio") → tts pause + music stop', () => {
    pauseOthers('audio')
    expect(tts.pause).toHaveBeenCalledOnce()
    expect(music.stop).toHaveBeenCalledOnce()
    expect(audio.pause).not.toHaveBeenCalled()
    expect(audio.stop).not.toHaveBeenCalled()
  })

  it('规则表 tts 行：pauseOthers("tts") → music pause，不打扰 audio（底栏形态互斥，维持现状）', () => {
    pauseOthers('tts')
    expect(music.pause).toHaveBeenCalledOnce()
    expect(audio.pause).not.toHaveBeenCalled()
    expect(audio.stop).not.toHaveBeenCalled()
    expect(tts.pause).not.toHaveBeenCalled()
  })

  it('isActive 守卫：未激活的对方不让位', () => {
    ;(tts.isActive as ReturnType<typeof vi.fn>).mockReturnValue(false)
    ;(audio.isActive as ReturnType<typeof vi.fn>).mockReturnValue(false)
    pauseOthers('music')
    expect(tts.pause).not.toHaveBeenCalled()
    expect(audio.stop).not.toHaveBeenCalled()
  })

  it('yieldTo：单条规则按表执行，表中无此对（如 yieldTo("tts","audio")）为 no-op', () => {
    yieldTo('music', 'tts')
    expect(tts.pause).toHaveBeenCalledOnce()
    expect(audio.stop).not.toHaveBeenCalled()

    yieldTo('tts', 'audio')
    expect(audio.pause).not.toHaveBeenCalled()
    expect(audio.stop).not.toHaveBeenCalled()
  })

  it('requestFocus：让位 + Media Session 接管（activeKey 切到 focus）', () => {
    expect(getActiveMediaSessionKey()).toBeNull()
    requestFocus('audio')
    expect(tts.pause).toHaveBeenCalledOnce()
    expect(music.stop).toHaveBeenCalledOnce()
    expect(getActiveMediaSessionKey()).toBe('audio')
    expect(getActivePlayer()).toBe(audio)
  })

  it('未注册 key 兜底：pauseOthers 不抛错、无副作用；requestFocus 不改 activeKey', () => {
    expect(() => pauseOthers('video')).not.toThrow()
    expect(() => yieldTo('music', 'video')).not.toThrow()
    expect(music.pause).not.toHaveBeenCalled()

    requestFocus('video')
    expect(getActiveMediaSessionKey()).toBeNull()
  })

  it('重复注册覆盖旧 controller（单例热更新场景）', () => {
    const music2 = makeArbiterController()
    registerPlayer('music', music2)
    pauseOthers('tts')
    expect(music2.pause).toHaveBeenCalledOnce()
    expect(music.pause).not.toHaveBeenCalled()
  })

  it('pauseAll：所有已注册播放器真暂停（boss-key 通道）', () => {
    pauseAll()
    expect(music.pause).toHaveBeenCalledOnce()
    expect(audio.pause).toHaveBeenCalledOnce()
    expect(tts.pause).toHaveBeenCalledOnce()
  })

  it('getActivePlayer 兜底：无 activeKey 时回退默认 music；媒体键仍路由默认播放器', () => {
    expect(getActivePlayer()).toBe(music)
    // music 未注册 togglePlay 能力 → 媒体键 no-op 不抛（可选能力）
    expect(() => handlers.get('play')?.()).not.toThrow()
    const musicWithToggle = makeArbiterController({ togglePlay: vi.fn() })
    registerPlayer('music', musicWithToggle)
    handlers.get('pause')?.()
    expect(musicWithToggle.togglePlay).toHaveBeenCalledOnce()
  })
})
