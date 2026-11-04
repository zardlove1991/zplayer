<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NButton, NIcon } from 'naive-ui'
import { SaveOutline, ShareSocialOutline } from '@vicons/ionicons5'
import { getMusicAdapter, useMusicFavoriteStore, useMusicPlaylistStore, type MusicSong } from '@zplayer/shared/music'
import { useMusicPlayer, resolveMusicForShare } from '@/composables/useMusicPlayer'
import { useSharePoster } from '@/composables/useSharePoster'
import { scheduleDataSync } from '@/utils/webdav'
import { showToast } from '@zplayer/app-core/uni-shim/ui'
import MusicSongList from '@/components/music/MusicSongList.vue'
import MusicDetailHeader from '@/components/music/MusicDetailHeader.vue'
import { getDesktopPlatform } from '@/platform/current'

const route = useRoute()
const router = useRouter()
const player = useMusicPlayer()
const favoriteStore = useMusicFavoriteStore()
const playlistStore = useMusicPlaylistStore()
const { openShare } = useSharePoster()
// TV / 非 Electron 环境没有局域网分享服务，分享按钮直接隐藏
const canShare = getDesktopPlatform().capabilities.legacyServices

const songs = ref<MusicSong[]>([])
const loading = ref(false)

async function load() {
  const source = route.query.source as string
  const id = route.query.id as string
  if (!source || !id) return
  loading.value = true
  try {
    const adapter = getMusicAdapter(source)
    if (adapter?.getPlaylistSongs) {
      songs.value = await adapter.getPlaylistSongs(id, 100)
    }
    else { songs.value = [] }
  }
  catch { songs.value = [] }
  finally { loading.value = false }
}

function playAll() {
  if (songs.value.length) player.playSong(songs.value[0], songs.value)
}

function playSong(song: MusicSong) {
  player.playSong(song, songs.value)
}

function toggleFavorite(song: MusicSong) {
  favoriteStore.toggle(song)
  scheduleDataSync()
}

function saveToMyPlaylist() {
  if (loading.value || !songs.value.length) {
    showToast({ title: '歌单尚未加载完成', icon: 'warning' })
    return
  }
  const name = String(route.query.title || `远程歌单 ${String(route.query.id || '').slice(0, 8)}`)
  const existing = playlistStore.playlists.find(pl => pl.name === name)
  const id = existing?.id || playlistStore.create(name, songs.value)
  if (!id) {
    showToast({ title: '歌单数量已达上限', icon: 'warning' })
    return
  }
  const added = playlistStore.addSongs(id, songs.value)
  scheduleDataSync()
  showToast({ title: added ? `已保存 ${added} 首到「${name}」` : '歌单歌曲已保存', icon: 'success' })
}

// ── 局域网分享：整单歌曲推手机（海报二维码 → 手机选歌，audio 走 share-server /stream 代理）──

/** 手机点播第 epIndex 首：与桌面播放同链取流（原源 → 跨源兜底，VIP/版权歌在桌面就是换源播的） */
async function resolveSongForShare(songList: MusicSong[], epIndex: number): Promise<{ url: string, lyric?: string }> {
  const song = songList[epIndex]
  if (!song || song.isCollection) throw new Error('该歌曲不支持手机点播')
  return resolveMusicForShare(song)
}

function sharePlaylist() {
  if (loading.value) {
    showToast({ title: '歌单尚未加载完成', icon: 'warning' })
    return
  }
  if (!songs.value.length) {
    showToast({ title: '暂无可分享的歌曲', icon: 'warning' })
    return
  }
  const source = String(route.query.source || '')
  // 快照捕获：resolver 与 items 同源，页面后续重新加载不会让手机点播错位到新列表
  const list = songs.value
  void openShare({
    kind: 'music',
    title: String(route.query.title || '') || '歌单详情',
    sourceName: getMusicAdapter(source)?.getDisplayName() || source,
    coverUrl: list[0]?.cover || '',
    items: list.map(s => ({ name: s.title + (s.artist ? ` · ${s.artist}` : '') })),
    resolver: epIndex => resolveSongForShare(list, epIndex),
  })
}

onMounted(() => load())
</script>

<template>
  <div class="detail-page">
    <MusicDetailHeader
      title="歌单详情"
      :count="songs.length"
      :loading="loading"
      @back="router.back()"
      @play-all="playAll"
    />
    <div class="detail-toolbar">
      <n-button v-if="canShare" size="small" @click="sharePlaylist">
        <template #icon><n-icon><ShareSocialOutline /></n-icon></template>
        分享
      </n-button>
      <n-button size="small" type="primary" @click="saveToMyPlaylist">
        <template #icon><n-icon><SaveOutline /></n-icon></template>
        收藏整个歌单
      </n-button>
    </div>
    <MusicSongList
      :songs="songs"
      :loading="loading"
      empty-text="暂无歌曲"
      @play="playSong"
      @toggle-favorite="toggleFavorite"
    />
  </div>
</template>

<style scoped>
.detail-page {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 24px 28px 32px;
}
.detail-toolbar { display: flex; justify-content: flex-end; gap: 10px; }
</style>
