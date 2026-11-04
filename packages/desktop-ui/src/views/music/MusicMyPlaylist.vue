<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NButton, NIcon, NModal, NInput, NEmpty, NPopconfirm } from 'naive-ui'
import { ArrowBackOutline, CreateOutline, TrashOutline, DownloadOutline, CloudDownloadOutline, CloudUploadOutline, ImageOutline } from '@vicons/ionicons5'
import { useMusicPlaylistStore, useMusicFavoriteStore, type MusicSong } from '@zplayer/shared/music'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import { scheduleDataSync } from '@/utils/webdav'
import { showToast } from '@zplayer/app-core/uni-shim/ui'
import MusicSongList from '@/components/music/MusicSongList.vue'
import MusicDetailHeader from '@/components/music/MusicDetailHeader.vue'

const route = useRoute()
const router = useRouter()
const player = useMusicPlayer()
const playlistStore = useMusicPlaylistStore()
const favoriteStore = useMusicFavoriteStore()

const playlistId = computed(() => String(route.query.id || ''))
const playlist = computed(() => playlistStore.getPlaylist(playlistId.value))
const songs = computed<MusicSong[]>(() => playlist.value?.songs ?? [])

const showRename = ref(false)
const renameName = ref('')
const coverUrl = ref('')
const importInputRef = ref<HTMLInputElement | null>(null)
const importing = ref(false)

watch(playlist, (pl) => {
  coverUrl.value = pl?.cover || ''
}, { immediate: true })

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

function removeSong(song: MusicSong) {
  const pl = playlist.value
  if (!pl) return
  playlistStore.removeSong(pl.id, song.id, song.source)
  scheduleDataSync()
}

function reorder(from: number, to: number) {
  const pl = playlist.value
  if (!pl) return
  playlistStore.reorderSongs(pl.id, from, to)
  scheduleDataSync()
}

function saveCover() {
  const pl = playlist.value
  if (!pl) return
  playlistStore.setCover(pl.id, coverUrl.value)
  scheduleDataSync()
  showToast({ title: coverUrl.value.trim() ? '封面已更新' : '已恢复默认封面', icon: 'success' })
}

async function importPlaylist(event: Event) {
  const pl = playlist.value
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!pl || !file) return
  importing.value = true
  try {
    const text = await file.text()
    const parsed = JSON.parse(text) as { type?: string, songs?: MusicSong[] }
    if (parsed.type !== 'zplayer-music-playlist' || !Array.isArray(parsed.songs)) {
      throw new Error('不是有效的 ZPlayer 歌单文件')
    }
    const added = playlistStore.addSongs(pl.id, parsed.songs)
    scheduleDataSync()
    showToast({
      title: added ? `已导入 ${added} 首歌曲` : '导入完成，没有新增歌曲',
      icon: added ? 'success' : 'info',
    })
  }
  catch (error: unknown) {
    showToast({ title: error instanceof Error ? error.message : '歌单导入失败', icon: 'error' })
  }
  finally {
    importing.value = false
    input.value = ''
  }
}

function openRename() {
  const pl = playlist.value
  if (!pl) return
  renameName.value = pl.name
  showRename.value = true
}

function submitRename() {
  if (!renameName.value.trim()) {
    showToast({ title: '歌单名称不能为空', icon: 'warning' })
    return
  }
  const pl = playlist.value
  if (pl) {
    playlistStore.rename(pl.id, renameName.value)
    scheduleDataSync()
  }
  showRename.value = false
}

function clearPlaylist() {
  const pl = playlist.value
  if (!pl) return
  playlistStore.clear(pl.id)
  scheduleDataSync()
}

function removePlaylist() {
  const pl = playlist.value
  if (!pl) return
  playlistStore.remove(pl.id)
  scheduleDataSync()
  router.replace('/music/mine')
}

function importFromFavorites() {
  const pl = playlist.value
  if (!pl) return
  const added = playlistStore.addSongs(pl.id, favoriteStore.favorites)
  if (added > 0) {
    showToast({ title: `已从收藏导入 ${added} 首`, icon: 'success' })
    scheduleDataSync()
  }
  else {
    showToast({ title: '收藏中无新增歌曲', icon: 'warning' })
  }
}

function exportPlaylist() {
  const pl = playlist.value
  if (!pl || !songs.value.length) {
    showToast({ title: '歌单为空，无法导出', icon: 'warning' })
    return
  }
  const data = JSON.stringify({
    type: 'zplayer-music-playlist',
    version: 1,
    name: pl.name,
    songs: songs.value,
    exportedAt: Date.now(),
  }, null, 2)
  const blob = new Blob([data], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${pl.name}.zplayer-playlist.json`
  a.click()
  URL.revokeObjectURL(url)
  showToast({ title: '已导出歌单', icon: 'success' })
}

function goBack() {
  if (window.history.length > 1) router.back()
  else router.replace('/music/mine')
}
</script>

<template>
  <div class="detail-page">
    <template v-if="playlist">
      <MusicDetailHeader
        :title="playlist.name"
        :count="songs.length"
        :avatar="playlist.cover || songs[0]?.cover || ''"
        :subtitle="`${songs.length} 首歌曲 · 更新于 ${new Date(playlist.updatedAt).toLocaleDateString()}`"
        @back="goBack"
        @play-all="playAll"
      />

      <div class="detail-toolbar">
        <n-button size="small" @click="openRename">
          <template #icon><n-icon><CreateOutline /></n-icon></template>
          重命名
        </n-button>
        <n-button size="small" @click="importFromFavorites">
          <template #icon><n-icon><DownloadOutline /></n-icon></template>
          从收藏导入
        </n-button>
        <n-button size="small" @click="exportPlaylist">
          <template #icon><n-icon><CloudDownloadOutline /></n-icon></template>
          导出歌单
        </n-button>
        <div class="cover-field">
          <n-input v-model:value="coverUrl" placeholder="自定义封面 URL" clearable size="small" @keyup.enter="saveCover" />
          <n-button size="small" @click="saveCover">
            <template #icon><n-icon><ImageOutline /></n-icon></template>
            保存封面
          </n-button>
        </div>
        <n-button size="small" :loading="importing" @click="importInputRef?.click()">
          <template #icon><n-icon><CloudUploadOutline /></n-icon></template>
          导入歌单
        </n-button>
        <n-popconfirm v-if="songs.length" @positive-click="clearPlaylist">
          <template #trigger>
            <n-button size="small" type="warning" secondary>
              <template #icon><n-icon><TrashOutline /></n-icon></template>
              清空
            </n-button>
          </template>
          确定清空歌单「{{ playlist.name }}」？歌曲不会被删除
        </n-popconfirm>
        <n-popconfirm @positive-click="removePlaylist">
          <template #trigger>
            <n-button size="small" type="error" secondary>
              <template #icon><n-icon><TrashOutline /></n-icon></template>
              删除歌单
            </n-button>
          </template>
          确定删除歌单「{{ playlist.name }}」？此操作不可恢复
        </n-popconfirm>
      </div>

      <MusicSongList
        :songs="songs"
        sortable
        empty-text="歌单还是空的，去音乐库或搜索页把喜欢的歌加进来"
        removeable
        @play="playSong"
        @toggle-favorite="toggleFavorite"
        @remove-from-playlist="removeSong"
        @reorder="reorder"
      />
    </template>

    <template v-else>
      <n-empty description="歌单不存在或已被删除" class="not-found">
        <template #extra>
          <n-button size="small" @click="router.replace('/music/mine')">
            <template #icon><n-icon><ArrowBackOutline /></n-icon></template>
            返回我的音乐
          </n-button>
        </template>
      </n-empty>
    </template>

    <n-modal v-model:show="showRename" preset="dialog" title="重命名歌单" positive-text="保存" negative-text="取消" @positive-click="submitRename" @negative-click="showRename = false">
      <n-input v-model:value="renameName" placeholder="输入新名称" maxlength="30" clearable autofocus @keyup.enter="submitRename" />
    </n-modal>
    <input ref="importInputRef" type="file" accept="application/json,.json" class="hidden-input" @change="importPlaylist">
  </div>
</template>

<style scoped>
.detail-page {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 24px 28px 32px;
}
.detail-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.cover-field { display: flex; align-items: center; gap: 6px; min-width: 280px; flex: 1 1 280px; }
.hidden-input { display: none; }
.not-found { padding: 80px 0; }
</style>
