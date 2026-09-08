<script setup lang="ts">
import type { MusicSong } from '@zplayer/shared/music'
import { MAX_PLAYLISTS, useMusicFavoriteStore, useMusicPlaylistStore, useMusicStore } from '@zplayer/shared/music'
import { useMusicDownloadStore } from '@/stores/music-download'
import { downloadSong } from '@/utils/music-download'
import { scheduleDataSync } from '@/utils/webdav'

const props = withDefaults(defineProps<{
  song: MusicSong
  /** 0=不显示序号（默认），1-50=显示排名 */
  index?: number
  /** 列表上下文：点击后跳转播放器时传入 playlist 切歌 */
  playlist?: MusicSong[]
  /** 是否显示「加入歌单」入口（合集项自动隐藏） */
  showPlaylistActions?: boolean
  /** 歌单详情模式：显示「移出歌单」按钮并隐藏「加入歌单」 */
  removable?: boolean
}>(), {
  showPlaylistActions: true,
  removable: false,
})

const emit = defineEmits<{
  /** 单击：父级可拦截做自定义行为（如榜单页可能拦截） */
  tap: [song: MusicSong]
  /** 歌单详情页「移出歌单」 */
  remove: [song: MusicSong]
}>()

const musicFavStore = useMusicFavoriteStore()
const playlistStore = useMusicPlaylistStore()
const musicDownloadStore = useMusicDownloadStore()
const musicStore = useMusicStore()
const { playSong } = useMusic()

const showIndex = computed(() => props.index && props.index > 0)
const isFav = computed(() => musicFavStore.isFavorite(props.song.id, props.song.source))
const isPodium = computed(() => props.index && props.index <= 3)
const isDownloaded = computed(() => !props.song.isCollection && musicDownloadStore.isDownloaded(props.song))
const isDownloading = computed(() => {
  if (props.song.isCollection) return false
  const a = musicDownloadStore.getActive(props.song)
  return !!a && a.status === 'downloading'
})

// 加入歌单：半屏选择器 + 新建歌单弹层
const showPicker = ref(false)
const showCreate = ref(false)
const newName = ref('')

const showAddBtn = computed(() => props.showPlaylistActions && !props.song.isCollection && !props.removable)

function isInPlaylist(id: string): boolean {
  return playlistStore.hasSong(id, props.song.id, props.song.source)
}

function addToPlaylist(id: string) {
  const pl = playlistStore.getPlaylist(id)
  if (!pl) return
  const result = playlistStore.addSong(id, props.song)
  if (result === 'exists') uni.showToast({ title: `已在歌单「${pl.name}」中`, icon: 'none' })
  else if (result === 'full') uni.showToast({ title: `歌单「${pl.name}」已满`, icon: 'none' })
  else {
    uni.showToast({ title: `已加入歌单「${pl.name}」`, icon: 'success' })
    scheduleDataSync()
  }
  showPicker.value = false
}

function openCreate() {
  newName.value = ''
  showCreate.value = true
}

function createAndAdd() {
  const name = newName.value.trim()
  if (!name) {
    uni.showToast({ title: '请输入歌单名称', icon: 'none' })
    return
  }
  const id = playlistStore.create(name)
  if (!id) {
    uni.showToast({ title: `歌单数量已达上限（${MAX_PLAYLISTS}）`, icon: 'none' })
    showCreate.value = false
    return
  }
  const pl = playlistStore.getPlaylist(id)!
  playlistStore.addSong(id, props.song)
  showCreate.value = false
  showPicker.value = false
  uni.showToast({ title: `已加入歌单「${pl.name}」`, icon: 'success' })
  scheduleDataSync()
}

function formatDuration(s: number): string {
  if (!s || s <= 0) return '--:--'
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${String(sec).padStart(2, '0')}`
}

async function onTap() {
  if (props.song.isCollection) {
    // 合集项跳转合集详情（与现有 music/index 行为一致）
    uni.navigateTo({
      url: `/pages-sub/music-collection/index?bvid=${encodeURIComponent(props.song.id)}&title=${encodeURIComponent(props.song.title)}&artist=${encodeURIComponent(props.song.artist)}&cover=${encodeURIComponent(props.song.cover)}`,
    })
    return
  }
  const ok = await playSong(props.song, props.playlist)
  if (ok) uni.navigateTo({ url: '/pages-sub/music-player/index' })
  emit('tap', props.song)
}

function onToggleFav() {
  musicFavStore.toggle(props.song)
  scheduleDataSync()
}

async function onDownload() {
  if (props.song.isCollection) return
  if (isDownloaded.value) {
    uni.showToast({ title: '已下载', icon: 'none' })
    return
  }
  if (isDownloading.value) {
    uni.showToast({ title: '正在下载中', icon: 'none' })
    return
  }
  await downloadSong(props.song)
}

/** 看 MV：跳 MV 播放页（MV 页自管音乐暂停/恢复） */
function onPlayMv() {
  if (props.song.isCollection || !props.song.mvId) return
  uni.navigateTo({
    url: `/pages-sub/music-mv/index?mvId=${encodeURIComponent(props.song.mvId)}&title=${encodeURIComponent(props.song.title)}&artist=${encodeURIComponent(props.song.artist)}&cover=${encodeURIComponent(props.song.cover)}&source=${encodeURIComponent(props.song.source)}`,
  })
}

/** 歌手名跳歌手详情页（music/artist 页面已存在；无 artistId 的源不可跳） */
function onArtistTap() {
  const s = props.song
  if (!s.artistId || s.isCollection) return
  uni.navigateTo({
    url: `/pages-sub/music/artist/index?id=${encodeURIComponent(s.artistId)}&source=${encodeURIComponent(s.source)}&name=${encodeURIComponent(s.artist)}&avatar=${encodeURIComponent(s.cover)}`,
  })
}

/** 下一首播放：插到当前歌之后（无正在播则直接开播） */
function playNext() {
  if (props.song.isCollection) return
  if (!musicStore.currentSong) {
    void playSong(props.song, props.playlist)
    return
  }
  musicStore.insertAfterCurrent(props.song)
  uni.showToast({ title: '已在下一首播放', icon: 'none' })
}
</script>

<template>
  <view class="song-item" :class="{ active: isFav }" @tap="onTap">
    <view v-if="showIndex" class="song-index" :class="{ podium: isPodium }">
      <text class="song-index-text">
        {{ index }}
      </text>
    </view>
    <view class="song-cover" :style="song.cover ? { backgroundImage: `url(${song.cover})` } : {}">
      <view v-if="song.vip" class="vip-badge">
        VIP
      </view>
    </view>
    <view class="song-info">
      <text class="song-title">
        {{ song.title }}
      </text>
      <text
        class="song-artist"
        :class="{ link: song.artistId && !song.isCollection }"
        @tap.stop="onArtistTap"
      >
        {{ song.artist || '未知歌手' }}
      </text>
    </view>
    <view class="song-actions" @tap.stop>
      <view v-if="!song.isCollection" class="song-action-btn" @tap.stop="playNext">
        <wd-icon name="next" size="18px" color="var(--zy-text-dim)" />
      </view>
      <view v-if="song.mvId && !song.isCollection" class="song-action-btn mv-btn" @tap.stop="onPlayMv">
        <text class="mv-btn-text">
          MV
        </text>
      </view>
      <view v-if="showAddBtn" class="song-action-btn" @tap.stop="showPicker = true">
        <wd-icon name="add" size="18px" color="var(--zy-text-dim)" />
      </view>
      <!-- #ifdef APP-PLUS -->
      <view v-if="!song.isCollection" class="song-action-btn" @tap.stop="onDownload">
        <wd-icon
          :name="isDownloaded ? 'check' : 'download'"
          size="18px"
          :color="isDownloaded ? 'var(--zy-accent)' : 'var(--zy-text-dim)'"
        />
      </view>
      <!-- #endif -->
      <view v-if="removable" class="song-action-btn" @tap.stop="emit('remove', song)">
        <wd-icon name="delete" size="18px" color="var(--zy-text-dim)" />
      </view>
      <view class="song-action-btn" @tap.stop="onToggleFav">
        <wd-icon
          :name="isFav ? 'star-fill' : 'star'"
          size="18px"
          :color="isFav ? 'var(--zy-accent)' : 'var(--zy-text-dim)'"
        />
      </view>
    </view>
    <text class="song-duration">
      {{ formatDuration(song.duration) }}
    </text>

    <!-- 加入歌单：半屏选择器 -->
    <view v-if="showPicker" class="picker-mask" @tap="showPicker = false">
      <view class="picker-sheet app-shell-dock" @tap.stop>
        <view class="picker-header">
          <text class="picker-title">
            加入歌单
          </text>
          <view class="picker-close" @tap="showPicker = false">
            <wd-icon name="close" size="18px" color="var(--zy-text-dim)" />
          </view>
        </view>
        <scroll-view scroll-y class="picker-list">
          <view
            v-for="pl in playlistStore.playlists"
            :key="pl.id"
            class="picker-item"
            :class="{ checked: isInPlaylist(pl.id) }"
            @tap="!isInPlaylist(pl.id) && addToPlaylist(pl.id)"
          >
            <view class="picker-item-cover" :style="pl.songs[0]?.cover ? { backgroundImage: `url(${pl.songs[0].cover})` } : {}" />
            <text class="picker-item-name">
              {{ pl.name }}
            </text>
            <text class="picker-item-count">
              {{ pl.songs.length }} 首
            </text>
            <text v-if="isInPlaylist(pl.id)" class="picker-item-check">
              已添加
            </text>
          </view>
          <view v-if="!playlistStore.playlists.length" class="picker-empty">
            <text class="picker-empty-text">
              还没有歌单，先新建一个吧
            </text>
          </view>
        </scroll-view>
        <view class="picker-footer" @tap="openCreate">
          <wd-icon name="add" size="18px" color="var(--zy-accent)" />
          <text class="picker-footer-text">
            新建歌单并加入
          </text>
        </view>
      </view>
    </view>

    <!-- 新建歌单弹层 -->
    <view v-if="showCreate" class="picker-mask" @tap="showCreate = false">
      <view class="create-sheet app-shell-dock" @tap.stop>
        <text class="create-title">
          新建歌单
        </text>
        <input
          v-model="newName"
          class="create-input"
          placeholder="输入歌单名称"
          :maxlength="30"
          confirm-type="done"
          @confirm="createAndAdd"
        >
        <view class="create-actions">
          <view class="create-btn cancel" @tap="showCreate = false">
            取消
          </view>
          <view class="create-btn ok" @tap="createAndAdd">
            创建并加入
          </view>
        </view>
      </view>
    </view>
  </view>
</template>

<style lang="scss" scoped>
.song-item {
  display: flex;
  align-items: center;
  gap: 20rpx;
  padding: 16rpx 32rpx;

  &:active {
    background: var(--zy-bg-card-hover);
  }

  &.active {
    background: color-mix(in srgb, var(--zy-accent) 8%, transparent);

    .song-title { color: var(--zy-accent); }
  }
}

.song-index {
  width: 40rpx;
  flex-shrink: 0;
  text-align: center;
  font-variant-numeric: tabular-nums;

  &.podium .song-index-text {
    color: var(--zy-accent);
    font-weight: 700;
  }
}

.song-index-text {
  font-size: 26rpx;
  font-weight: 600;
  color: var(--zy-text-dim);
}

.song-cover {
  width: 80rpx;
  height: 80rpx;
  border-radius: 12rpx;
  background-color: var(--zy-bg-card);
  background-size: cover;
  background-position: center;
  flex-shrink: 0;
  position: relative;
}

.vip-badge {
  position: absolute;
  top: 0;
  left: 0;
  z-index: 5;
  padding: 2rpx 8rpx;
  font-size: 18rpx;
  font-weight: 700;
  font-style: italic;
  line-height: 1.4;
  color: #4a3000;
  background: linear-gradient(135deg, #ffe066, #f5c518);
  border-bottom-right-radius: 10rpx;
}

.song-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4rpx;
}

.song-title {
  font-size: 28rpx;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.song-artist {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;

  &.link {
    color: var(--zy-text-secondary);

    &:active { color: var(--zy-accent); }
  }
}

.mv-btn {
  border: 1rpx solid var(--zy-border);
  border-radius: 8rpx;
}

.mv-btn-text {
  font-size: 20rpx;
  font-weight: 700;
  color: var(--zy-accent);
  font-style: italic;
}

.song-actions {
  flex-shrink: 0;
  display: flex;
  align-items: center;
}

.song-action-btn {
  width: 56rpx;
  height: 56rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;

  &:active { opacity: 0.6; }
}

.song-duration {
  font-size: 24rpx;
  color: var(--zy-text-dim);
  flex-shrink: 0;
  min-width: 64rpx;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

/* 半屏选择器 / 新建弹层 */
.picker-mask {
  position: fixed;
  inset: 0;
  z-index: 999;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  background: rgba(0, 0, 0, 0.45);
}

.picker-sheet {
  display: flex;
  flex-direction: column;
  max-height: 72vh;
  background: var(--zy-bg-card);
  border-radius: 24rpx 24rpx 0 0;
  padding: 24rpx 32rpx calc(24rpx + env(safe-area-inset-bottom));
}

.picker-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 16rpx;
}

.picker-title {
  font-size: 32rpx;
  font-weight: 600;
  color: var(--zy-text);
}

.picker-close {
  width: 56rpx;
  height: 56rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}

.picker-list {
  max-height: 52vh;
}

.picker-item {
  display: flex;
  align-items: center;
  gap: 20rpx;
  padding: 16rpx 8rpx;
  border-bottom: 1rpx solid var(--zy-border);

  &:active { background: var(--zy-bg-card-hover); }

  &.checked { opacity: 0.55; }
}

.picker-item-cover {
  width: 64rpx;
  height: 64rpx;
  border-radius: 10rpx;
  background-color: var(--zy-bg);
  background-size: cover;
  background-position: center;
  flex-shrink: 0;
}

.picker-item-name {
  flex: 1;
  min-width: 0;
  font-size: 28rpx;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.picker-item-count {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  flex-shrink: 0;
}

.picker-item-check {
  font-size: 22rpx;
  color: var(--zy-accent);
  flex-shrink: 0;
}

.picker-empty {
  padding: 48rpx 0;
  text-align: center;
}

.picker-empty-text {
  font-size: 26rpx;
  color: var(--zy-text-dim);
}

.picker-footer {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10rpx;
  margin-top: 16rpx;
  padding: 20rpx 0 4rpx;
  border-top: 1rpx solid var(--zy-border);

  &:active { opacity: 0.6; }
}

.picker-footer-text {
  font-size: 28rpx;
  font-weight: 600;
  color: var(--zy-accent);
}

/* 新建歌单输入弹层 */
.create-sheet {
  background: var(--zy-bg-card);
  border-radius: 24rpx;
  padding: 32rpx;
  margin: 0 48rpx calc(30vh + env(safe-area-inset-bottom));
}

.create-title {
  display: block;
  text-align: center;
  font-size: 32rpx;
  font-weight: 600;
  color: var(--zy-text);
  margin-bottom: 24rpx;
}

.create-input {
  height: 80rpx;
  padding: 0 24rpx;
  border-radius: 12rpx;
  background: var(--zy-bg);
  border: 1rpx solid var(--zy-border);
  font-size: 28rpx;
  color: var(--zy-text);
}

.create-actions {
  display: flex;
  gap: 20rpx;
  margin-top: 28rpx;
}

.create-btn {
  flex: 1;
  height: 80rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 12rpx;
  font-size: 28rpx;

  &.cancel {
    color: var(--zy-text-secondary);
    background: var(--zy-bg);
  }

  &.ok {
    color: #fff;
    background: var(--zy-accent);
    font-weight: 600;
  }

  &:active { opacity: 0.7; }
}
</style>