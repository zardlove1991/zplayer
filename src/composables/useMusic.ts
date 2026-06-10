import { getMusicAdapter } from '@/adapters/music/factory'
import type { MusicSong } from '@/adapters/music/types'
import { useMusicStore } from '@/stores/music'
import { useMusicHistoryStore } from '@/stores/music-history'

let innerAudio: UniApp.InnerAudioContext | null = null

function proxyAudioUrl(url: string): string {
  // #ifdef H5
  if (url.startsWith('http://') || url.startsWith('https://')) {
    // Audio stream also needs proxy to bypass CORS in H5
    if (!url.includes('localhost') && !url.includes('127.0.0.1'))
      return `/__proxy/${url}`
  }
  // #endif
  // #ifndef H5
  return url
  // #endif
}

function ensureAudio(): UniApp.InnerAudioContext {
  if (!innerAudio) {
    innerAudio = uni.createInnerAudioContext()
    const store = useMusicStore()
    innerAudio.onTimeUpdate(() => {
      store.updateTime(innerAudio!.currentTime)
    })
    innerAudio.onEnded(() => {
      store.setPlaying(false)
      const nextSong = store.next()
      if (nextSong) {
        const adapter = getMusicAdapter(nextSong.source)
        if (adapter) {
          adapter.getStreamUrl(nextSong.id).then((url) => {
            const proxied = proxyAudioUrl(url)
            store.setStreamUrl(proxied)
            innerAudio!.src = proxied
            innerAudio!.play()
          }).catch(() => {})
        }
      }
    })
    innerAudio.onError((err: any) => {
      store.setPlaying(false)
      console.error('[music] audio error', err)
      uni.showToast({ title: '播放失败', icon: 'none' })
    })
    innerAudio.onPlay(() => store.setPlaying(true))
    innerAudio.onPause(() => store.setPlaying(false))
    innerAudio.onCanplay(() => {
      store.updateDuration(innerAudio!.duration)
    })
  }
  return innerAudio
}

export function useMusic() {
  const musicStore = useMusicStore()

  async function playSong(song: MusicSong, list?: MusicSong[]) {
    musicStore.play(song, list)
    const historyStore = useMusicHistoryStore()
    historyStore.add(song)
    const adapter = getMusicAdapter(song.source)
    if (!adapter) {
      uni.showToast({ title: '不支持的音乐源', icon: 'none' })
      return
    }

    try {
      const url = await adapter.getStreamUrl(song.id)
      const proxied = proxyAudioUrl(url)
      musicStore.setStreamUrl(proxied)
      const audio = ensureAudio()
      audio.stop()
      audio.src = proxied
      audio.play()
    }
    catch {
      uni.showToast({ title: '无法获取播放地址', icon: 'none' })
    }

    adapter.getLyrics(song.id).then((lyric) => {
      musicStore.setLyric(lyric)
    }).catch(() => {})
  }

  function togglePlay() {
    const audio = ensureAudio()
    if (audio.src) {
      if (musicStore.playing)
        audio.pause()
      else
        audio.play()
    }
    musicStore.togglePlay()
  }

  function seekTo(seconds: number) {
    ensureAudio().currentTime = seconds
  }

  async function search(source: string, keyword: string): Promise<MusicSong[]> {
    const adapter = getMusicAdapter(source)
    if (!adapter) return []
    return adapter.search(keyword)
  }

  return {
    musicStore,
    playSong,
    togglePlay,
    seekTo,
    search,
  }
}
