<script setup lang="ts">
import type { MusicMvItem, MusicSong } from '@zplayer/shared/music'
import {
  getArtistHotSongs, getArtistMvs, getMusicAdapter, resolveMusicSource,
} from '@zplayer/shared/music'
import MvCard from '@/components/music/MvCard.vue'
import MvGridSkeleton from '@/components/music/MvGridSkeleton.vue'
import SongItem from '@/components/music/SongItem.vue'
import PlaylistPickSheet from '@/components/music/PlaylistPickSheet.vue'
import SongRowSkeleton from '@/components/music/SongRowSkeleton.vue'

definePage({
  layout: 'default',
  style: {
    navigationStyle: 'custom',
    navigationBarTitleText: '',
  },
})

const { playSong } = useMusic()
const { statusBarHeight } = useStatusBar()

// 加入歌单页面级弹层（SongItem 行内 fixed 弹层在部分上下文会偏出屏幕，统一由页面根承接）
const pickerSong = ref<MusicSong | null>(null)

const source = shallowRef('')
const id = ref('')
const name = ref('')
const avatar = ref('')
const songs = ref<MusicSong[]>([])
const loading = ref(false)
const error = ref(false)

// ── 歌曲分页（getArtistSongs 按 offset 续拉；源不支持分页时回退一次性 hot songs） ──
const SONGS_PAGE_SIZE = 30
const songsHasMore = ref(false)
const songsLoadingMore = ref(false)
const activeView = ref<'songs' | 'mvs'>('songs')

async function loadSongsPage(offset: number, first: boolean) {
  const adapter = getMusicAdapter(source.value)
  if (!adapter?.getArtistSongs) {
    if (first) {
      songs.value = await getArtistHotSongs(resolveMusicSource('getArtistHotSongs'), id.value, 30, name.value || undefined)
    }
    songsHasMore.value = false
    return
  }
  const res = await adapter.getArtistSongs(id.value, name.value || undefined, offset, SONGS_PAGE_SIZE)
  const batch = res?.songs || []
  if (first) songs.value = batch
  else songs.value.push(...batch)
  songsHasMore.value = !!res?.nextOffset && batch.length > 0
}

async function loadMoreSongs() {
  if (!songsHasMore.value || songsLoadingMore.value || loading.value) return
  songsLoadingMore.value = true
  try {
    await loadSongsPage(songs.value.length, false)
  }
  catch { /* 滚动加载失败静默，可继续滚动重试 */ }
  finally {
    songsLoadingMore.value = false
  }
}

// ── 歌手 MV（tab 懒加载：首次切到 MV 视图才拉；滚动到底续拉） ──
const mvs = ref<MusicMvItem[]>([])
const mvsLoading = ref(false)
const mvsHasMore = ref(false)
const mvsLoadingMore = ref(false)
const mvsLoadedOnce = ref(false)
const MV_PAGE_SIZE = 30

/** 视图切换（歌曲/MV），首次进 MV 视图才发请求 */
function switchView(view: 'songs' | 'mvs') {
  if (activeView.value === view) return
  activeView.value = view
  if (view === 'mvs' && !mvsLoadedOnce.value) {
    mvsLoadedOnce.value = true
    void loadArtistMvs(0)
  }
}

async function loadArtistMvs(offset = 0) {
  if (!id.value) return
  if (offset === 0 ? mvsLoading.value : mvsLoadingMore.value) return
  if (offset === 0) mvsLoading.value = true
  else mvsLoadingMore.value = true
  try {
    const res = await getArtistMvs(resolveMusicSource('getArtistMvs'), id.value, offset, MV_PAGE_SIZE)
    if (offset === 0) mvs.value = res.mvs
    else mvs.value.push(...res.mvs)
    mvsHasMore.value = res.hasMore
  }
  catch {
    if (offset === 0) mvs.value = []
    else mvsHasMore.value = false
  }
  finally {
    mvsLoading.value = false
    mvsLoadingMore.value = false
  }
}

function onScrollToLower() {
  // 按当前视图续拉（歌曲 / MV 互不阻塞）
  if (activeView.value === 'songs' && songsHasMore.value) loadMoreSongs()
  else if (activeView.value === 'mvs' && mvsHasMore.value && !mvsLoadingMore.value) loadArtistMvs(mvs.value.length)
}

function onMvPlay(mv: MusicMvItem) {
  uni.navigateTo({
    url: `/pages-sub/music-mv/index?mvId=${encodeURIComponent(mv.id)}&title=${encodeURIComponent(mv.name)}&artist=${encodeURIComponent(mv.artist || name.value)}&cover=${encodeURIComponent(mv.cover)}&source=${encodeURIComponent(resolveMusicSource('getArtistMvs'))}`,
  })
}

async function loadDetail() {
  if (!id.value) return
  loading.value = true
  error.value = false
  songsHasMore.value = false
  activeView.value = 'songs'
  mvs.value = []
  mvsLoadedOnce.value = false
  mvsHasMore.value = false
  try {
    await loadSongsPage(0, true)
  }
  catch {
    error.value = true
  }
  finally {
    loading.value = false
  }
}

function goBack() { uni.navigateBack({ delta: 1 }) }

async function playAll() {
  if (!songs.value.length) return
  const ok = await playSong(songs.value[0], songs.value)
  if (ok) uni.navigateTo({ url: '/pages-sub/music-player/index' })
}

onLoad((options) => {
  const opts = (options || {}) as Record<string, string | undefined>
  // APP 端 uni-app 不自动 decode queryString，H5 会自动 decode；
  // decodeURIComponent 对已解码的明文是 no-op，统一调用兼容两端
  source.value = opts.source ? decodeURIComponent(opts.source) : ''
  id.value = opts.id || ''
  name.value = decodeURIComponent(opts.name || '') || '歌手'
  avatar.value = decodeURIComponent(opts.avatar || '')
  loadDetail()
})
</script>

<template>
  <view class="artist-page" :style="{ paddingTop: `${statusBarHeight}px` }">
    <view class="header">
      <view class="back-btn" @tap="goBack">
        <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
      </view>
      <text class="header-title">
        {{ name }}
      </text>
      <view class="header-placeholder" />
    </view>

    <view v-if="!loading && !error" class="hero">
      <view class="hero-avatar" :style="avatar ? { backgroundImage: `url(${avatar})` } : {}">
        <text v-if="!avatar" class="hero-avatar-fallback">
          {{ name.slice(0, 1) }}
        </text>
      </view>
      <text class="hero-name">
        {{ name }}
      </text>
      <text class="hero-count">
        {{ songs.length }} 首热门
      </text>
      <view v-if="songs.length" class="play-all-btn" @tap="playAll">
        <wd-icon name="play" size="16px" color="#fff" />
        <text class="play-all-text">
          播放热门歌曲
        </text>
      </view>
    </view>

    <template v-if="!loading && !error">
      <!-- 歌曲 / MV 视图切换 -->
      <view class="view-tabs">
        <view class="view-chip" :class="{ active: activeView === 'songs' }" @tap="switchView('songs')">
          <text class="view-chip-text">
            歌曲
          </text>
        </view>
        <view class="view-chip" :class="{ active: activeView === 'mvs' }" @tap="switchView('mvs')">
          <text class="view-chip-text">
            MV
          </text>
        </view>
      </view>

      <scroll-view scroll-y class="list-scroll" :lower-threshold="150" @scrolltolower="onScrollToLower">
        <!-- 歌曲视图 -->
        <view v-if="activeView === 'songs'">
          <view v-if="songs.length" class="list">
            <SongItem
              v-for="(song, idx) in songs"
              :key="`${song.source}-${song.id}`"
              :song="song"
              :index="idx + 1"
              :playlist="songs"
              @add="pickerSong = $event"
            />
          </view>
          <view v-else class="state">
            <text class="state-text">
              暂无热门歌曲
            </text>
          </view>
          <view v-if="songsLoadingMore" class="inline-tip">
            歌曲加载中…
          </view>
        </view>

        <!-- MV 视图 -->
        <view v-else>
          <MvGridSkeleton v-if="mvsLoading" class="mv-skel" />
          <template v-else-if="mvs.length">
            <view class="mv-grid">
              <MvCard v-for="mv in mvs" :key="mv.id" :mv="mv" @play="onMvPlay" />
            </view>
            <view v-if="mvsLoadingMore" class="inline-tip">
              加载中…
            </view>
            <view v-else-if="!mvsHasMore" class="inline-tip">
              - 没有更多了 -
            </view>
          </template>
          <view v-else class="state">
            <text class="state-text">
              该歌手暂无 MV
            </text>
          </view>
        </view>
      </scroll-view>
    </template>

    <template v-else-if="loading">
      <view class="skel-hero">
        <view class="zy-skel skel-hero-avatar" />
        <view class="zy-skel skel-hero-name" />
        <view class="zy-skel skel-hero-count" />
        <view class="zy-skel skel-hero-btn" />
      </view>
      <view class="skel-list">
        <SongRowSkeleton v-for="i in 10" :key="i" index />
      </view>
    </template>

    <view v-else-if="error" class="state" @tap="loadDetail">
      <text class="state-text">
        加载失败，点击重试
      </text>
    </view>
  </view>

  <PlaylistPickSheet :song="pickerSong" @close="pickerSong = null" />
</template>

<style lang="scss" scoped>
.artist-page {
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

/* Hero：居中布局 */
.hero {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16rpx;
  padding: 32rpx 32rpx 40rpx;
  background: var(--zy-bg);
}

.hero-avatar {
  width: 180rpx;
  height: 180rpx;
  border-radius: 50%;
  background-color: var(--zy-bg-card);
  background-size: cover;
  background-position: center;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  box-shadow: 0 8rpx 24rpx rgba(0, 0, 0, 0.18);
}

.hero-avatar-fallback {
  font-size: 72rpx;
  font-weight: 700;
  color: var(--zy-text-secondary);
  letter-spacing: -1rpx;
}

.hero-name {
  margin-top: 8rpx;
  font-size: 40rpx;
  font-weight: 700;
  color: var(--zy-text);
  letter-spacing: 1rpx;
  text-align: center;
  max-width: 600rpx;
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
  gap: 10rpx;
  margin-top: 12rpx;
  padding: 16rpx 48rpx;
  background: var(--zy-accent);
  border-radius: 48rpx;
  box-shadow: 0 4rpx 12rpx color-mix(in srgb, var(--zy-accent) 30%, transparent);
  transition: opacity 0.2s, transform 0.15s;

  &:active {
    opacity: 0.85;
    transform: scale(0.97);
  }
}

.play-all-text {
  font-size: 28rpx;
  font-weight: 600;
  color: #fff;
  letter-spacing: 0.5rpx;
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

/* 骨架屏（尺寸对齐居中 hero + SongItem） */
.skel-hero {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16rpx;
  padding: 32rpx 32rpx 40rpx;
}

.skel-hero-avatar {
  width: 180rpx;
  height: 180rpx;
  border-radius: 50%;
}

.skel-hero-name {
  width: 240rpx;
  height: 36rpx;
  margin-top: 8rpx;
}

.skel-hero-count {
  width: 140rpx;
  height: 22rpx;
}

.skel-hero-btn {
  width: 280rpx;
  height: 72rpx;
  border-radius: 48rpx;
  margin-top: 12rpx;
}

.skel-list {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.mv-skel {
  padding-top: 16rpx;
  padding-bottom: 32rpx;
}

/* 状态 */
.state {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 0;
  padding: 200rpx 0;
}

.state-text {
  font-size: 26rpx;
  color: var(--zy-text-dim);
  letter-spacing: 0.5rpx;
}

/* 歌曲 / MV 视图切换 */
.view-tabs {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 16rpx;
  padding: 8rpx 32rpx 16rpx;
}

.view-chip {
  padding: 10rpx 36rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 999rpx;

  &.active {
    background: var(--zy-accent);
    border-color: var(--zy-accent);
  }

  &:active { opacity: 0.7; }
}

.view-chip-text {
  font-size: 26rpx;
  color: var(--zy-text);

  .view-chip.active & { color: #fff; font-weight: 600; }
}

.inline-tip {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16rpx 0 24rpx;
  font-size: 24rpx;
  color: var(--zy-text-dim);
}

.mv-grid {
  display: grid;
  /* auto-fill：列数随屏宽自适应（手机 2 列不变） */
  grid-template-columns: repeat(auto-fill, minmax(300rpx, 1fr));
  gap: 24rpx 16rpx;
}
</style>
