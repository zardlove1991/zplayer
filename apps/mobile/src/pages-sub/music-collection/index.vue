<script setup lang="ts">
import type { MusicSong } from '@zplayer/shared/music'
import { getMusicAdapter } from '@zplayer/shared/music'
import { formatDuration } from '@/utils/format-time'

definePage({
  layout: 'default',
  style: {
    navigationStyle: 'custom',
    navigationBarTitleText: '',
  },
})

const { playSong } = useMusic()
const { statusBarHeight } = useStatusBar()

/**
 * 入口参数：
 * - bvid: B 站合集视频 id（必填）
 * - title/cover/artist: 列表项已展示的合集元信息，进入详情时先填充避免空白闪烁
 * - pageCount: 列表项若已有分P 数（暂未实现，可能为 0）
 */
const bvid = ref<string>('')
const collection = ref<MusicSong | null>(null)
const parts = ref<MusicSong[]>([])
const loading = ref(false)
const errorText = ref('')

onLoad((options) => {
  const opts = (options || {}) as Record<string, string | undefined>
  if (!opts.bvid) {
    errorText.value = '缺少合集 id'
    return
  }
  bvid.value = opts.bvid
  // APP 端 uni-app 不自动 decode queryString，H5 会自动 decode；
  // decodeURIComponent 对已解码的明文是 no-op，统一调用兼容两端
  // 列表已展示的信息立即填充
  collection.value = {
    id: opts.bvid,
    title: decodeURIComponent(opts.title || ''),
    artist: decodeURIComponent(opts.artist || ''),
    album: opts.bvid,
    cover: decodeURIComponent(opts.cover || ''),
    duration: 0,
    source: 'bilibili',
    isCollection: true,
    pageCount: opts.pageCount ? Number(opts.pageCount) : 0,
  }
  loadParts()
})

async function loadParts() {
  const adapter = getMusicAdapter('bilibili') as any
  if (!adapter?.getSongParts) {
    errorText.value = '当前音乐源不支持合集拆分'
    return
  }
  loading.value = true
  errorText.value = ''
  try {
    const list: MusicSong[] = await adapter.getSongParts(bvid.value)
    parts.value = list
    // 详情页拿到完整 pages 后，更新合集项的 pageCount 给后续用
    if (collection.value)
      collection.value.pageCount = list.length
  }
  catch (e: any) {
    errorText.value = e?.message || '加载分P 失败'
    parts.value = []
  }
  finally {
    loading.value = false
  }
}

function goBack() {
  uni.navigateBack({ delta: 1 })
}

/**
 * 「播放全部」= 从 P1 开始顺序播放整个合集。
 * playlist 传入完整分P 列表，store.pickNext/prev 才能在合集内正确切歌。
 */
async function playAll() {
  if (!parts.value.length) return
  const first = parts.value[0]
  const ok = await playSong(first, parts.value)
  if (ok) uni.navigateTo({ url: '/pages-sub/music-player/index' })
}

/**
 * 单曲播放：playlist 同样传完整分P 列表，
 * 这样在播放器里点「下一首」会沿合集继续，而不是停在该曲。
 */
async function playPart(song: MusicSong) {
  const ok = await playSong(song, parts.value)
  if (ok) uni.navigateTo({ url: '/pages-sub/music-player/index' })
}
</script>

<template>
  <view class="page" :style="{ paddingTop: `${statusBarHeight}px` }">
    <!-- Header -->
    <view class="header">
      <view class="back-btn" @tap="goBack">
        <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
      </view>
      <text class="header-title">
        合集详情
      </text>
      <view class="header-placeholder" />
    </view>

    <!-- Collection meta -->
    <view v-if="collection" class="meta">
      <view class="meta-cover" :style="collection.cover ? { backgroundImage: `url(${collection.cover})` } : {}" />
      <view class="meta-info">
        <text class="meta-title">
          {{ collection.title }}
        </text>
        <text class="meta-artist">
          {{ collection.artist || '未知UP主' }}
        </text>
        <text v-if="parts.length" class="meta-count">
          共 {{ parts.length }} 首
        </text>
      </view>
    </view>

    <!-- Play all -->
    <view class="actions">
      <view class="play-all-btn" :class="{ disabled: !parts.length }" @tap="playAll">
        <wd-icon name="play" size="20px" color="#fff" />
        <text class="play-all-text">
          播放全部
        </text>
      </view>
    </view>

    <!-- Loading -->
    <view v-if="loading" class="state">
      <text class="state-text">
        加载分P 中…
      </text>
    </view>

    <!-- Error -->
    <view v-else-if="errorText" class="state">
      <text class="state-text state-error">
        {{ errorText }}
      </text>
    </view>

    <!-- Empty -->
    <view v-else-if="!parts.length" class="state">
      <text class="state-text">
        该合集暂无分P
      </text>
    </view>

    <!-- Part list -->
    <scroll-view v-else scroll-y class="parts-scroll">
      <view class="parts-list">
        <view
          v-for="(part, idx) in parts"
          :key="part.id"
          class="part-item"
          @tap="playPart(part)"
        >
          <text class="part-index">
            {{ idx + 1 }}
          </text>
          <view class="part-info">
            <text class="part-title">
              {{ part.title }}
            </text>
            <text class="part-meta">
              {{ formatDuration(part.duration) }}
            </text>
          </view>
        </view>
      </view>
    </scroll-view>
  </view>
</template>

<style lang="scss" scoped>
.page {
  height: 100vh;
  background: var(--zy-bg);
  display: flex;
  flex-direction: column;
}

.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12rpx 32rpx;
}

.back-btn {
  width: 72rpx;
  height: 72rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}

.header-placeholder {
  width: 72rpx;
  height: 72rpx;
}

.header-title {
  flex: 1;
  text-align: center;
  font-size: 30rpx;
  font-weight: 600;
  color: var(--zy-text);
}

.meta {
  display: flex;
  gap: 24rpx;
  padding: 16rpx 32rpx 24rpx;
}

.meta-cover {
  width: 180rpx;
  height: 180rpx;
  border-radius: 16rpx;
  background-color: var(--zy-bg-card);
  background-size: cover;
  background-position: center;
  flex-shrink: 0;
}

.meta-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 10rpx;
}

.meta-title {
  font-size: 30rpx;
  font-weight: 700;
  color: var(--zy-text);
  line-height: 1.4;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.meta-artist {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
}

.meta-count {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  margin-top: 4rpx;
}

.actions {
  padding: 0 32rpx 16rpx;
}

.play-all-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12rpx;
  height: 80rpx;
  border-radius: 40rpx;
  background: var(--zy-accent);
  box-shadow: 0 4rpx 16rpx rgba(0, 0, 0, 0.12);

  &.disabled {
    opacity: 0.5;
  }

  &:active:not(.disabled) {
    transform: scale(0.98);
  }
}

.play-all-text {
  font-size: 28rpx;
  font-weight: 600;
  color: #fff;
}

.state {
  padding: 80rpx 0;
  text-align: center;
}

.state-text {
  font-size: 26rpx;
  color: var(--zy-text-dim);
}

.state-error {
  color: var(--zy-text-secondary);
}

.parts-scroll {
  flex: 1;
  min-height: 0;
}

.parts-list {
  padding: 8rpx 0 32rpx;
}

.part-item {
  display: flex;
  align-items: center;
  gap: 20rpx;
  padding: 18rpx 32rpx;

  &:active {
    background: var(--zy-bg-card-hover);
  }
}

.part-index {
  width: 48rpx;
  flex-shrink: 0;
  font-size: 26rpx;
  font-weight: 600;
  color: var(--zy-text-dim);
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.part-info {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16rpx;
}

.part-title {
  flex: 1;
  min-width: 0;
  font-size: 28rpx;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.part-meta {
  flex-shrink: 0;
  font-size: 24rpx;
  color: var(--zy-text-dim);
  font-variant-numeric: tabular-nums;
}
</style>
