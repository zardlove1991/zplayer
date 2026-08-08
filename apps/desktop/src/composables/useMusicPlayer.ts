import { watch } from 'vue'
import { useMusicStore, useMusicFavoriteStore, useMusicHistoryStore, getMusicAdapter } from '@zplayer/shared/music'
import type { MusicSong, PlayMode } from '@zplayer/shared/music'
import { useAudioEngine } from './useAudioEngine'
import { showToast } from '@/uni-shim/ui'
import { scheduleDataSync } from '@/utils/webdav'

let instance: ReturnType<typeof createPlayer> | null = null

const FALLBACK_PRIORITY = ['kuwo', 'kugou', 'migu', 'netease', 'qianqian', 'bilibili']

function normalizeTitle(s: string): string {
  return (s || '').trim().toLowerCase().replace(/\s*[(（].*$/, '').trim()
}

function matchSong(candidates: MusicSong[], original: MusicSong, strict = true): MusicSong | undefined {
  const ot = normalizeTitle(original.title)
  if (!ot) return undefined
  const primaryArtist = (original.artist || '').split(/[,/，、&]/)[0].trim().toLowerCase()

  if (!strict) {
    const containsTitle = candidates.filter(c => normalizeTitle(c.title).includes(ot))
    if (!containsTitle.length) return undefined
    if (!primaryArtist) return containsTitle[0]
    return containsTitle.find(c =>
      normalizeTitle(c.title).includes(primaryArtist)
      || (c.artist || '').toLowerCase().includes(primaryArtist),
    ) || containsTitle[0]
  }

  const titleExact = candidates.filter(c => normalizeTitle(c.title) === ot)
  if (!titleExact.length) return undefined
  return titleExact.find((c) => {
    if (primaryArtist && !(c.artist || '').toLowerCase().includes(primaryArtist)) return false
    if (original.duration > 0 && c.duration > 0 && Math.abs(c.duration - original.duration) > 15) return false
    return true
  })
}

async function tryCrossSource(song: MusicSong): Promise<{ song: MusicSong, url: string } | null> {
  if (song.isCollection) return null
  if (!song.title) return null
  const primaryArtist = (song.artist || '').split(/[,/，、&]/)[0].trim()
  const keyword = primaryArtist ? `${song.title} ${primaryArtist}` : song.title

  const adapters = FALLBACK_PRIORITY
    .map(src => getMusicAdapter(src))
    .filter((ad): ad is NonNullable<typeof ad> => !!ad && ad.source !== song.source)

  if (!adapters.length) return null

  // 竞速模式：所有源同时发起搜索，任一源率先匹配成功 + 拿到播放地址即返回。
  // 不再用 Promise.all 等最慢的源（可能 timeout 12s），大幅减少用户感知的卡顿。
  return new Promise((resolve) => {
    let remaining = adapters.length
    let resolved = false
    const done = () => { if (!resolved && --remaining === 0) resolve(null) }

    for (const ad of adapters) {
      ad.search(keyword)
        .then(async (songs) => {
          if (resolved) return
          if (!songs.length) { done(); return }
          const match = matchSong(songs, song, ad.source !== 'bilibili')
          if (!match) { done(); return }
          try {
            const url = await ad.getStreamUrl(match.id)
            if (url && !resolved) {
              resolved = true
              resolve({ song: { ...match }, url })
            }
          }
          catch {}
          done()
        })
        .catch(done)
    }
  })
}

function createPlayer() {
  const musicStore = useMusicStore()
  const favoriteStore = useMusicFavoriteStore()
  const historyStore = useMusicHistoryStore()

  const engine = useAudioEngine({
    onEnded: () => handleEnded(),
    onTimeUpdate: (time) => musicStore.updateTime(time),
  })

  // 时长同步：audio loadedmetadata 后 engine.duration 更新，同步到 store 供进度条百分比计算
  watch(() => engine.duration.value, (d) => {
    if (d > 0) musicStore.updateDuration(d)
  })

  // 音量持久化：store ↔ engine 双向同步
  engine.setVolume(musicStore.volume)
  watch(() => musicStore.volume, (v) => engine.setVolume(v))
  watch(() => engine.volume.value, (v) => { if (Math.abs(v - musicStore.volume) > 0.01) musicStore.volume = v })

  async function playSong(song: MusicSong, list?: MusicSong[]) {
    if (song.isCollection) {
      showToast({ title: '请进入合集详情页选择分P', icon: 'warning' })
      return
    }

    musicStore.play(song, list)

    // 1. 原源取播放地址
    let streamUrl = ''
    let lyricSong: MusicSong = song
    const adapter = getMusicAdapter(song.source)
    if (adapter) {
      try {
        const url = await adapter.getStreamUrl(song.id)
        if (url) streamUrl = url
      }
      catch {}
    }

    // 2. 原源失败 → 跨源换源兜底
    if (!streamUrl) {
      const fallback = await tryCrossSource(song)
      if (fallback) {
        streamUrl = fallback.url
        lyricSong = fallback.song
        const name = getMusicAdapter(fallback.song.source)?.getDisplayName() || fallback.song.source
        showToast({ title: `已切换到${name}`, icon: 'info' })
      }
    }

    // 3. 仍无地址 → 放弃
    if (!streamUrl) {
      musicStore.setPlaying(false)
      showToast({ title: '无法获取播放地址', icon: 'error' })
      return
    }

    // 4. 播放
    try {
      musicStore.setStreamUrl(streamUrl)
      await engine.loadAudio(streamUrl)
      await engine.play()
      historyStore.add(song)
      scheduleDataSync()
    }
    catch (e: any) {
      showToast({ title: `播放失败: ${e.message || '未知错误'}`, icon: 'error' })
      musicStore.setPlaying(false)
    }

    // 5. 歌词用实际播放源
    getMusicAdapter(lyricSong.source)?.getLyrics(lyricSong.id)
      .then(lyric => musicStore.lyricText = lyric)
      .catch(() => {})
  }

  function togglePlay() {
    if (!musicStore.currentSong) return
    if (engine.isPlaying.value) {
      engine.pause()
      musicStore.setPlaying(false)
    }
    else {
      engine.play()
      musicStore.setPlaying(true)
    }
  }

  function seekTo(time: number) {
    engine.seek(time)
    musicStore.updateTime(time)
  }

  function stopMusic() {
    engine.stop()
    musicStore.setPlaying(false)
    musicStore.currentSong = null
  }

  function next() {
    const { currentSong, playlist, playMode } = musicStore
    if (!currentSong || !playlist.length) return
    const idx = playlist.findIndex(s => s.id === currentSong.id && s.source === currentSong.source)
    let nextIdx: number
    if (playMode === 'shuffle') {
      nextIdx = Math.floor(Math.random() * playlist.length)
    }
    else if (playMode === 'repeat-one') {
      nextIdx = idx
    }
    else {
      nextIdx = idx + 1
      if (nextIdx >= playlist.length) nextIdx = 0
    }
    playSong(playlist[nextIdx], playlist)
  }

  function prev() {
    const { currentSong, playlist } = musicStore
    if (!currentSong || !playlist.length) return
    let idx = playlist.findIndex(s => s.id === currentSong.id && s.source === currentSong.source)
    if (idx <= 0) idx = playlist.length - 1
    else idx = idx - 1
    playSong(playlist[idx], playlist)
  }

  function cyclePlayMode() {
    const modes: PlayMode[] = ['sequence', 'repeat-one', 'shuffle']
    const idx = modes.indexOf(musicStore.playMode)
    musicStore.playMode = modes[(idx + 1) % modes.length]
  }

  function handleEnded() {
    const { playMode, currentSong } = musicStore
    if (playMode === 'repeat-one' && currentSong) {
      engine.seek(0)
      engine.play().catch(() => {})
    }
    else {
      next()
    }
  }

  async function loadLyrics(song: MusicSong) {
    try {
      const adapter = getMusicAdapter(song.source)
      if (adapter?.getLyrics) {
        const raw = await adapter.getLyrics(song.id)
        musicStore.lyricText = raw
      }
    }
    catch {
      musicStore.lyricText = ''
    }
  }

  return {
    engine,
    musicStore,
    favoriteStore,
    historyStore,
    playSong,
    togglePlay,
    seekTo,
    stopMusic,
    next,
    prev,
    cyclePlayMode,
    loadLyrics,
  }
}

export function useMusicPlayer() {
  if (!instance) instance = createPlayer()
  return instance
}
