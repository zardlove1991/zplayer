import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  activateMediaSession,
  bindMediaSessionController,
  deactivateMediaSession,
  resetMediaSessionDispatcherForTests,
} from './media-session'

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
