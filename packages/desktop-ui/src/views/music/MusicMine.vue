<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { NButton, NIcon, NPopconfirm, NModal, NInput } from 'naive-ui'
import {
  PlayOutline, AddOutline, CreateOutline, TrashOutline, MusicalNotesOutline, DownloadOutline, CloudDownloadOutline, LinkOutline,
} from '@vicons/ionicons5'
import {
  useMusicFavoriteStore, useMusicHistoryStore, useMusicPlaylistStore, MAX_PLAYLISTS, MAX_SONGS_PER_PLAYLIST,
  getMusicAdapter, parsePlaylistLink,
  type MusicSong, type MusicPlaylistItem,
} from '@zplayer/shared/music'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import { useMusicDownloadStore } from '@/stores/music-download'
import { removeDownloadedSong } from '@/utils/music-download'
import { scheduleDataSync } from '@/utils/webdav'
import { showToast } from '@zplayer/app-core/uni-shim/ui'
import MusicTabs from '@zplayer/app-core/components/TabBar.vue'
import EmptyState from '@zplayer/app-core/components/EmptyState.vue'
import MusicSongList from '@/components/music/MusicSongList.vue'
import { resolveImageSrc } from '@/composables/useFetchImage'

const router = useRouter()
const favoriteStore = useMusicFavoriteStore()
const historyStore = useMusicHistoryStore()
const playlistStore = useMusicPlaylistStore()
const downloadStore = useMusicDownloadStore()
const player = useMusicPlayer()

const activeTab = ref('favorites')

const favoriteSongs = computed<MusicSong[]>(() => favoriteStore.favorites.map(f => ({ ...f })))
const historySongs = computed<MusicSong[]>(() => historyStore.history.map(h => ({ ...h })))
const downloadedSongs = computed<MusicSong[]>(() => downloadStore.downloadedSongs.map(d => ({ ...d.song })))

const mineTabs = computed(() => [
  { key: 'favorites', label: '收藏', count: favoriteSongs.value.length },
  { key: 'history', label: '历史', count: historySongs.value.length },
  { key: 'playlists', label: '歌单', count: playlistStore.playlists.length },
  { key: 'downloads', label: '下载', count: downloadedSongs.value.length },
])

const showCreate = ref(false)
const createName = ref('')
const showRename = ref(false)
const renameId = ref('')
const renameName = ref('')

function playSong(song: MusicSong) {
  if (activeTab.value === 'favorites') return player.playSong(song, favoriteSongs.value)
  if (activeTab.value === 'history') return player.playSong(song, historySongs.value)
  if (activeTab.value === 'downloads') return player.playSong(song, downloadedSongs.value)
  player.playSong(song)
}

function playDownloaded(song: MusicSong) {
  player.playSong(song, downloadedSongs.value)
}

async function deleteDownload(song: MusicSong) {
  await removeDownloadedSong(song)
  showToast({ title: '已删除本地文件', icon: 'info' })
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function toggleFavorite(song: MusicSong) {
  favoriteStore.toggle(song)
  scheduleDataSync()
}

function removeFavorite(song: MusicSong) {
  favoriteStore.remove(song.id, song.source)
  scheduleDataSync()
  showToast({ title: '已取消收藏', icon: 'info' })
}

function clearFavorites() {
  favoriteStore.favorites = []
  scheduleDataSync()
}

function clearHistory() {
  historyStore.clear()
  scheduleDataSync()
}

function removeHistory(song: MusicSong) {
  historyStore.remove(song.id, song.source)
  scheduleDataSync()
  showToast({ title: '已删除该条历史', icon: 'info' })
}

function openPlaylist(pl: MusicPlaylistItem) {
  router.push({ path: '/music/my-playlist', query: { id: pl.id } })
}

function playAll(pl: MusicPlaylistItem) {
  if (pl.songs.length) player.playSong(pl.songs[0], pl.songs)
}

function submitCreate() {
  if (!createName.value.trim()) {
    showToast({ title: '请输入歌单名称', icon: 'warning' })
    return
  }
  const id = playlistStore.create(createName.value)
  if (!id) {
    showToast({ title: `歌单数量已达上限（${MAX_PLAYLISTS}）`, icon: 'warning' })
    showCreate.value = false
    return
  }
  createName.value = ''
  showCreate.value = false
  scheduleDataSync()
}

function importPlaylist() {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = '.json'
  input.onchange = () => {
    const file = input.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      try {
        const data = JSON.parse(reader.result as string)
        if (data.type !== 'zplayer-music-playlist' || !Array.isArray(data.songs)) {
          showToast({ title: '不是有效的歌单文件', icon: 'error' })
          return
        }
        const id = playlistStore.create(data.name || file.name.replace(/\.zplayer-playlist\.json$/, ''), data.songs)
        if (!id) {
          showToast({ title: '歌单数量已达上限', icon: 'warning' })
          return
        }
        showToast({ title: `已导入歌单「${data.name || '导入歌单'}」`, icon: 'success' })
        scheduleDataSync()
      }
      catch {
        showToast({ title: '解析失败，文件格式不正确', icon: 'error' })
      }
    }
    reader.readAsText(file)
  }
  input.click()
}

const showLinkImport = ref(false)
const linkInput = ref('')
const importing = ref(false)

/** 返回 false/resolve(false) 阻止 naive dialog 自动关闭 */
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
      const displayName = adapter.getDisplayName()
      const id = playlistStore.create(name || `${displayName}歌单 ${parsed.id}`, songs)
      if (!id) {
        showToast({ title: `歌单数量已达上限（${MAX_PLAYLISTS}）`, icon: 'warning' })
        return false
      }
      if (cover) playlistStore.setCover(id, cover)
      showToast({ title: `已导入「${name || displayName + '歌单'}」${songs.length} 首`, icon: 'success' })
      linkInput.value = ''
      showLinkImport.value = false
      scheduleDataSync()
      return true
    }
    catch (e: any) {
      showToast({ title: e?.message || '歌单拉取失败', icon: 'error' })
      return false
    }
    finally {
      importing.value = false
    }
  })()
}

function openRename(pl: MusicPlaylistItem) {
  renameId.value = pl.id
  renameName.value = pl.name
  showRename.value = true
}

function submitRename() {
  if (!renameName.value.trim()) {
    showToast({ title: '歌单名称不能为空', icon: 'warning' })
    return
  }
  if (renameId.value) {
    playlistStore.rename(renameId.value, renameName.value)
    scheduleDataSync()
  }
  renameId.value = ''
  renameName.value = ''
  showRename.value = false
}

function removePlaylist(id: string) {
  playlistStore.remove(id)
  scheduleDataSync()
}

function coverOf(pl: MusicPlaylistItem): string {
  return pl.songs[0]?.cover || pl.cover || ''
}

function formatUpdated(ts: number): string {
  if (!ts) return ''
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
</script>

<template>
  <div class="mine-page">
    <header class="mine-header">
      <div class="mine-header-copy">
        <span class="mine-kicker">个人中心</span>
        <span class="mine-sep">/</span>
        <h1 class="page-title">我的音乐</h1>
        <span class="mine-sep mine-sep-dot">·</span>
        <p class="mine-desc">收藏、收听历史与自建歌单，都在这里</p>
      </div>
      <div class="mine-stats">
        <div class="stat-chip">
          <strong>{{ favoriteSongs.length }}</strong>
          <span>收藏</span>
        </div>
        <div class="stat-chip">
          <strong>{{ historySongs.length }}</strong>
          <span>历史</span>
        </div>
        <div class="stat-chip">
          <strong>{{ playlistStore.playlists.length }}</strong>
          <span>歌单</span>
        </div>
      </div>
    </header>

    <MusicTabs :tabs="mineTabs" v-model="activeTab" class="mine-tabs" />

    <section v-show="activeTab === 'favorites'" class="mine-pane">
      <div class="pane-toolbar">
        <span class="pane-label">收藏歌曲</span>
        <n-popconfirm v-if="favoriteSongs.length" @positive-click="clearFavorites">
          <template #trigger>
            <n-button text size="small" type="error" class="pane-clear">
              <template #icon><n-icon><TrashOutline /></n-icon></template>
              清空收藏
            </n-button>
          </template>
          确定清空所有收藏？
        </n-popconfirm>
      </div>
      <MusicSongList
        :songs="favoriteSongs"
        sortable
        empty-text="暂无收藏"
        removeable
        remove-label="取消收藏"
        @play="playSong"
        @toggle-favorite="toggleFavorite"
        @remove-from-playlist="removeFavorite"
      />
    </section>

    <section v-show="activeTab === 'history'" class="mine-pane">
      <div class="pane-toolbar">
        <span class="pane-label">收听历史</span>
        <n-popconfirm v-if="historySongs.length" @positive-click="clearHistory">
          <template #trigger>
            <n-button text size="small" type="error" class="pane-clear">
              <template #icon><n-icon><TrashOutline /></n-icon></template>
              清空历史
            </n-button>
          </template>
          确定清空所有历史？
        </n-popconfirm>
      </div>
      <MusicSongList
        :songs="historySongs"
        empty-text="暂无历史"
        removeable
        remove-label="删除历史"
        @play="playSong"
        @toggle-favorite="toggleFavorite"
        @remove-from-playlist="removeHistory"
      />
    </section>

    <section v-show="activeTab === 'playlists'" class="mine-pane">
      <div class="pane-toolbar">
        <span class="pane-label">我的歌单</span>
        <n-button size="small" type="primary" secondary @click="showCreate = true">
          <template #icon><n-icon><AddOutline /></n-icon></template>
          新建歌单
        </n-button>
        <n-button size="small" @click="importPlaylist">
          <template #icon><n-icon><CloudDownloadOutline /></n-icon></template>
          导入歌单
        </n-button>
        <n-button size="small" @click="showLinkImport = true">
          <template #icon><n-icon><LinkOutline /></n-icon></template>
          从链接导入
        </n-button>
      </div>
      <div v-if="playlistStore.playlists.length" class="card-grid">
        <div
          v-for="pl in playlistStore.playlists"
          :key="pl.id"
          class="music-card"
          tabindex="0"
          @click="openPlaylist(pl)"
          @keyup.enter="openPlaylist(pl)"
        >
          <div class="card-cover">
            <img v-if="coverOf(pl)" :src="resolveImageSrc(coverOf(pl))" loading="lazy" :alt="pl.name" />
            <div v-else class="card-cover-empty"><n-icon><MusicalNotesOutline /></n-icon></div>
            <span class="card-play" role="button" title="播放全部" @click.stop="playAll(pl)"><n-icon size="18"><PlayOutline /></n-icon></span>
            <div class="card-actions" @click.stop>
              <n-button quaternary circle size="small" title="重命名" aria-label="重命名" @click="openRename(pl)">
                <template #icon><n-icon><CreateOutline /></n-icon></template>
              </n-button>
              <n-popconfirm @positive-click="removePlaylist(pl.id)">
                <template #trigger>
                  <n-button quaternary circle size="small" type="error" title="删除歌单" aria-label="删除歌单">
                    <template #icon><n-icon><TrashOutline /></n-icon></template>
                  </n-button>
                </template>
                确定删除歌单「{{ pl.name }}」？歌曲不会被删除
              </n-popconfirm>
            </div>
          </div>
          <div class="card-body">
            <div class="card-title">{{ pl.name }}</div>
            <div class="card-meta">{{ pl.songs.length }} 首 · 更新于 {{ formatUpdated(pl.updatedAt) }}</div>
          </div>
        </div>
      </div>
      <EmptyState
        v-else
        :icon="AddOutline"
        title="还没有歌单"
        hint="点击「新建歌单」把喜欢的歌收纳起来，方便后面一键播放和离线下载"
        action-label="新建歌单"
        :action-handler="() => (showCreate = true)"
      />
    </section>

    <!-- 已下载 -->
    <section v-show="activeTab === 'downloads'" class="mine-pane">
      <div class="pane-toolbar">
        <span class="pane-label">本地下载<span v-if="downloadStore.totalDownloadedBytes" class="pane-label-meta"> · {{ formatBytes(downloadStore.totalDownloadedBytes) }}</span></span>
      </div>
      <div v-if="downloadedSongs.length" class="download-list">
        <div
          v-for="song in downloadedSongs"
          :key="`${song.source}:${song.id}`"
          class="download-item"
          @dblclick="playDownloaded(song)"
        >
          <div class="dl-cover">
            <img v-if="song.cover" :src="resolveImageSrc(song.cover)" loading="lazy" :alt="song.title" />
            <div v-else class="dl-cover-empty"><n-icon><MusicalNotesOutline /></n-icon></div>
            <span class="dl-play" @click.stop="playDownloaded(song)"><n-icon size="16"><PlayOutline /></n-icon></span>
          </div>
          <div class="dl-meta">
            <div class="dl-title">{{ song.title || '未知歌曲' }}</div>
            <div class="dl-sub">{{ song.artist || '未知歌手' }} · {{ song.source }}</div>
          </div>
          <span class="dl-size">{{ formatBytes(downloadStore.getDownloaded(song)?.fileSize || 0) }}</span>
          <n-button
            quaternary circle size="small"
            type="error"
            @click.stop="deleteDownload(song)"
            title="删除本地文件"
            aria-label="删除本地文件"
          >
            <template #icon><n-icon><TrashOutline /></n-icon></template>
          </n-button>
        </div>
      </div>
      <n-empty v-else description="暂无下载，在歌曲列表中点击下载按钮即可离线收听" class="tab-empty" />
    </section>

    <n-modal v-model:show="showCreate" preset="dialog" title="新建歌单" positive-text="创建" negative-text="取消" @positive-click="submitCreate" @negative-click="showCreate = false">
      <n-input v-model:value="createName" placeholder="输入歌单名称" maxlength="30" clearable autofocus @keyup.enter="submitCreate" />
    </n-modal>

    <n-modal v-model:show="showRename" preset="dialog" title="重命名歌单" positive-text="保存" negative-text="取消" @positive-click="submitRename" @negative-click="showRename = false">
      <n-input v-model:value="renameName" placeholder="输入新名称" maxlength="30" clearable autofocus @keyup.enter="submitRename" />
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
      <n-input
        v-model:value="linkInput"
        placeholder="粘贴网易云 / QQ音乐 / 酷我歌单链接"
        clearable
        autofocus
        @keyup.enter="submitLinkImport"
      />
      <p class="link-import-hint">支持网易云、QQ音乐（y.qq.com）、酷我（kuwo.cn）歌单链接；纯数字 id 默认按网易云处理，最多导入 {{ MAX_SONGS_PER_PLAYLIST }} 首</p>
    </n-modal>
  </div>
</template>

<style scoped>
.mine-page { padding: 24px 28px 32px; }
.link-import-hint {
  margin: 10px 0 0;
  font-size: 12px;
  color: var(--text-muted);
}
.mine-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 12px;
}
.mine-header-copy {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
}
.mine-kicker {
  flex-shrink: 0;
  font-size: 10px;
  font-weight: 700;
  color: var(--accent);
  text-transform: uppercase;
}
.mine-sep {
  flex-shrink: 0;
  font-size: 12px;
  color: var(--text-muted);
}
.page-title {
  flex-shrink: 0;
  margin: 0;
  font-family: var(--font-display);
  font-size: 18px;
  font-weight: 600;
  letter-spacing: var(--tracking-tighter);
  color: var(--text-primary);
}
.mine-desc {
  margin: 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 12px;
  color: var(--text-secondary);
}
.mine-stats { display: flex; gap: 10px; flex-shrink: 0; }
/* redesign：统计卡收窄为横向 pill（mono 值 + 标签），与设计稿对齐 */
.stat-chip {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 8px 14px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}
.stat-chip strong {
  font-family: var(--font-display);
  font-size: 14px;
  font-weight: 700;
  color: var(--text-primary);
  font-variant-numeric: tabular-nums;
}
.stat-chip span {
  font-size: 11.5px;
  color: var(--text-muted);
}
.mine-tabs { margin-bottom: 18px; }
.pane-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}
.pane-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}
.pane-clear { color: var(--text-muted); }
.pane-clear:hover { color: var(--danger); }

/* 歌单卡片网格（与 Music.vue 视觉一致） */
.card-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(168px, 1fr));
  gap: 20px;
}
.music-card {
  display: block;
  color: inherit;
  text-decoration: none;
  border-radius: var(--radius-md);
  cursor: pointer;
  outline: none;
  transition: transform 0.18s;
}
.music-card:hover { transform: translateY(-2px); }
.music-card:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }

.card-cover {
  position: relative;
  aspect-ratio: 1 / 1;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-elevated);
}
.card-cover img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  transition: transform 0.3s;
}
.music-card:hover .card-cover img { transform: scale(1.05); }
.card-cover-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  color: var(--text-muted);
  background: linear-gradient(145deg, var(--bg-elevated), var(--bg-active));
}
.card-cover::after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(180deg, rgba(0, 0, 0, 0) 55%, rgba(0, 0, 0, 0.55) 100%);
  opacity: 0;
  transition: opacity 0.18s;
}
.music-card:hover .card-cover::after,
.music-card:focus-visible .card-cover::after { opacity: 1; }
.card-play {
  position: absolute;
  right: 10px;
  bottom: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  background: var(--accent);
  color: #fff;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);
  opacity: 0;
  transform: translateY(6px);
  transition: opacity 0.18s, transform 0.18s;
}
.music-card:hover .card-play,
.music-card:focus-visible .card-play {
  opacity: 1;
  transform: translateY(0);
}
.card-actions {
  position: absolute;
  top: 8px;
  right: 8px;
  display: flex;
  gap: 4px;
  opacity: 0;
  transform: translateY(-4px);
  transition: opacity 0.18s, transform 0.18s;
}
.music-card:hover .card-actions,
.music-card:focus-visible .card-actions {
  opacity: 1;
  transform: translateY(0);
}
.card-actions :deep(.n-button) {
  background: rgba(0, 0, 0, 0.55);
  color: #fff;
}
.card-actions :deep(.n-button:hover) {
  background: rgba(0, 0, 0, 0.75);
}
.card-body { padding: 10px 2px 0; }
.card-title {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  min-height: 2.9em;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.45;
  color: var(--text-primary);
}
.card-meta {
  margin-top: 4px;
  font-size: 12px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tab-empty { padding: 56px 0; }

/* === 下载列表 === */
.pane-label-meta { color: var(--text-muted); font-weight: 400; }
.download-list { display: flex; flex-direction: column; gap: 4px; }
.download-item {
  display: grid;
  grid-template-columns: 46px minmax(0, 1fr) auto 32px;
  align-items: center;
  gap: 14px;
  padding: 7px 12px;
  border-radius: 8px;
  cursor: pointer;
  transition: background 0.14s;
}
.download-item:hover { background: var(--bg-hover); }
.dl-cover {
  position: relative;
  width: 46px;
  height: 46px;
  border-radius: 8px;
  overflow: hidden;
  background: var(--bg-elevated);
}
.dl-cover img { width: 100%; height: 100%; object-fit: cover; }
.dl-cover-empty {
  width: 100%; height: 100%;
  display: flex; align-items: center; justify-content: center;
  color: var(--text-muted);
  background: linear-gradient(145deg, var(--bg-elevated), var(--bg-active));
}
.dl-play {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.45);
  color: #fff;
  opacity: 0;
  transition: opacity 0.14s;
}
.download-item:hover .dl-play { opacity: 1; }
.dl-meta { min-width: 0; }
.dl-title {
  font-size: 14px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dl-sub {
  font-size: 12px;
  color: var(--text-muted);
  margin-top: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dl-size {
  font-size: 12px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
</style>
