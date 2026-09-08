<script setup lang="ts">
import type { MusicSong } from '@zplayer/shared/music'

import { useMusicFavoriteStore, useMusicPlaylistStore } from '@zplayer/shared/music'
import SongItem from '@/components/music/SongItem.vue'
import { scheduleDataSync } from '@/utils/webdav'

definePage({
  layout: 'default',
  style: {
    navigationStyle: 'custom',
    navigationBarTitleText: '',
  },
})

const playlistStore = useMusicPlaylistStore()
const favoriteStore = useMusicFavoriteStore()
const { playSong } = useMusic()
const { statusBarHeight } = useStatusBar()

const playlistId = ref('')
const playlist = computed(() => playlistStore.getPlaylist(playlistId.value))
const songs = computed<MusicSong[]>(() => playlist.value?.songs ?? [])

const coverOf = computed(() => playlist.value?.songs[0]?.cover || playlist.value?.cover || '')

function goBack() {
  uni.navigateBack({ delta: 1 })
}

async function playAll() {
  if (!songs.value.length) return
  const ok = await playSong(songs.value[0], songs.value)
  if (ok) uni.navigateTo({ url: '/pages-sub/music-player/index' })
}

function onRemoveSong(song: MusicSong) {
  const pl = playlist.value
  if (!pl) return
  playlistStore.removeSong(pl.id, song.id, song.source)
  scheduleDataSync()
  uni.showToast({ title: `已移出「${pl.name}」`, icon: 'none' })
}

/* 重命名 */
const showRename = ref(false)
const renameName = ref('')

function openRename() {
  const pl = playlist.value
  if (!pl) return
  renameName.value = pl.name
  showRename.value = true
}

function submitRename() {
  const name = renameName.value.trim()
  if (!name) {
    uni.showToast({ title: '请输入歌单名称', icon: 'none' })
    return
  }
  const pl = playlist.value
  if (pl) {
    playlistStore.rename(pl.id, name)
    scheduleDataSync()
  }
  showRename.value = false
}

/* 从收藏导入 */
function importFromFavorites() {
  const pl = playlist.value
  if (!pl) return
  const added = playlistStore.addSongs(pl.id, favoriteStore.favorites)
  if (added > 0) {
    uni.showToast({ title: `已从收藏导入 ${added} 首`, icon: 'success' })
    scheduleDataSync()
  }
  else {
    uni.showToast({ title: '收藏中无新增歌曲', icon: 'none' })
  }
}

/* 清空 / 删除 */
function onClear() {
  const pl = playlist.value
  if (!pl || !pl.songs.length) return
  uni.showModal({
    title: '清空歌单',
    content: `确定清空歌单「${pl.name}」？歌曲不会被删除`,
    success: (res) => {
      if (!res.confirm) return
      playlistStore.clear(pl.id)
      scheduleDataSync()
    },
  })
}

function onRemovePlaylist() {
  const pl = playlist.value
  if (!pl) return
  uni.showModal({
    title: '删除歌单',
    content: `确定删除歌单「${pl.name}」？此操作不可恢复`,
    success: (res) => {
      if (!res.confirm) return
      playlistStore.remove(pl.id)
      scheduleDataSync()
      goBack()
    },
  })
}

onLoad((options) => {
  const opts = (options || {}) as Record<string, string | undefined>
  // APP 端 uni-app 不自动 decode queryString，H5 会自动 decode；
  // decodeURIComponent 对已解码的明文是 no-op，统一调用兼容两端
  playlistId.value = decodeURIComponent(opts.id || '')
})
</script>

<template>
  <view class="playlist-page" :style="{ paddingTop: `${statusBarHeight}px` }">
    <view class="header">
      <view class="back-btn" @tap="goBack">
        <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
      </view>
      <text class="header-title">
        {{ playlist?.name || '歌单' }}
      </text>
      <view class="header-placeholder" />
    </view>

    <template v-if="playlist">
      <view class="hero">
        <view
          class="hero-cover"
          :style="coverOf ? { backgroundImage: `url(${coverOf})` } : {}"
        >
          <view v-if="!coverOf" class="hero-cover-empty">
            <wd-icon name="note" size="36px" color="var(--zy-text-dim)" />
          </view>
        </view>
        <view class="hero-info">
          <text class="hero-name">
            {{ playlist.name }}
          </text>
          <text class="hero-count">
            {{ songs.length }} 首
          </text>
          <view class="play-all-btn" @tap="playAll">
            <wd-icon name="play" size="16px" color="#fff" />
            <text class="play-all-text">
              播放全部
            </text>
          </view>
        </view>
      </view>

      <view class="toolbar">
        <view class="tool-btn" @tap="openRename">
          <wd-icon name="edit" size="16px" color="var(--zy-text-secondary)" />
          <text class="tool-btn-text">
            重命名
          </text>
        </view>
        <view class="tool-btn" @tap="importFromFavorites">
          <wd-icon name="add" size="16px" color="var(--zy-text-secondary)" />
          <text class="tool-btn-text">
            从收藏导入
          </text>
        </view>
        <view v-if="songs.length" class="tool-btn" @tap="onClear">
          <wd-icon name="close" size="16px" color="var(--zy-text-secondary)" />
          <text class="tool-btn-text">
            清空
          </text>
        </view>
        <view class="tool-btn tool-btn-danger" @tap="onRemovePlaylist">
          <wd-icon name="delete" size="16px" color="#ef4444" />
          <text class="tool-btn-text">
            删除歌单
          </text>
        </view>
      </view>

      <scroll-view v-if="songs.length" scroll-y class="list-scroll">
        <view class="list">
          <SongItem
            v-for="(song, idx) in songs"
            :key="`${song.source}-${song.id}`"
            :song="song"
            :index="idx + 1"
            :playlist="songs"
            removable
            @remove="onRemoveSong"
          />
        </view>
      </scroll-view>

      <view v-else class="state">
        <text class="state-text">
          歌单还是空的，去音乐库或搜索页把喜欢的歌加进来
        </text>
      </view>
    </template>

    <view v-else class="state">
      <text class="state-text">
        歌单不存在或已被删除
      </text>
      <view class="state-back" @tap="goBack">
        返回
      </view>
    </view>

    <!-- 重命名弹层 -->
    <view v-if="showRename" class="sheet-mask" @tap="showRename = false">
      <view class="sheet app-shell-dock" @tap.stop>
        <text class="sheet-title">
          重命名歌单
        </text>
        <input
          v-model="renameName"
          class="sheet-input"
          placeholder="输入新名称"
          :maxlength="30"
          confirm-type="done"
          @confirm="submitRename"
        >
        <view class="sheet-actions">
          <view class="sheet-btn cancel" @tap="showRename = false">
            取消
          </view>
          <view class="sheet-btn ok" @tap="submitRename">
            保存
          </view>
        </view>
      </view>
    </view>
  </view>
</template>

<style lang="scss" scoped>
.playlist-page {
  height: 100vh;
  display: flex;
  flex-direction: column;
  background: var(--zy-bg);
  overflow: hidden;
}

/* Header */
.header {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  height: 88rpx;
  padding: 0 24rpx;
  background: var(--zy-bg);
}

.back-btn,
.header-placeholder {
  width: 64rpx;
  height: 64rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.back-btn:active { opacity: 0.6; }

.header-title {
  flex: 1;
  text-align: center;
  font-size: 32rpx;
  font-weight: 700;
  color: var(--zy-text);
  letter-spacing: 0.5rpx;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 0 8rpx;
}

/* Hero */
.hero {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 24rpx;
  padding: 16rpx 32rpx 20rpx;
  background: var(--zy-bg);
}

.hero-cover {
  width: 140rpx;
  height: 140rpx;
  border-radius: 16rpx;
  background-color: var(--zy-bg-card);
  background-size: cover;
  background-position: center;
  flex-shrink: 0;
  box-shadow: 0 4rpx 16rpx rgba(0, 0, 0, 0.15);
  overflow: hidden;
}

.hero-cover-empty {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.hero-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 12rpx;
}

.hero-name {
  font-size: 32rpx;
  font-weight: 700;
  color: var(--zy-text);
  letter-spacing: 0.5rpx;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hero-count {
  font-size: 24rpx;
  color: var(--zy-text-dim);
  font-variant-numeric: tabular-nums;
}

.play-all-btn {
  display: inline-flex;
  align-items: center;
  gap: 8rpx;
  align-self: flex-start;
  margin-top: 4rpx;
  padding: 12rpx 28rpx;
  background: var(--zy-accent);
  border-radius: 40rpx;
  transition: opacity 0.2s, transform 0.15s;

  &:active {
    opacity: 0.85;
    transform: scale(0.97);
  }
}

.play-all-text {
  font-size: 26rpx;
  font-weight: 600;
  color: #fff;
  letter-spacing: 0.5rpx;
}

/* 操作栏 */
.toolbar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 12rpx;
  padding: 0 32rpx 20rpx;
  flex-wrap: wrap;
}

.tool-btn {
  display: flex;
  align-items: center;
  gap: 6rpx;
  padding: 10rpx 20rpx;
  border-radius: 32rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);

  &:active { opacity: 0.6; }
}

.tool-btn-text {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
  white-space: nowrap;
}

/* 列表 */
.list-scroll {
  flex: 1;
  min-height: 0;
  width: 100%;
}

.list {
  padding: 8rpx 0 64rpx;
}

/* 状态 */
.state {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 24rpx;
  min-height: 0;
  padding: 200rpx 0;
}

.state-text {
  font-size: 26rpx;
  color: var(--zy-text-dim);
  letter-spacing: 0.5rpx;
  text-align: center;
  padding: 0 48rpx;
}

.state-back {
  padding: 14rpx 48rpx;
  border-radius: 40rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  font-size: 26rpx;
  color: var(--zy-accent);
  font-weight: 600;

  &:active { opacity: 0.6; }
}

/* 重命名弹层 */
.sheet-mask {
  position: fixed;
  inset: 0;
  z-index: 999;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  background: rgba(0, 0, 0, 0.45);
}

.sheet {
  background: var(--zy-bg-card);
  border-radius: 24rpx 24rpx 0 0;
  padding: 32rpx 32rpx calc(32rpx + env(safe-area-inset-bottom));
}

.sheet-title {
  display: block;
  text-align: center;
  font-size: 32rpx;
  font-weight: 600;
  color: var(--zy-text);
  margin-bottom: 24rpx;
}

.sheet-input {
  height: 80rpx;
  padding: 0 24rpx;
  border-radius: 12rpx;
  background: var(--zy-bg);
  border: 1rpx solid var(--zy-border);
  font-size: 28rpx;
  color: var(--zy-text);
}

.sheet-actions {
  display: flex;
  gap: 20rpx;
  margin-top: 28rpx;
}

.sheet-btn {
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