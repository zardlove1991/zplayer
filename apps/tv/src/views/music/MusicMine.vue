<script setup lang="ts">
import { ref, computed } from 'vue'
import { NModal, NInput, NButton, useMessage } from 'naive-ui'
import { useMusicFavoriteStore, useMusicHistoryStore, useMusicPlaylistStore } from '@zplayer/shared/music'
import type { MusicSong } from '@zplayer/shared/music'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import { showToast } from '@/uni-shim/ui'
import PageHeader from '@/components/PageHeader.vue'
import TvTabs from '@/components/TvTabs.vue'
import SongList from '@/components/music/SongList.vue'

// 从 desktop MusicMine.vue 移植 TV 版：收藏/历史/自建歌单 3 tab。
// 砍：下载 tab、JSON 导入导出、歌单封面编辑；歌单操作收敛为 新建/重命名/清空。
defineOptions({ name: 'MusicMine' })

const player = useMusicPlayer()
const favoriteStore = useMusicFavoriteStore()
const historyStore = useMusicHistoryStore()
const playlistStore = useMusicPlaylistStore()
const message = useMessage()

const activeTab = ref<'favorites' | 'history' | 'playlists'>('favorites')

const tabs = computed(() => [
  { key: 'favorites', label: '收藏', count: favoriteStore.favorites.length },
  { key: 'history', label: '历史', count: historyStore.history.length },
  { key: 'playlists', label: '歌单', count: playlistStore.playlists.length },
])

function playFromFavorites(song: MusicSong) {
  player.playSong(song, favoriteStore.favorites)
}
function playFromHistory(song: MusicSong) {
  player.playSong(song, historyStore.history)
}

// === 歌单 ===
const selectedPlaylistId = ref<string | null>(playlistStore.playlists[0]?.id ?? null)
const selectedPlaylist = computed(() =>
  playlistStore.playlists.find(pl => pl.id === selectedPlaylistId.value) || playlistStore.playlists[0],
)
const playlistSongs = computed(() => selectedPlaylist.value?.songs || [])

function selectPlaylist(id: string) {
  selectedPlaylistId.value = id
}

function playFromPlaylist(song: MusicSong) {
  player.playSong(song, playlistSongs.value)
}

// 新建/重命名弹窗
const showPlaylistModal = ref(false)
const editingPlaylistId = ref<string | null>(null)
const playlistNameInput = ref('')

function openCreateModal() {
  editingPlaylistId.value = null
  playlistNameInput.value = ''
  showPlaylistModal.value = true
}
function openRenameModal(id: string) {
  const pl = playlistStore.getPlaylist(id)
  if (!pl) return
  editingPlaylistId.value = id
  playlistNameInput.value = pl.name
  showPlaylistModal.value = true
}
function confirmPlaylistModal() {
  const name = playlistNameInput.value.trim()
  if (!name) { showToast({ title: '请输入歌单名' }); return }
  if (editingPlaylistId.value) {
    playlistStore.rename(editingPlaylistId.value, name)
    message.success('已重命名')
  }
  else {
    const id = playlistStore.create(name)
    if (id) selectedPlaylistId.value = id
    else { showToast({ title: '创建失败（上限 50 个）' }); return }
    message.success('已创建')
  }
  showPlaylistModal.value = false
}

function clearPlaylist() {
  if (!selectedPlaylist.value) return
  playlistStore.clear(selectedPlaylist.value.id)
  message.success('已清空歌单')
}
</script>

<template>
  <div class="mine-page">
    <PageHeader kicker="我的音乐" title="音乐库" description="收藏、历史与自建歌单" />

    <div class="toolbar">
      <TvTabs :tabs="tabs" v-model="activeTab" />
    </div>

    <!-- 收藏 -->
    <div v-if="activeTab === 'favorites'" class="scroll-area">
      <SongList :songs="favoriteStore.favorites" empty-text="暂无收藏，播放页或列表里按 ☆ 收藏" @play="playFromFavorites" />
    </div>

    <!-- 历史 -->
    <div v-else-if="activeTab === 'history'" class="scroll-area">
      <SongList :songs="historyStore.history" empty-text="暂无播放历史" @play="playFromHistory" />
    </div>

    <!-- 歌单 -->
    <div v-else class="playlist-layout">
      <div class="playlist-side">
        <button class="new-playlist" v-tv-focus @click="openCreateModal">＋ 新建歌单</button>
        <div
          v-for="pl in playlistStore.playlists"
          :key="pl.id"
          class="playlist-item"
          v-tv-focus
          :class="{ active: selectedPlaylist?.id === pl.id }"
          @click="selectPlaylist(pl.id)"
        >
          <span class="pl-name">{{ pl.name }}</span>
          <span class="pl-count">{{ pl.songs.length }} 首</span>
        </div>
        <div v-if="!playlistStore.playlists.length" class="pl-empty">还没有歌单</div>
      </div>
      <div class="playlist-main">
        <div v-if="selectedPlaylist" class="pl-head">
          <span class="pl-title">{{ selectedPlaylist.name }}</span>
          <div class="pl-actions">
            <n-button size="tiny" quaternary v-tv-focus @click="openRenameModal(selectedPlaylist.id)">重命名</n-button>
            <n-button size="tiny" quaternary v-tv-focus :disabled="!selectedPlaylist.songs.length" @click="clearPlaylist">清空</n-button>
          </div>
        </div>
        <div class="scroll-area">
          <SongList :songs="playlistSongs" empty-text="歌单为空，在歌曲列表收藏旁加入（播放页队列可管理）" @play="playFromPlaylist" />
        </div>
      </div>
    </div>

    <!-- 新建/重命名弹窗 -->
    <n-modal v-model:show="showPlaylistModal" preset="dialog" :title="editingPlaylistId ? '重命名歌单' : '新建歌单'" positive-text="确定" negative-text="取消" @positive-click="confirmPlaylistModal" @negative-click="showPlaylistModal = false">
      <div class="modal-form">
        <n-input v-model:value="playlistNameInput" v-tv-focus placeholder="歌单名称" @keyup.enter="confirmPlaylistModal" />
      </div>
    </n-modal>
  </div>
</template>

<style scoped>
.mine-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 18px 24px 26px;
  box-sizing: border-box;
}
.toolbar { flex-shrink: 0; margin-bottom: 14px; }
.scroll-area { flex: 1; min-height: 0; overflow-y: auto; }

.playlist-layout {
  flex: 1;
  min-height: 0;
  display: flex;
  gap: 14px;
}
.playlist-side {
  width: 220px;
  flex-shrink: 0;
  overflow-y: auto;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.new-playlist {
  padding: 10px 12px;
  border: 1px dashed var(--border-hover);
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--accent);
  font-size: 13px;
  cursor: pointer;
}
.new-playlist:hover, .new-playlist.tv-focused { border-color: var(--accent); }
.playlist-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  border: none;
  border-left: 3px solid transparent;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
}
.playlist-item:hover { background: var(--bg-hover); }
.playlist-item.active {
  background: var(--accent-bg);
  color: var(--accent);
  border-left-color: var(--accent);
}
.pl-name { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.pl-count { font-size: 10px; color: var(--text-muted); flex-shrink: 0; }
.playlist-item.active .pl-count { color: var(--accent); }
.pl-empty { padding: 20px 0; text-align: center; font-size: 12px; color: var(--text-muted); }

.playlist-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.pl-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
}
.pl-title { font-size: 15px; font-weight: 700; color: var(--text-primary); }
.pl-actions { display: flex; gap: 6px; }
.modal-form { padding-top: 4px; }
</style>
