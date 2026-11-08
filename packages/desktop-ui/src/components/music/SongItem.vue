<script setup lang="ts">
import { computed, ref } from 'vue'
import type { MusicSong } from '@zplayer/shared/music'
import { NButton, NIcon, NDropdown, NModal, NInput } from 'naive-ui'
import { PlayOutline, Heart, HeartOutline, MusicalNotesOutline, AddCircleOutline, TrashOutline, VideocamOutline, PlaySkipForwardOutline } from '@vicons/ionicons5'
import { useRouter } from 'vue-router'
import { DownloadOutline, CheckmarkCircle, CloudDownloadOutline, CloseCircle } from '@vicons/ionicons5'
import { useMusicPlaylistStore, MAX_PLAYLISTS, getMusicAdapter } from '@zplayer/shared/music'
import { scheduleDataSync } from '@/utils/webdav'
import { useMusicDownloadStore } from '@/stores/music-download'
import { downloadSong, removeDownloadedSong } from '@/utils/music-download'
import { useMusicStore } from '@zplayer/shared/music'
import { showToast } from '@zplayer/app-core/uni-shim/ui'
import { useFetchImage } from '@/composables/useFetchImage'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import MvPlayerModal from './MvPlayerModal.vue'

const props = withDefaults(defineProps<{
  song: MusicSong
  index?: number
  showCover?: boolean
  isFavorite?: boolean
  active?: boolean
  showPlaylistActions?: boolean
  removeable?: boolean
  removeLabel?: string
  /** 显示「来源」列（音乐搜索设计稿：歌曲/专辑旁标注来源平台） */
  showSource?: boolean
}>(), {
  showCover: true,
  isFavorite: false,
  active: false,
  showPlaylistActions: true,
  removeable: false,
  removeLabel: '移出歌单',
  showSource: false,
})

const emit = defineEmits<{
  play: [song: MusicSong]
  openCollection: [song: MusicSong]
  toggleFavorite: [song: MusicSong]
  removeFromPlaylist: [song: MusicSong]
}>()

const { src: coverSrc } = useFetchImage(() => props.song.cover)
const playlistStore = useMusicPlaylistStore()
const downloadStore = useMusicDownloadStore()
const musicStore = useMusicStore()
const router = useRouter()
const player = useMusicPlayer()

/** 来源平台名（网易云/QQ 音乐/…），showSource 列消费 */
const sourceName = computed(() => getMusicAdapter(props.song.source)?.getDisplayName() || props.song.source)

const showCreate = ref(false)
const newName = ref('')
const showMv = ref(false)

/** 歌行跳转：专辑链接仅当源实现 getAlbumSongs（netease/qq），否则点了是空页 */
const canOpenAlbum = computed(() => {
  const s = props.song
  if (!s.albumId || s.isCollection) return false
  return typeof getMusicAdapter(s.source)?.getAlbumSongs === 'function'
})

function gotoArtist() {
  const s = props.song
  if (!s.artistId || s.isCollection) return
  router.push({
    name: 'MusicArtistDetail',
    query: { source: s.source, id: s.artistId, name: s.artist, avatar: s.cover || '' },
  })
}

function gotoAlbum() {
  const s = props.song
  if (!canOpenAlbum.value) return
  router.push({
    name: 'MusicAlbumDetail',
    query: { source: s.source, id: s.albumId, name: s.album, cover: s.cover || '', artist: s.artist },
  })
}

function playNext() {
  if (props.song.isCollection) return
  player.playNextInQueue(props.song)
}

type PlaylistOption = { label: string, key: string } | { type: 'divider', key: string }

const playlistOptions = computed<PlaylistOption[]>(() => {
  const options: PlaylistOption[] = playlistStore.playlists.map(p => ({
    label: `${p.name} · ${p.songs.length} 首`,
    key: `pl:${p.id}`,
  }))
  if (options.length) options.push({ type: 'divider', key: 'pl-divider' })
  options.push({ label: '＋ 新建歌单并加入', key: '__new__' })
  return options
})

const isDownloaded = computed(() => downloadStore.isDownloaded(props.song))
const activeDownload = computed(() => downloadStore.getActive(props.song))
const downloadProgress = computed(() => {
  const a = activeDownload.value
  if (!a) return 0
  return Math.round(a.progress * 100)
})

async function handleDownload() {
  if (props.song.isCollection) return
  await downloadSong(props.song, musicStore.preferredQuality)
}

async function handleRemoveDownload() {
  await removeDownloadedSong(props.song)
  showToast({ title: '已删除本地文件', icon: 'info' })
}

function fmtDuration(s: number): string {
  if (!s || s <= 0) return '--:--'
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${String(sec).padStart(2, '0')}`
}

function activateSong() {
  if (props.song.isCollection) emit('openCollection', props.song)
  else emit('play', props.song)
}

function handlePlaylistSelect(key: string | number) {
  if (key === '__new__') {
    newName.value = ''
    showCreate.value = true
    return
  }
  addToPlaylist(String(key).slice(3))
}

function addToPlaylist(id: string) {
  const pl = playlistStore.getPlaylist(id)
  if (!pl) return
  const result = playlistStore.addSong(id, props.song)
  if (result === 'exists') showToast({ title: `已在歌单「${pl.name}」中`, icon: 'warning' })
  else if (result === 'full') showToast({ title: `歌单「${pl.name}」已满`, icon: 'warning' })
  else {
    showToast({ title: `已加入歌单「${pl.name}」`, icon: 'success' })
    scheduleDataSync()
  }
}

function createAndAdd() {
  const name = newName.value.trim()
  if (!name) {
    showToast({ title: '请输入歌单名称', icon: 'warning' })
    return
  }
  const id = playlistStore.create(name)
  if (!id) {
    showToast({ title: `歌单数量已达上限（${MAX_PLAYLISTS}）`, icon: 'warning' })
    showCreate.value = false
    return
  }
  const pl = playlistStore.getPlaylist(id)!
  playlistStore.addSong(id, props.song)
  showCreate.value = false
  showToast({ title: `已加入歌单「${pl.name}」`, icon: 'success' })
  scheduleDataSync()
}
</script>

<template>
  <div class="song-item" :class="{ active, 'show-source': showSource }" @dblclick="activateSong">
    <span class="si-index">
      <span v-if="active" class="si-eq" aria-hidden="true"><i></i><i></i><i></i></span>
      <template v-else>{{ index ?? '' }}</template>
    </span>
    <div v-if="showCover" class="si-cover">
      <img v-if="coverSrc" :src="coverSrc" loading="lazy" :alt="song.title" />
      <div v-else class="si-cover-empty"><n-icon><MusicalNotesOutline /></n-icon></div>
    </div>
    <div class="si-meta">
      <div class="si-title">{{ song.title || '未知歌曲' }}</div>
      <div class="si-sub">
        <span v-if="song.artistId && !song.isCollection" class="si-link" title="查看歌手" @click.stop="gotoArtist">{{ song.artist || '未知歌手' }}</span>
        <span v-else>{{ song.artist || '未知歌手' }}</span>
      </div>
    </div>
    <div class="si-album">
      <span v-if="canOpenAlbum" class="si-link" title="查看专辑" @click.stop="gotoAlbum">{{ song.album || '—' }}</span>
      <span v-else>{{ song.album || '—' }}</span>
    </div>
    <div v-if="showSource" class="si-source">{{ sourceName }}</div>
    <div class="si-duration">{{ fmtDuration(song.duration) }}</div>
    <div class="si-actions">
      <span v-if="song.vip" class="si-vip">VIP</span>
      <n-button quaternary circle size="small" @click="activateSong" :title="song.isCollection ? '打开合集' : '播放'" :aria-label="song.isCollection ? '打开合集' : '播放'">
        <template #icon><n-icon><PlayOutline /></n-icon></template>
      </n-button>
      <n-button
        v-if="song.mvId && !song.isCollection"
        quaternary circle size="small"
        @click="showMv = true"
        title="看 MV"
        aria-label="看 MV"
      >
        <template #icon><n-icon><VideocamOutline /></n-icon></template>
      </n-button>
      <n-button
        v-if="!song.isCollection"
        quaternary circle size="small"
        @click="playNext"
        title="下一首播放"
        aria-label="下一首播放"
      >
        <template #icon><n-icon><PlaySkipForwardOutline /></n-icon></template>
      </n-button>
      <n-dropdown v-if="showPlaylistActions && !song.isCollection" trigger="click" :options="playlistOptions" @select="handlePlaylistSelect">
        <n-button quaternary circle size="small" title="加入歌单" aria-label="加入歌单">
          <template #icon><n-icon><AddCircleOutline /></n-icon></template>
        </n-button>
      </n-dropdown>
      <n-button
        quaternary circle size="small"
        @click="emit('toggleFavorite', song)"
        :title="isFavorite ? '取消收藏' : '收藏'"
        :aria-label="isFavorite ? '取消收藏' : '收藏'"
      >
        <template #icon>
          <n-icon :color="isFavorite ? 'var(--accent)' : undefined">
            <Heart v-if="isFavorite" /><HeartOutline v-else />
          </n-icon>
        </template>
      </n-button>
      <n-button
        v-if="removeable"
        quaternary circle size="small"
        @click="emit('removeFromPlaylist', song)"
        :title="removeLabel"
        :aria-label="removeLabel"
      >
        <template #icon><n-icon><TrashOutline /></n-icon></template>
      </n-button>
      <template v-if="!song.isCollection">
        <span v-if="activeDownload && activeDownload.status === 'downloading'" class="si-download-progress" :title="`下载中 ${downloadProgress}%`">
          {{ downloadProgress }}%
        </span>
        <n-button
          v-else-if="activeDownload && activeDownload.status === 'failed'"
          quaternary circle size="small"
          @click="handleDownload"
          title="下载失败，点击重试"
          aria-label="重试下载"
        >
          <template #icon><n-icon color="var(--danger)"><CloudDownloadOutline /></n-icon></template>
        </n-button>
        <n-button
          v-else-if="!isDownloaded"
          quaternary circle size="small"
          @click="handleDownload"
          title="下载"
          aria-label="下载"
        >
          <template #icon><n-icon><DownloadOutline /></n-icon></template>
        </n-button>
        <n-button
          v-else
          quaternary circle size="small"
          @click="handleRemoveDownload"
          title="已下载，点击删除本地文件"
          aria-label="删除下载"
        >
          <template #icon><n-icon color="var(--accent)"><CheckmarkCircle /></n-icon></template>
        </n-button>
      </template>
    </div>

    <n-modal v-model:show="showCreate" :mask-closable="true" preset="dialog" title="新建歌单并加入" positive-text="创建并加入" negative-text="取消" @positive-click="createAndAdd" @negative-click="showCreate = false">
      <div class="create-playlist-form">
        <n-input
          v-model:value="newName"
          placeholder="输入歌单名称"
          maxlength="30"
          clearable
          autofocus
          @keyup.enter="createAndAdd"
        />
        <p class="create-playlist-hint">创建后歌曲「{{ song.title || '未知歌曲' }}」将加入新歌单</p>
      </div>
    </n-modal>

    <MvPlayerModal v-if="song.mvId" v-model:show="showMv" :song="song" />
  </div>
</template>

<style scoped>
.song-item {
  display: grid;
  /* 列轨由外层 MusicSongList 经 --song-grid 下发（subgrid 与表头共享）；无外层 grid 的独立用法走 fallback 列轨 */
  grid-template-columns: var(--song-grid, 32px 46px minmax(0, 1.2fr) minmax(110px, 1fr) 52px minmax(130px, auto));
  grid-column: 1 / -1;
  column-gap: 14px;
  align-items: center;
  padding: 7px 16px;
  border-radius: 8px;
  cursor: pointer;
  transition: background 0.14s;
}
/* 带来源列的 7 列 fallback（外层 subgrid 时不生效，列轨以 MusicSongList 为准） */
.song-item.show-source {
  grid-template-columns: var(--song-grid, 32px 46px minmax(0, 1.2fr) minmax(110px, 1fr) minmax(72px, 0.6fr) 52px minmax(130px, auto));
}
.song-item:hover { background: var(--bg-hover); }
.song-item.active { background: var(--accent-bg); }

.si-index {
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}
.song-item.active .si-index { color: var(--accent); font-weight: 600; }
.si-eq { display: inline-flex; align-items: flex-end; gap: 2px; height: 14px; }
.si-eq i {
  width: 3px;
  height: 5px;
  border-radius: 2px;
  background: var(--accent);
  animation: si-eq-bounce 0.9s ease-in-out infinite;
}
.si-eq i:nth-child(2) { animation-delay: 0.18s; }
.si-eq i:nth-child(3) { animation-delay: 0.36s; }
@keyframes si-eq-bounce {
  0%, 100% { height: 5px; }
  50% { height: 14px; }
}

.si-cover { width: 46px; height: 46px; border-radius: 8px; overflow: hidden; background: var(--bg-elevated); }
.si-cover img { width: 100%; height: 100%; object-fit: cover; }
.si-cover-empty {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
  background: linear-gradient(145deg, var(--bg-elevated), var(--bg-active));
}
.si-meta { min-width: 0; }
.si-title { font-size: 14px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.song-item.active .si-title { color: var(--accent); }
.si-sub { font-size: 12px; color: var(--text-muted); margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.si-album { min-width: 0; font-size: 12px; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.si-source { min-width: 0; font-size: 11px; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.si-link { cursor: pointer; }
.si-link:hover { color: var(--accent); }
.si-duration { font-size: 12px; color: var(--text-muted); font-variant-numeric: tabular-nums; min-width: 40px; text-align: right; }
.si-vip {
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: 4px;
  background: color-mix(in oklab, var(--rating) 12%, transparent);
  color: var(--rating);
  font-size: 10px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.02em;
}
.si-actions { display: flex; align-items: center; justify-content: flex-end; gap: 6px; min-width: 0; }
.si-download-progress {
  font-size: 11px;
  color: var(--accent);
  font-variant-numeric: tabular-nums;
  min-width: 36px;
  text-align: center;
}

.create-playlist-form { margin-top: 4px; }
.create-playlist-hint {
  margin: 8px 0 0;
  font-size: 12px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

@media (max-width: 1024px) {
  .si-album, .si-source { display: none; }
}
</style>
