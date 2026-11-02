import { describe, expect, it, beforeEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { createPersistedState } from 'pinia-plugin-persistedstate'
import { createApp, nextTick } from 'vue'
import { useMusicStore } from '../stores/music'
import type { MusicSong } from '../adapters/types'

const mkSong = (o: Partial<MusicSong> = {}): MusicSong => ({
  id: '1',
  title: 'song',
  artist: 'artist',
  album: 'album',
  cover: '',
  duration: 300,
  source: 'kuwo',
  ...o,
})

function createPersistedMusicStore(fromStorage: Record<string, unknown> | null = null) {
  const storage = {
    getItem: vi.fn(() => (fromStorage ? JSON.stringify(fromStorage) : null)),
    setItem: vi.fn(),
  }
  const pinia = createPinia().use(createPersistedState({ storage }))
  createApp({}).use(pinia)
  setActivePinia(pinia)
  const store = useMusicStore()
  return { store, storage }
}

describe('music play store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('keeps currentTime reactive without putting it in persisted state', async () => {
    const { store, storage } = createPersistedMusicStore()
    const song = mkSong()

    store.play(song)
    await nextTick()
    storage.setItem.mockClear()

    store.updateTime(1)
    store.updateTime(2)
    store.currentTime = 3
    await nextTick()

    expect(store.currentTime).toBe(3)
    expect(Object.keys(store.$state)).not.toContain('currentTime')
    expect(storage.setItem).not.toHaveBeenCalled()
  })

  it('restores legacy currentTime through hydrate while persisting only resumePosition', async () => {
    const song = mkSong()
    const { store, storage } = createPersistedMusicStore({
      currentSong: song,
      playlist: [song],
      currentTime: 42,
      resumePosition: 20,
    })

    expect(store.currentTime).toBe(42)
    expect(store.resumePosition).toBe(20)
    expect(Object.keys(store.$state)).not.toContain('currentTime')

    store.setPlaying(true)
    await nextTick()
    expect(JSON.parse(storage.setItem.mock.lastCall![1] as string)).toEqual({
      currentSong: song,
      playlist: [song],
      playing: true,
      preferredQuality: 'standard',
      normalizeVolume: false,
      resumePosition: 20,
      playMode: 'sequence',
      volume: 1,
      lyricFontSize: 16,
      lyricOffset: 0,
      lyric3dTilt: false,
    })
  })

  it('saves the resume position at most once every five seconds', async () => {
    const { store, storage } = createPersistedMusicStore()
    store.play(mkSong())
    storage.setItem.mockClear()

    store.updateTime(1)
    store.updateTime(4.9)
    expect(store.resumePosition).toBe(0)

    store.updateTime(5)
    expect(store.resumePosition).toBe(5)
    storage.setItem.mockClear()

    store.updateTime(9.9)
    expect(store.resumePosition).toBe(5)
    expect(storage.setItem).not.toHaveBeenCalled()

    store.updateTime(10)
    expect(store.resumePosition).toBe(10)
    await nextTick()
    expect(storage.setItem).toHaveBeenCalledTimes(1)
  })

  it('resets progress bookkeeping when switching songs or stopping', () => {
    const { store } = createPersistedMusicStore()
    store.play(mkSong({ id: 'a' }))
    store.updateTime(12)
    expect(store.resumePosition).toBe(12)

    store.play(mkSong({ id: 'b' }))
    expect(store.currentTime).toBe(0)
    expect(store.resumePosition).toBe(0)

    store.updateTime(12)
    store.stop()
    expect(store.currentSong).toBeNull()
    expect(store.currentTime).toBe(0)
    expect(store.resumePosition).toBe(0)
  })

  it('normalizes invalid progress values', () => {
    const { store } = createPersistedMusicStore()
    store.play(mkSong())

    store.updateTime(Number.NaN)
    expect(store.currentTime).toBe(0)
    store.updateTime(Number.POSITIVE_INFINITY)
    expect(store.currentTime).toBe(0)
    store.updateTime(-1)
    expect(store.currentTime).toBe(0)

    store.setResumePosition(Number.NaN)
    expect(store.resumePosition).toBe(0)
    store.setResumePosition(Number.POSITIVE_INFINITY)
    expect(store.resumePosition).toBe(0)
    store.setResumePosition(-1)
    expect(store.resumePosition).toBe(0)
  })
})
