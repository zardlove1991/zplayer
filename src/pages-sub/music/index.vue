<template>
  <view class="music-page">
    <!-- Header -->
    <view class="music-header" :style="{ paddingTop: `${statusBarHeight}px` }">
      <view class="header-top">
        <view class="back-btn" @tap="goBack">
          <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
        </view>
        <view class="source-picker" @tap="showSourceSheet = true">
          <text class="source-name">{{ activePlatformName }}</text>
          <wd-icon name="arrow-down" size="14px" color="var(--zy-text-secondary)" />
        </view>
        <view class="nav-action-btn" @tap="onGoMine">
          <wd-icon name="user" size="22px" color="var(--zy-text)" />
        </view>
      </view>
      <view class="search-bar">
        <wd-icon name="search" size="18px" color="var(--zy-text-secondary)" />
        <input
          class="search-input"
          placeholder="搜索歌曲、歌手"
          placeholder-class="search-placeholder"
          confirm-type="search"
          :value="keyword"
          @confirm="onSearch"
          @input="keyword = ($event as any).detail.value"
        />
        <view v-if="keyword" class="search-clear" @tap="clearSearch">
          <wd-icon name="close-fill" size="16px" color="var(--zy-text-dim)" />
        </view>
      </view>

      <!-- 分类榜单 tab（浏览模式，固定酷我榜单） -->
      <scroll-view v-if="!keyword" scroll-x class="bang-tabs" :show-scrollbar="false">
        <view
          v-for="tab in bangTabs"
          :key="tab.id"
          class="bang-tab"
          :class="{ active: activeBangId === tab.id }"
          @tap="onSelectBang(tab.id)"
        >
          <text>{{ tab.name }}</text>
        </view>
      </scroll-view>
    </view>

    <!-- Loading -->
    <view v-if="loading" class="song-list skeleton-list">
      <view v-for="i in 6" :key="i" class="skeleton-song">
        <view class="skeleton-cover" />
        <view class="skeleton-info">
          <view class="skeleton-title" />
          <view class="skeleton-artist" />
        </view>
      </view>
    </view>

    <!-- Song list -->
    <scroll-view v-else-if="currentSongs.length" scroll-y class="song-scroll" :style="scrollStyle">
      <view class="song-list">
        <view
          v-for="(song, idx) in currentSongs"
          :key="`${song.source}-${song.id}`"
          class="song-item"
          :class="{ active: isActiveSong(song) }"
          @tap="onSongTap(song, idx)"
        >
          <view class="song-cover" :style="song.cover ? { backgroundImage: `url(${song.cover})` } : {}">
            <view v-if="!keyword && idx < 3" class="song-rank" :class="`rank-${idx + 1}`">
              <text class="rank-num">{{ idx + 1 }}</text>
            </view>
            <view v-if="song.vip" class="vip-badge">VIP</view>
          </view>
          <view class="song-info">
            <text class="song-title">{{ song.title }}</text>
            <text class="song-artist">{{ formatSongSubtitle(song) }}</text>
          </view>
          <view class="song-actions" @tap.stop>
            <view
              class="song-action-btn"
              :class="{ fav: musicFavStore.isFavorite(song.id, song.source) }"
              @tap.stop="onToggleFav(song)"
            >
              <wd-icon
                :name="musicFavStore.isFavorite(song.id, song.source) ? 'star-fill' : 'star'"
                size="18px"
                :color="musicFavStore.isFavorite(song.id, song.source) ? 'var(--zy-accent)' : 'var(--zy-text-dim)'"
              />
            </view>
          </view>
          <text class="song-duration">{{ formatDuration(song.duration) }}</text>
        </view>
      </view>
    </scroll-view>

    <!-- Empty -->
    <view v-else class="empty-state">
      <wd-icon name="search" size="48px" color="var(--zy-text-dim)" />
      <text class="empty-text">{{ keyword ? '没有搜索结果' : '搜索发现好音乐' }}</text>
    </view>

    <!-- Source picker action sheet -->
    <wd-action-sheet
      v-model="showSourceSheet"
      title="选择音乐源"
      :close-on-click-action="true"
      @close="showSourceSheet = false"
    >
      <view class="source-list">
        <view
          v-for="p in platforms"
          :key="p.source"
          class="source-item"
          :class="{ active: activeSource === p.source }"
          @tap="onSelectSource(p.source)"
        >
          <text class="source-item-name">{{ p.name }}</text>
          <wd-icon v-if="activeSource === p.source" name="check" :color="settingStore.currentThemeColor.primary" size="20px" />
        </view>
      </view>
      <wd-gap :height="50" />
    </wd-action-sheet>
  </view>
</template>

<script setup lang="ts">
import { getAllMusicPlatforms, getHotSongs } from '@/adapters/music/factory'
import type { MusicSong } from '@/adapters/music/types'
import { useMusic } from '@/composables/useMusic'
import { useMusicFavoriteStore } from '@/stores/music-favorite'
import { useSettingStore } from '@/stores/setting'
import { formatDuration } from '@/utils/format-time'

definePage({
  layout: 'default',
  style: {
    navigationStyle: 'custom',
    navigationBarTitleText: '',
  },
})

const settingStore = useSettingStore()
const musicFavStore = useMusicFavoriteStore()
const { musicStore, playSong, search } = useMusic()

const { statusBarHeight } = useStatusBar()
const platforms = getAllMusicPlatforms()
const activeSource = ref(platforms[0]?.source || 'kuwo')
const keyword = ref('')
const currentSongs = ref<MusicSong[]>([])
const loading = ref(false)
const showSourceSheet = ref(false)
const headerHeight = shallowRef(0)

// 分类榜单 tab（酷我榜单 id），浏览模式按分类拉取；source picker 仅用于搜索选源
const bangTabs = [
  { id: 16, name: '热歌' },
  { id: 17, name: '新歌' },
  { id: 93, name: '飙升' },
  { id: 158, name: '抖音' },
]
const activeBangId = ref(16)

const activePlatformName = computed(() => {
  return platforms.find(p => p.source === activeSource.value)?.name || ''
})

const sysInfo = uni.getSystemInfoSync()

const scrollStyle = computed(() => {
  const headerH = statusBarHeight + headerHeight.value
  const miniPlayerH = musicStore.currentSong ? 48 : 0
  const available = sysInfo.windowHeight - headerH - miniPlayerH
  return { height: `${Math.max(available, 200)}px` }
})

function goBack() {
  uni.navigateBack({ delta: 1 })
}

async function loadHotSongs() {
  if (keyword.value.trim()) return
  loading.value = true
  try {
    // 浏览固定走酷我榜单，按当前分类拉取
    currentSongs.value = await getHotSongs('kuwo', 30, activeBangId.value)
  }
  catch {
    currentSongs.value = []
  }
  finally {
    loading.value = false
  }
}

function onSelectBang(id: number) {
  if (activeBangId.value === id) return
  activeBangId.value = id
  loadHotSongs()
}

async function onSearch() {
  if (!keyword.value.trim()) return
  await doSearch()
}

async function doSearch() {
  loading.value = true
  try {
    currentSongs.value = await search(activeSource.value, keyword.value.trim())
  }
  catch {
    currentSongs.value = []
  }
  finally {
    loading.value = false
  }
}

function clearSearch() {
  keyword.value = ''
  loadHotSongs()
}

function onSelectSource(source: string) {
  activeSource.value = source
  showSourceSheet.value = false
  // 浏览模式固定酷我榜单，切源只影响后续搜索
  if (keyword.value.trim()) doSearch()
}

function onSongTap(song: MusicSong, idx: number) {
  // B 站合集项：跳详情页拆出分P 后再播放
  if (song.isCollection) {
    uni.navigateTo({
      url: `/pages-sub/music-collection/index?bvid=${encodeURIComponent(song.id)}&title=${encodeURIComponent(song.title)}&artist=${encodeURIComponent(song.artist)}&cover=${encodeURIComponent(song.cover)}`,
    })
    return
  }
  playSong(song, currentSongs.value)
}

function onToggleFav(song: MusicSong) {
  musicFavStore.toggle(song)
}

function isActiveSong(song: MusicSong): boolean {
  const cur = musicStore.currentSong
  return cur?.id === song.id && cur?.source === song.source
}

/**
 * 列表项副标题：B 站合集项标「合集」，其他源保留「歌手 · 专辑」格式。
 */
function formatSongSubtitle(song: MusicSong): string {
  if (song.isCollection) {
    return song.artist ? `${song.artist} · 合集` : '合集'
  }
  const parts: string[] = []
  if (song.artist) parts.push(song.artist)
  if (song.album) parts.push(song.album)
  return parts.join(' · ')
}

onMounted(() => {
  const query = uni.createSelectorQuery()
  query
    .select('.music-header')
    .boundingClientRect((rect: any) => {
      if (rect) headerHeight.value = rect.height
    })
    .exec()
  loadHotSongs()
})

function onGoMine() {
  uni.navigateTo({ url: '/pages-sub/music-mine/index' })
}
</script>

<style lang="scss" scoped>
.music-page {
  height: 100vh;
  overflow: hidden;
  background: var(--zy-bg);
  display: flex;
  flex-direction: column;
}

.music-header {
  flex-shrink: 0;
  background: var(--zy-bg);
}

.header-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12rpx 32rpx;
}

.nav-action-btn {
  width: 72rpx;
  height: 72rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;

  &:active {
    opacity: 0.6;
  }
}

.back-btn {
  width: 72rpx;
  height: 72rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}

.source-picker {
  display: flex;
  align-items: center;
  gap: 8rpx;
  padding: 12rpx 28rpx;
  border-radius: 32rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
}

.source-name {
  font-size: 28rpx;
  font-weight: 600;
  color: var(--zy-text);
}

.search-bar {
  display: flex;
  align-items: center;
  gap: 16rpx;
  margin: 8rpx 32rpx 16rpx;
  padding: 16rpx 24rpx;
  border-radius: 40rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
}

.bang-tabs {
  white-space: nowrap;
  padding: 0 24rpx 12rpx;
}

.bang-tab {
  display: inline-block;
  padding: 10rpx 28rpx;
  margin-right: 16rpx;
  font-size: 26rpx;
  color: var(--zy-text-secondary);
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 32rpx;
  transition: all 0.2s;

  &.active {
    color: #fff;
    background: var(--zy-accent);
    border-color: var(--zy-accent);
    font-weight: 600;
  }
}

.search-input {
  flex: 1;
  font-size: 28rpx;
  color: var(--zy-text);
}

.search-placeholder {
  color: var(--zy-text-dim);
  font-size: 28rpx;
}

.search-clear {
  padding: 4rpx;
}

/* Source picker sheet */
.source-list {
  padding: 0 32rpx;
}

.source-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 28rpx 0;
  border-bottom: 1rpx solid var(--zy-border);

  &:last-child {
    border-bottom: none;
  }

  &.active .source-item-name {
    color: var(--zy-accent);
  }
}

.source-item-name {
  font-size: 28rpx;
  color: var(--zy-text);
}

/* Song list */
.song-scroll {
  width: 100%;
}

.song-list {
  padding: 8rpx 0;
}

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

    .song-title {
      color: var(--zy-accent);
    }
  }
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

.song-rank {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  border-radius: 12rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.45);
}

.rank-num {
  font-size: 28rpx;
  font-weight: 800;
  color: #fff;
}

.rank-1 .rank-num { color: #FFD700; }
.rank-2 .rank-num { color: #C0C0C0; }
.rank-3 .rank-num { color: #CD7F32; }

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
}

.song-actions {
  flex-shrink: 0;
}

.song-action-btn {
  width: 56rpx;
  height: 56rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;

  &:active {
    opacity: 0.6;
  }
}

.song-duration {
  font-size: 24rpx;
  color: var(--zy-text-dim);
  flex-shrink: 0;
  min-width: 64rpx;
  text-align: right;
}

/* Empty */
.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 200rpx 0;
  gap: 20rpx;
}

.empty-text {
  font-size: 26rpx;
  color: var(--zy-text-dim);
}

/* Skeleton */
.skeleton-list {
  padding: 8rpx 32rpx;
}

.skeleton-song {
  display: flex;
  align-items: center;
  gap: 20rpx;
  padding: 16rpx 0;
}

.skeleton-cover {
  width: 80rpx;
  height: 80rpx;
  border-radius: 12rpx;
  background: linear-gradient(110deg, var(--zy-bg-card) 30%, var(--zy-bg-card-hover) 50%, var(--zy-bg-card) 70%);
  background-size: 200% 100%;
  animation: shimmer 1.5s ease-in-out infinite;
}

.skeleton-info {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 8rpx;
}

.skeleton-title,
.skeleton-artist {
  height: 24rpx;
  border-radius: 4rpx;
  background: linear-gradient(110deg, var(--zy-bg-card) 30%, var(--zy-bg-card-hover) 50%, var(--zy-bg-card) 70%);
  background-size: 200% 100%;
  animation: shimmer 1.5s ease-in-out infinite;
}

.skeleton-artist {
  width: 60%;
  height: 20rpx;
}

@keyframes shimmer {
  0% { background-position: 200% 0; }
  100% { background-position: -200% 0; }
}
</style>
