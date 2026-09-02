<script setup lang="ts">
import { ref, computed } from 'vue'
import { NModal, NInput, NButton, NIcon } from 'naive-ui'
import {
  CreateOutline,
  LinkOutline,
  PlayOutline,
  TrashOutline,
} from '@vicons/ionicons5'
import {
  getMusicAdapter,
  MAX_PLAYLISTS,
  MAX_SONGS_PER_PLAYLIST,
  parsePlaylistLink,
  useMusicFavoriteStore,
  useMusicHistoryStore,
  useMusicPlaylistStore,
} from '@zplayer/shared/music'
import type { MusicSong } from '@zplayer/shared/music'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import { showToast } from '@zplayer/app-core/uni-shim/ui'
import PageHeader from '@zplayer/app-core/components/PageHeader.vue'
import TvTabs from '@zplayer/app-core/components/TabBar.vue'
import SongList from '@/components/music/SongList.vue'

// 从 desktop MusicMine.vue 移植 TV 版：收藏/历史/自建歌单 3 tab。
// 砍：下载 tab、JSON 导入导出、歌单封面编辑；歌单管理改为遥控器友好的按钮/确认弹窗。
defineOptions({ name: 'MusicMine' })

const player = useMusicPlayer()
const favoriteStore = useMusicFavoriteStore()
const historyStore = useMusicHistoryStore()
const playlistStore = useMusicPlaylistStore()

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

function playAllPlaylist() {
  if (!playlistSongs.value.length) return
  player.playSong(playlistSongs.value[0], playlistSongs.value)
}

function playNextFromPlaylist(song: MusicSong) {
  void player.playNextInQueue(song)
}

function movePlaylistSong(index: number, direction: -1 | 1) {
  const pl = selectedPlaylist.value
  if (!pl) return
  playlistStore.reorderSongs(pl.id, index, index + direction)
}

function removePlaylistSong(song: MusicSong) {
  const pl = selectedPlaylist.value
  if (!pl) return
  playlistStore.removeSong(pl.id, song.id, song.source)
  showToast({ title: '已移出歌单', icon: 'info' })
}

function importFromFavorites() {
  const pl = selectedPlaylist.value
  if (!pl) return
  const added = playlistStore.addSongs(pl.id, favoriteStore.favorites)
  showToast({
    title: added ? `已从收藏导入 ${added} 首` : '收藏中无新增歌曲',
    icon: added ? 'success' : 'info',
  })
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
    showToast({ title: '已重命名', icon: 'success' })
  }
  else {
    const id = playlistStore.create(name)
    if (id) selectedPlaylistId.value = id
    else { showToast({ title: `创建失败（上限 ${MAX_PLAYLISTS} 个）` }); return }
    showToast({ title: '已创建', icon: 'success' })
  }
  showPlaylistModal.value = false
}


const showDangerModal = ref(false)
type DangerAction = 'favorites' | 'history' | 'clear-playlist' | 'delete-playlist'
const dangerAction = ref<DangerAction>('clear-playlist')
const dangerTitle = computed(() => {
  if (dangerAction.value === 'favorites') return '清空收藏'
  if (dangerAction.value === 'history') return '清空播放历史'
  return dangerAction.value === 'clear-playlist' ? '清空歌单' : '删除歌单'
})
const dangerText = computed(() => {
  const pl = selectedPlaylist.value
  if (dangerAction.value === 'favorites') return `确定清空 ${favoriteStore.favorites.length} 首收藏？此操作不可恢复。`
  if (dangerAction.value === 'history') return `确定清空 ${historyStore.history.length} 条播放历史？此操作不可恢复。`
  if (!pl) return ''
  return dangerAction.value === 'clear-playlist'
    ? `确定清空「${pl.name}」？歌单本身会保留，歌曲不会被收藏删除。`
    : `确定删除「${pl.name}」？此操作不可恢复。`
})

function openDangerModal(action: DangerAction) {
  if (action !== 'favorites' && action !== 'history' && !selectedPlaylist.value) return
  dangerAction.value = action
  showDangerModal.value = true
}

function confirmDangerModal() {
  const pl = selectedPlaylist.value
  if (!pl && dangerAction.value !== 'favorites' && dangerAction.value !== 'history') {
    showDangerModal.value = false
    return
  }
  if (dangerAction.value === 'favorites') {
    favoriteStore.clear()
    showToast({ title: '已清空收藏', icon: 'info' })
  }
  else if (dangerAction.value === 'history') {
    historyStore.clear()
    showToast({ title: '已清空播放历史', icon: 'info' })
  }
  else if (dangerAction.value === 'clear-playlist') {
    playlistStore.clear(pl.id)
    showToast({ title: '已清空歌单', icon: 'info' })
  }
  else {
    playlistStore.remove(pl.id)
    selectedPlaylistId.value = playlistStore.playlists[0]?.id ?? null
    showToast({ title: '已删除歌单', icon: 'info' })
  }
  showDangerModal.value = false
}

const showLinkImport = ref(false)
const linkInput = ref('')
const importing = ref(false)

function submitLinkImport(): boolean | Promise<boolean> {
  const parsed = parsePlaylistLink(linkInput.value)
  if (!parsed) {
    showToast({ title: '支持网易云 / QQ音乐 / 酷我歌单链接', icon: 'warning' })
    return false
  }
  const adapter = getMusicAdapter(parsed.source)
  if (!adapter) {
    showToast({ title: '该音乐源未启用', icon: 'warning' })
    return false
  }

  importing.value = true
  return (async () => {
    try {
      let name = ''
      let cover = ''
      let songs: MusicSong[] = []
      if (adapter.getPlaylistDetail) {
        const detail = await adapter.getPlaylistDetail(parsed.id, MAX_SONGS_PER_PLAYLIST)
        name = detail.name
        cover = detail.cover || ''
        songs = detail.songs
      }
      else if (adapter.getPlaylistSongs) {
        songs = await adapter.getPlaylistSongs(parsed.id, MAX_SONGS_PER_PLAYLIST)
      }
      else {
        showToast({ title: '该源暂不支持歌单导入', icon: 'warning' })
        return false
      }
      if (!songs.length) {
        showToast({ title: '歌单为空或拉取失败', icon: 'warning' })
        return false
      }

      const sourceName = adapter.getDisplayName()
      const id = playlistStore.create(name || `${sourceName}歌单 ${parsed.id}`, songs)
      if (!id) {
        showToast({ title: `歌单数量已达上限（${MAX_PLAYLISTS}）`, icon: 'warning' })
        return false
      }
      if (cover) playlistStore.setCover(id, cover)
      selectedPlaylistId.value = id
      showToast({ title: `已导入 ${songs.length} 首`, icon: 'success' })
      linkInput.value = ''
      showLinkImport.value = false
      return true
    }
    catch (error: any) {
      showToast({ title: error?.message || '歌单拉取失败', icon: 'error' })
      return false
    }
    finally {
      importing.value = false
    }
  })()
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
      <div class="list-toolbar">
        <span class="list-summary">{{ favoriteStore.favorites.length }} 首收藏</span>
        <n-button
          size="small"
          type="error"
          ghost
          v-tv-focus
          :disabled="!favoriteStore.favorites.length"
          @click="openDangerModal('favorites')"
        >清空收藏</n-button>
      </div>
      <SongList
        :songs="favoriteStore.favorites"
        empty-text="暂无收藏，播放页或列表里按 ☆ 收藏"
        removable
        remove-label="取消收藏"
        @play="playFromFavorites"
        @remove="(song) => favoriteStore.remove(song.id, song.source)"
      />
    </div>

    <!-- 历史 -->
    <div v-else-if="activeTab === 'history'" class="scroll-area">
      <div class="list-toolbar">
        <span class="list-summary">{{ historyStore.history.length }} 条历史</span>
        <n-button
          size="small"
          type="error"
          ghost
          v-tv-focus
          :disabled="!historyStore.history.length"
          @click="openDangerModal('history')"
        >清空历史</n-button>
      </div>
      <SongList
        :songs="historyStore.history"
        empty-text="暂无播放历史"
        removable
        remove-label="删除历史"
        @play="playFromHistory"
        @remove="(song) => historyStore.remove(song.id, song.source)"
      />
    </div>

    <!-- 歌单 -->
    <div v-else class="playlist-layout">
      <div class="playlist-side">
        <button class="new-playlist" v-tv-focus @click="openCreateModal">＋ 新建歌单</button>
        <button class="import-link" v-tv-focus @click="showLinkImport = true">
          <n-icon :size="14"><LinkOutline /></n-icon>
          从链接导入
        </button>
        <div
          v-for="pl in playlistStore.playlists"
          :key="pl.id"
          class="playlist-item"
          v-tv-focus
          :class="{ active: selectedPlaylist?.id === pl.id }"
          @click="selectPlaylist(pl.id)"
        >
          <div class="pl-copy">
            <span class="pl-name">{{ pl.name }}</span>
            <span class="pl-count">{{ pl.songs.length }} 首</span>
          </div>
          <div class="pl-item-actions" @click.stop>
            <button class="pl-icon-btn" v-tv-focus title="重命名" @click="selectPlaylist(pl.id); openRenameModal(pl.id)">
              <n-icon :size="13"><CreateOutline /></n-icon>
            </button>
            <button
              class="pl-icon-btn pl-icon-btn--danger"
              v-tv-focus
              title="删除歌单"
              @click="selectPlaylist(pl.id); openDangerModal('delete-playlist')"
            >
              <n-icon :size="13"><TrashOutline /></n-icon>
            </button>
          </div>
        </div>
        <div v-if="!playlistStore.playlists.length" class="pl-empty">还没有歌单</div>
      </div>
      <div class="playlist-main">
        <div v-if="selectedPlaylist" class="pl-head">
          <span class="pl-title">{{ selectedPlaylist.name }}</span>
          <div class="pl-actions">
            <n-button size="tiny" type="primary" secondary v-tv-focus :disabled="!selectedPlaylist.songs.length" @click="playAllPlaylist">
              <template #icon><n-icon><PlayOutline /></n-icon></template>
              播放全部
            </n-button>
            <n-button size="tiny" quaternary v-tv-focus @click="importFromFavorites">从收藏导入</n-button>
            <n-button size="tiny" quaternary v-tv-focus @click="openRenameModal(selectedPlaylist.id)">重命名</n-button>
            <n-button size="tiny" quaternary v-tv-focus :disabled="!selectedPlaylist.songs.length" @click="openDangerModal('clear-playlist')">清空</n-button>
            <n-button size="tiny" type="error" quaternary v-tv-focus @click="openDangerModal('delete-playlist')">删除</n-button>
          </div>
        </div>
        <div class="scroll-area">
          <SongList
            :songs="playlistSongs"
            empty-text="歌单为空，可从收藏导入或通过音乐平台链接导入"
            queue-actions
            removable
            movable
            @play="playFromPlaylist"
            @play-next="playNextFromPlaylist"
            @remove="removePlaylistSong"
            @move-up="(_, index) => movePlaylistSong(index, -1)"
            @move-down="(_, index) => movePlaylistSong(index, 1)"
          />
        </div>
      </div>
    </div>

    <!-- 新建/重命名弹窗 -->
    <n-modal v-model:show="showPlaylistModal" preset="dialog" :title="editingPlaylistId ? '重命名歌单' : '新建歌单'" positive-text="确定" negative-text="取消" @positive-click="confirmPlaylistModal" @negative-click="showPlaylistModal = false">
      <div class="modal-form">
        <n-input v-model:value="playlistNameInput" v-tv-focus placeholder="歌单名称" @keyup.enter="confirmPlaylistModal" />
      </div>
    </n-modal>

    <n-modal
      v-model:show="showLinkImport"
      preset="dialog"
      title="从链接导入歌单"
      positive-text="导入"
      negative-text="取消"
      :positive-button-props="{ loading: importing }"
      @positive-click="submitLinkImport"
      @negative-click="showLinkImport = false"
    >
      <div class="modal-form">
        <n-input
          v-model:value="linkInput"
          v-tv-focus
          placeholder="粘贴网易云 / QQ音乐 / 酷我歌单链接"
          @keyup.enter="submitLinkImport"
        />
        <p class="modal-hint">纯数字 id 默认按网易云处理，最多导入 {{ MAX_SONGS_PER_PLAYLIST }} 首。</p>
      </div>
    </n-modal>

    <n-modal
      v-model:show="showDangerModal"
      preset="dialog"
      :title="dangerTitle"
      positive-text="确认"
      negative-text="取消"
      @positive-click="confirmDangerModal"
      @negative-click="showDangerModal = false"
    >
      <p class="modal-hint">{{ dangerText }}</p>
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
.list-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}
.list-summary { font-size: 12px; color: var(--text-muted); }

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
.import-link {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 9px 12px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-secondary);
  font-size: 12.5px;
  cursor: pointer;
}
.import-link:hover, .import-link.tv-focused { background: var(--bg-hover); color: var(--accent); }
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
.pl-copy { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.pl-count { font-size: 10px; color: var(--text-muted); flex-shrink: 0; }
.playlist-item.active .pl-count { color: var(--accent); }
.pl-item-actions {
  display: flex;
  gap: 3px;
  flex-shrink: 0;
}
.pl-icon-btn {
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
}
.pl-icon-btn:hover, .pl-icon-btn.tv-focused { background: var(--bg-hover); color: var(--accent); }
.pl-icon-btn--danger:hover, .pl-icon-btn--danger.tv-focused { color: var(--danger); }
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
.modal-hint {
  margin: 10px 0 0;
  font-size: 12px;
  color: var(--text-muted);
  line-height: 1.6;
}
</style>
