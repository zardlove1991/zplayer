<script setup lang="ts">
import { onShow } from '@dcloudio/uni-app'
import { useSettingStore } from '@zplayer/shared/video'
/**
 * 缓存管理（4 类聚合）— 对齐 desktop CacheManager。
 *
 * 4 tab：
 *   - 视频：跳 my-video-cache（已有详细管理页）+ 顶部聚合占用
 *   - 音乐：已下载歌曲列表 + 删除
 *   - 小说：已缓存书列表 + 删除
 *   - 漫画：mobile 暂未实现离线缓存，显示「敬请期待」
 *
 * 顶部聚合占用 = video + music + novel 字节和（comic 暂未计入）。
 * 磁盘百分比用 video-cache store 已有的 diskTotalBytes。
 */
import { computed, ref } from 'vue'
import { proxyResourceUrl } from '@/api/http'
import { useMusic } from '@/composables/useMusic'
import { useMusicDownloadStore } from '@/stores/music-download'
import { useNovelCacheStore } from '@/stores/novel-cache'
import { useVideoCacheStore } from '@zplayer/shared/video-cache'
import { removeDownloadedSong } from '@/utils/music-download'
import { removeNovelBook } from '@/utils/novel-cache'

definePage({
  layout: 'default',
  style: { navigationBarTitleText: '缓存管理', navigationStyle: 'custom' },
})

const statusBarHeight = uni.getSystemInfoSync().statusBarHeight || 0
const settingStore = useSettingStore()
const activeTab = ref<'video' | 'music' | 'novel' | 'comic'>('video')

const videoStore = useVideoCacheStore()
const musicDownloadStore = useMusicDownloadStore()
const novelCacheStore = useNovelCacheStore()
const { playSong } = useMusic()

// ─── 聚合占用 ────────────────────────────────────────────

const totalBytes = computed(() =>
  videoStore.totalBytes + musicDownloadStore.totalDownloadedBytes + novelCacheStore.totalBytes,
)

const diskPct = computed(() => {
  if (!videoStore.diskTotalBytes) return 0
  return Math.min(100, Math.round((totalBytes.value / videoStore.diskTotalBytes) * 100))
})

function formatBytes(n: number): string {
  if (!n) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let i = 0
  let v = n
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`
}

function formatDate(ts: number): string {
  if (!ts) return ''
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

// ─── 音乐 ────────────────────────────────────────────────

const downloadedSongs = computed(() =>
  musicDownloadStore.downloadedSongs.slice().sort((a, b) => b.downloadedAt - a.downloadedAt),
)

async function onRemoveSong(song: import('@zplayer/shared/music').MusicSong) {
  uni.showModal({
    title: '删除缓存',
    content: `删除《${song.title}》的本地缓存？`,
    success: async (res) => {
      if (!res.confirm) return
      await removeDownloadedSong(song)
      uni.showToast({ title: '已删除', icon: 'success' })
    },
  })
}

async function onPlaySong(song: import('@zplayer/shared/music').MusicSong) {
  const ok = await playSong(song)
  if (ok) uni.navigateTo({ url: '/pages-sub/music-player/index' })
}

async function clearAllMusic() {
  if (!downloadedSongs.value.length) return
  uni.showModal({
    title: '清空音乐缓存',
    content: `删除全部 ${downloadedSongs.value.length} 首已下载歌曲？`,
    success: async (res) => {
      if (!res.confirm) return
      for (const s of downloadedSongs.value.slice()) {
        await removeDownloadedSong(s.song)
      }
      uni.showToast({ title: '已清空', icon: 'success' })
    },
  })
}

// ─── 小说 ────────────────────────────────────────────────

const cachedBooks = computed(() => novelCacheStore.cachedBooks)

async function onRemoveBook(book: { site: string, bookId: string, title: string }) {
  uni.showModal({
    title: '删除缓存',
    content: `删除《${book.title}》的全部缓存章节？`,
    success: async (res) => {
      if (!res.confirm) return
      await removeNovelBook(book.site, book.bookId)
      uni.showToast({ title: '已删除', icon: 'success' })
    },
  })
}

function onReadBook(book: { site: string, bookId: string, title: string }) {
  uni.navigateTo({
    url: `/pages-sub/novel-reader/index?site=${book.site}&bookId=${encodeURIComponent(book.bookId)}&chapter=0&title=${encodeURIComponent(book.title)}`,
  })
}

async function clearAllNovel() {
  if (!cachedBooks.value.length) return
  uni.showModal({
    title: '清空小说缓存',
    content: `删除全部 ${cachedBooks.value.length} 本书的缓存？`,
    success: async (res) => {
      if (!res.confirm) return
      for (const b of cachedBooks.value.slice()) {
        await removeNovelBook(b.site, b.bookId)
      }
      uni.showToast({ title: '已清空', icon: 'success' })
    },
  })
}

// ─── 视频跳转 ────────────────────────────────────────────

function goToVideoCache() {
  uni.navigateTo({ url: '/pages-sub/my-video-cache/index' })
}

onShow(() => {
  // store 响应式，无需额外拉数据
})

function goBack() {
  uni.navigateBack()
}
</script>

<template>
  <view class="page" :style="{ paddingTop: `${statusBarHeight}px` }">
    <view class="nav-bar">
      <view class="back-btn" @tap="goBack">
        <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
      </view>
      <text class="nav-title">
        缓存管理
      </text>
      <view class="nav-placeholder" />
    </view>

    <!-- 聚合存储概览 -->
    <view class="overview">
      <view class="overview-row">
        <text class="overview-label">
          总占用
        </text>
        <text class="overview-value">
          {{ formatBytes(totalBytes) }}
        </text>
      </view>
      <view class="overview-bar">
        <view class="overview-bar-fill" :style="{ width: `${diskPct}%` }" />
      </view>
      <view class="overview-row overview-dim">
        <text>视频 {{ formatBytes(videoStore.totalBytes) }}</text>
        <text>音乐 {{ formatBytes(musicDownloadStore.totalDownloadedBytes) }}</text>
        <text>小说 {{ formatBytes(novelCacheStore.totalBytes) }}</text>
        <text>磁盘 {{ diskPct }}%</text>
      </view>
    </view>

    <wd-tabs
      v-model="activeTab"
      sticky
      :sticky-offset="statusBarHeight + 44"
      swipeable
      animated
      auto-line-width
      :color="settingStore.currentThemeColor.primary"
      inactive-color="var(--zy-text-secondary)"
    >
      <!-- ═══ 视频 ═══ -->
      <wd-tab title="视频" name="video">
        <view class="tab-pane">
          <view class="row-item" @tap="goToVideoCache">
            <view class="row-main">
              <text class="row-name">
                视频缓存管理
              </text>
              <text class="row-meta">
                {{ videoStore.entries ? `已缓存 ${Object.keys(videoStore.entries).length} 部剧 · ${formatBytes(videoStore.totalBytes)}` : formatBytes(videoStore.totalBytes) }}
              </text>
            </view>
            <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
          </view>
          <text class="pane-hint">
            点按进入视频缓存详细管理（下载/删除/导出 mp4）
          </text>
        </view>
      </wd-tab>

      <!-- ═══ 音乐 ═══ -->
      <wd-tab title="音乐" name="music">
        <view class="tab-pane">
          <view class="pane-bar">
            <text class="pane-label">
              已下载 {{ downloadedSongs.length }} 首
            </text>
            <view v-if="downloadedSongs.length" class="pane-btn" @tap="clearAllMusic">
              <text class="pane-btn-text danger">
                全部清空
              </text>
            </view>
          </view>

          <view v-if="downloadedSongs.length" class="row-list">
            <view v-for="d in downloadedSongs" :key="d.key" class="row-item">
              <view
                v-if="d.song.cover"
                class="row-cover"
                :style="{ backgroundImage: `url(${proxyResourceUrl(d.song.cover)})` }"
              />
              <view v-else class="row-cover row-cover-empty">
                <wd-icon name="music" size="16px" color="var(--zy-text-dim)" />
              </view>
              <view class="row-main" @tap="onPlaySong(d.song)">
                <view class="row-name-line">
                  <text class="row-name">
                    {{ d.song.title }}
                  </text>
                </view>
                <text class="row-meta">
                  {{ d.song.artist || '未知歌手' }} · {{ formatDate(d.downloadedAt) }}
                </text>
              </view>
              <view class="row-actions">
                <view class="row-arrow" @tap="onRemoveSong(d.song)">
                  <wd-icon name="delete" size="16px" color="var(--zy-danger, #e5484d)" />
                </view>
              </view>
            </view>
          </view>
          <view v-else class="empty-area">
            <text class="empty-text">
              暂无已下载歌曲
            </text>
            <text class="empty-hint">
              在歌曲列表点「下载」图标缓存歌曲
            </text>
          </view>
        </view>
      </wd-tab>

      <!-- ═══ 小说 ═══ -->
      <wd-tab title="小说" name="novel">
        <view class="tab-pane">
          <view class="pane-bar">
            <text class="pane-label">
              已缓存 {{ cachedBooks.length }} 本
            </text>
            <view v-if="cachedBooks.length" class="pane-btn" @tap="clearAllNovel">
              <text class="pane-btn-text danger">
                全部清空
              </text>
            </view>
          </view>

          <view v-if="cachedBooks.length" class="row-list">
            <view v-for="b in cachedBooks" :key="b.key" class="row-item">
              <view
                v-if="b.coverUrl"
                class="row-cover"
                :style="{ backgroundImage: `url(${proxyResourceUrl(b.coverUrl)})` }"
              />
              <view v-else class="row-cover row-cover-empty">
                <wd-icon name="book" size="16px" color="var(--zy-text-dim)" />
              </view>
              <view class="row-main" @tap="onReadBook(b)">
                <view class="row-name-line">
                  <text class="row-name">
                    {{ b.title }}
                  </text>
                </view>
                <text class="row-meta">
                  {{ b.chapterCount }} 章 · {{ formatBytes(b.totalBytes) }} · {{ formatDate(b.updatedAt) }}
                </text>
              </view>
              <view class="row-actions">
                <view class="row-arrow" @tap="onRemoveBook(b)">
                  <wd-icon name="delete" size="16px" color="var(--zy-danger, #e5484d)" />
                </view>
              </view>
            </view>
          </view>
          <view v-else class="empty-area">
            <text class="empty-text">
              暂无已缓存小说
            </text>
            <text class="empty-hint">
              阅读时点「缓存本章」或详情页点「缓存全书」
            </text>
          </view>
        </view>
      </wd-tab>

      <!-- ═══ 漫画 ═══ -->
      <wd-tab title="漫画" name="comic">
        <view class="tab-pane">
          <view class="empty-area">
            <wd-icon name="image" size="48px" color="var(--zy-text-dim)" />
            <text class="empty-text">
              漫画离线缓存
            </text>
            <text class="empty-hint">
              mobile 端尚未实现，敬请期待
            </text>
          </view>
        </view>
      </wd-tab>
    </wd-tabs>
  </view>
</template>

<style lang="scss" scoped>
.page {
  min-height: 100vh;
  background: var(--zy-bg);
}
.nav-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12rpx 32rpx 16rpx;
}
.back-btn {
  width: 72rpx;
  height: 72rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}
.nav-title {
  flex: 1;
  text-align: center;
  font-size: 36rpx;
  font-weight: 700;
  color: var(--zy-text);
}
.nav-placeholder {
  width: 72rpx;
}

/* 聚合占用概览 */
.overview {
  margin: 8rpx 24rpx 16rpx;
  padding: 24rpx;
  background: var(--zy-bg-card);
  border-radius: 16rpx;
  border: 1rpx solid var(--zy-border);
}
.overview-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.overview-label {
  font-size: 26rpx;
  color: var(--zy-text-secondary);
}
.overview-value {
  font-size: 36rpx;
  font-weight: 700;
  color: var(--zy-text);
  font-variant-numeric: tabular-nums;
}
.overview-bar {
  height: 8rpx;
  background: var(--zy-border);
  border-radius: 4rpx;
  overflow: hidden;
  margin: 16rpx 0 12rpx;
}
.overview-bar-fill {
  height: 100%;
  background: var(--zy-accent);
  transition: width 0.3s;
}
.overview-dim {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  gap: 16rpx;
}

.tab-pane {
  padding: 16rpx 24rpx 40rpx;
}
.pane-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16rpx 0;
}
.pane-label {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
}
.pane-btn {
  padding: 8rpx 16rpx;
  border: 1rpx solid var(--zy-border);
  border-radius: 24rpx;
}
.pane-btn-text {
  font-size: 24rpx;
  color: var(--zy-accent);
}
.pane-btn-text.danger {
  color: var(--zy-danger, #e5484d);
}

.pane-hint {
  display: block;
  margin-top: 16rpx;
  font-size: 22rpx;
  color: var(--zy-text-dim);
  line-height: 1.5;
}

.row-list {
  display: flex;
  flex-direction: column;
  gap: 12rpx;
  margin-top: 8rpx;
}
.row-item {
  display: flex;
  align-items: center;
  gap: 16rpx;
  padding: 16rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 16rpx;

  &:active {
    background: rgba(var(--wot-color-theme-rgb), 0.06);
  }
}
.row-cover {
  width: 72rpx;
  height: 72rpx;
  border-radius: 10rpx;
  background-color: var(--zy-bg);
  background-size: cover;
  background-position: center;
  flex-shrink: 0;
}
.row-cover-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--zy-bg-card);
}
.row-main {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 4rpx;
  min-width: 0;
}
.row-name-line {
  display: flex;
  align-items: center;
  gap: 8rpx;
}
.row-name {
  font-size: 28rpx;
  font-weight: 500;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.row-meta {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.row-actions {
  display: flex;
  align-items: center;
  gap: 8rpx;
}
.row-arrow {
  width: 48rpx;
  height: 48rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}

.empty-area {
  padding: 80rpx 0;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12rpx;
}
.empty-text {
  font-size: 28rpx;
  color: var(--zy-text-dim);
}
.empty-hint {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  opacity: 0.7;
}
</style>
