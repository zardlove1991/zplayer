import { defineStore } from 'pinia'
import type { MusicSong } from '@/adapters/music/types'

export interface MusicPlayState {
  currentSong: MusicSong | null
  playlist: MusicSong[]
  playing: boolean
  currentTime: number
  duration: number
}

export const useMusicStore = defineStore('music', () => {
  const currentSong = shallowRef<MusicSong | null>(null)
  const playlist = ref<MusicSong[]>([])
  const playing = ref(false)
  const currentTime = ref(0)
  const duration = ref(0)
  const streamUrl = ref('')
  const lyricText = ref('')

  function play(song: MusicSong, list?: MusicSong[]) {
    currentSong.value = song
    playing.value = true
    currentTime.value = 0
    duration.value = 0
    lyricText.value = ''
    if (list)
      playlist.value = list
  }

  function togglePlay() {
    playing.value = !playing.value
  }

  function setPlaying(val: boolean) {
    playing.value = val
  }

  function updateTime(time: number) {
    currentTime.value = time
  }

  function updateDuration(dur: number) {
    duration.value = dur
  }

  function setStreamUrl(url: string) {
    streamUrl.value = url
  }

  function setLyric(text: string) {
    lyricText.value = text
  }

  function next(): MusicSong | null {
    if (!currentSong.value || !playlist.value.length) return null
    const idx = playlist.value.findIndex(s => s.id === currentSong.value!.id && s.source === currentSong.value!.source)
    if (idx < 0 || idx >= playlist.value.length - 1) return null
    const nextSong = playlist.value[idx + 1]
    play(nextSong)
    return nextSong
  }

  function prev(): MusicSong | null {
    if (!currentSong.value || !playlist.value.length) return null
    const idx = playlist.value.findIndex(s => s.id === currentSong.value!.id && s.source === currentSong.value!.source)
    if (idx <= 0) return null
    const prevSong = playlist.value[idx - 1]
    play(prevSong)
    return prevSong
  }

  return {
    currentSong,
    playlist,
    playing,
    currentTime,
    duration,
    streamUrl,
    lyricText,
    play,
    togglePlay,
    setPlaying,
    updateTime,
    updateDuration,
    setStreamUrl,
    setLyric,
    next,
    prev,
  }
}, {
  persist: true,
})
