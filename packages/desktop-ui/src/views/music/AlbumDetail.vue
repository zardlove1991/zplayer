<script setup lang="ts">
import { computed, ref, onMounted } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { NButton, NEmpty, NIcon } from 'naive-ui'
import { ShareSocialOutline } from '@vicons/ionicons5'
import { getAlbumSongs, getMusicAdapter, useMusicFavoriteStore, type MusicSong } from '@zplayer/shared/music'
import { useMusicPlayer, resolveMusicForShare } from '@/composables/useMusicPlayer'
import { useSharePoster } from '@/composables/useSharePoster'
import { useMusicAlbumStore } from '@/stores/music-album'
import { scheduleDataSync } from '@/utils/webdav'
import { showToast } from '@zplayer/app-core/uni-shim/ui'
import MusicSongList from '@/components/music/MusicSongList.vue'
import MusicDetailHeader from '@/components/music/MusicDetailHeader.vue'
import { getDesktopPlatform } from '@/platform/current'

const router = useRouter()
const route = useRoute()
const player = useMusicPlayer()
const favoriteStore = useMusicFavoriteStore()
const albumStore = useMusicAlbumStore()
const { openShare } = useSharePoster()
// TV / 非 Electron 环境没有局域网分享服务，分享按钮直接隐藏
const canShare = getDesktopPlatform().capabilities.legacyServices

const loading = ref(false)
const apiSongs = ref<MusicSong[]>([])

// 优先用 albumStore（歌手详情页传来的预加载数据），否则从 API 拉
const songs = computed<MusicSong[]>(() => albumStore.songs.length ? albumStore.songs : apiSongs.value)
const cover = computed(() => (route.query.cover as string) || songs.value[0]?.cover || '')
const sourceName = computed(() =>
  getMusicAdapter(albumStore.source || (route.query.source as string))?.getDisplayName()
  || (route.query.source as string) || '')
// 直接从歌行跳入时无 albumStore 预载，用 query 兜底标题/歌手
const albumName = computed(() => albumStore.name || (route.query.name as string) || '专辑详情')
const artistName = computed(() => albumStore.artistName || (route.query.artist as string) || '未知歌手')

onMounted(async () => {
  // 已有预加载数据 → 不重新拉
  if (albumStore.songs.length) return
  const source = route.query.source as string
  const id = route.query.id as string
  if (!source || !id) return
  loading.value = true
  try { apiSongs.value = await getAlbumSongs(source, id, 100) }
  catch { apiSongs.value = [] }
  finally { loading.value = false }
})

function playAll() {
  if (songs.value.length)
    player.playSong(songs.value[0], songs.value)
}

function playSong(song: MusicSong) {
  player.playSong(song, songs.value)
}

function toggleFavorite(song: MusicSong) {
  favoriteStore.toggle(song)
  scheduleDataSync()
}

// ── 局域网分享：整张专辑推手机（海报二维码 → 手机选歌，audio 走 share-server /stream 代理）──

/** 手机点播第 epIndex 首：与桌面播放同链取流（原源 → 跨源兜底，VIP/版权歌在桌面就是换源播的） */
async function resolveSongForShare(songList: MusicSong[], epIndex: number): Promise<{ url: string, lyric?: string }> {
  const song = songList[epIndex]
  if (!song || song.isCollection) throw new Error('该歌曲不支持手机点播')
  return resolveMusicForShare(song)
}

function shareAlbum() {
  if (loading.value) {
    showToast({ title: '专辑尚未加载完成', icon: 'warning' })
    return
  }
  if (!songs.value.length) {
    showToast({ title: '暂无可分享的歌曲', icon: 'warning' })
    return
  }
  // 快照捕获：resolver 与 items 同源，页面后续重新加载不会让手机点播错位到新列表
  const list = songs.value
  void openShare({
    kind: 'music',
    title: albumName.value,
    sourceName: sourceName.value,
    coverUrl: cover.value,
    items: list.map(s => ({ name: s.title + (s.artist ? ` · ${s.artist}` : '') })),
    resolver: epIndex => resolveSongForShare(list, epIndex),
  })
}
</script>

<template>
  <div class="detail-page">
    <MusicDetailHeader
      :title="albumName"
      :count="songs.length"
      :avatar="cover"
      :subtitle="`${artistName} · ${sourceName}`"
      @back="router.back()"
      @play-all="playAll"
    />
    <div class="detail-toolbar">
      <n-button v-if="canShare" size="small" @click="shareAlbum">
        <template #icon><n-icon><ShareSocialOutline /></n-icon></template>
        分享
      </n-button>
    </div>
    <MusicSongList
      v-if="songs.length"
      :songs="songs"
      empty-text="暂无专辑歌曲"
      @play="playSong"
      @toggle-favorite="toggleFavorite"
    />
    <n-empty v-else description="暂无专辑歌曲" class="song-empty" />
  </div>
</template>

<style scoped>
.detail-page {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 24px 28px 32px;
}
.detail-toolbar { display: flex; justify-content: flex-end; }

.song-empty {
  padding: 64px 0;
}
</style>
