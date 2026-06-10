<template>
  <view class="music-page">
    <view class="music-header">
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
    </view>

    <wd-tabs
      v-model="activeSource"
      sticky
      :sticky-offset="headerHeight"
      swipeable
      animated
      auto-line-width
      :color="settingStore.currentThemeColor.primary"
      inactive-color="var(--zy-text-secondary)"
      @change="onSourceChange"
    >
      <wd-tab v-for="p in platforms" :key="p.source" :title="p.name" :name="p.source">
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
              </view>
              <view class="song-info">
                <text class="song-title">{{ song.title }}</text>
                <text class="song-artist">{{ song.artist }}{{ song.album ? ` · ${song.album}` : '' }}</text>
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
      </wd-tab>
    </wd-tabs>
  </view>
</template>

<script setup lang="ts">
import { getAllMusicPlatforms, getHotSongs } from '@/adapters/music/factory'
import type { MusicSong } from '@/adapters/music/types'
import { useMusic } from '@/composables/useMusic'
import { useMusicFavoriteStore } from '@/stores/music-favorite'
import { useSettingStore } from '@/stores/setting'

definePage({
  layout: 'tabbar',
  style: {
    navigationBarTitleText: '',
    navigationStyle: 'custom',
  },
})

const settingStore = useSettingStore()
const musicFavStore = useMusicFavoriteStore()
const { musicStore, playSong, search } = useMusic()

const platforms = getAllMusicPlatforms()
const activeSource = ref(platforms[0]?.source || 'kuwo')
const keyword = ref('')
const currentSongs = ref<MusicSong[]>([])
const loading = ref(false)
const headerHeight = ref(0)

const sysInfo = uni.getSystemInfoSync()

const scrollStyle = computed(() => {
  const tabBarH = calcTabBarHeight()
  const miniPlayerH = musicStore.currentSong ? 96 : 0
  const available = sysInfo.windowHeight - headerHeight.value - 44 - tabBarH - miniPlayerH
  return { height: `${Math.max(available, 200)}px` }
})

function calcTabBarHeight() {
  if (sysInfo.safeArea && typeof sysInfo.safeArea.bottom === 'number' && sysInfo.safeArea.bottom < sysInfo.windowHeight)
    return sysInfo.windowHeight - sysInfo.safeArea.bottom
  return 50 + (sysInfo.safeAreaInsets?.bottom || 0)
}

async function loadHotSongs() {
  if (keyword.value.trim()) return
  loading.value = true
  try {
    currentSongs.value = await getHotSongs(activeSource.value, 30)
  }
  catch {
    currentSongs.value = []
  }
  finally {
    loading.value = false
  }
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

function onSourceChange({ name }: { name: string | number }) {
  activeSource.value = String(name)
  if (keyword.value.trim()) doSearch()
  else loadHotSongs()
}

function onSongTap(song: MusicSong, idx: number) {
  playSong(song, currentSongs.value)
}

function onToggleFav(song: MusicSong) {
  musicFavStore.toggle(song)
}

function isActiveSong(song: MusicSong): boolean {
  const cur = musicStore.currentSong
  return cur?.id === song.id && cur?.source === song.source
}

function formatDuration(secs: number): string {
  if (!secs) return '--:--'
  const m = Math.floor(secs / 60)
  const s = Math.floor(secs % 60)
  return `${m}:${String(s).padStart(2, '0')}`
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
</script>

<style lang="scss" scoped>
.music-page {
  height: 100vh;
  overflow: hidden;
  background: var(--zy-bg);
  display: flex;
  flex-direction: column;
}

:deep(.wd-tabs) {
  flex: 1;
  min-height: 0;
}

.music-header {
  display: flex;
  align-items: center;
  padding: 60rpx 32rpx 16rpx;
  flex-shrink: 0;
}

.search-bar {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 16rpx;
  padding: 16rpx 24rpx;
  border-radius: 40rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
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
