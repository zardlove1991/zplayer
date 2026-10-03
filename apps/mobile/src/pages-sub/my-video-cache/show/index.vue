<script setup lang="ts">
import type { CachedEpisode } from '@/stores/video-cache'
import { proxyResourceUrl } from '@/api/http'
import { useCacheQuota } from '@/composables/useCacheQuota'
import { useVideoCache } from '@/composables/useVideoCache'
import { useVideoCacheStore } from '@/stores/video-cache'
import { checkShowCoverExists } from '@/utils/cache-video/cover'
import { toFileUrl } from '@/utils/cache-video/fs'
import { showCoverPath } from '@zplayer/shared/video-cache'
import CacheItem from '../components/CacheItem.vue'

definePage({
  layout: 'default',
  style: { navigationBarTitleText: '剧集缓存', navigationStyle: 'custom' },
})

const store = useVideoCacheStore()
const { removeShow } = useVideoCache()
const { refreshDiskInfo } = useCacheQuota()
const { statusBarHeight } = useStatusBar()

const siteId = ref('')
const videoId = ref('')
const videoName = ref('')

onLoad((options: any) => {
  // APP 端 onLoad options 的 queryString 不自动 decode([[uniapp-onload-options-not-auto-decoded-app]])
  siteId.value = decodeURIComponent(options.siteId || '')
  videoId.value = decodeURIComponent(options.videoId || '')
  videoName.value = decodeURIComponent(options.videoName || '')
})

/** 该剧所有缓存集。store.entries 变化时自动更新(响应式)。 */
const episodes = computed<CachedEpisode[]>(() => {
  if (!siteId.value || !videoId.value) return []
  return store.lookupShow(siteId.value, videoId.value)
    .slice()
    .sort((a, b) => a.epIndex - b.epIndex)
})

/** 按 playFlag 分组(同一线路的集放到一个 section)。 */
const groupedByFlag = computed(() => {
  const map = new Map<string, CachedEpisode[]>()
  for (const e of episodes.value) {
    const flag = e.playFlag || '默认线路'
    if (!map.has(flag)) map.set(flag, [])
    map.get(flag)!.push(e)
  }
  return Array.from(map.entries()).map(([flag, eps]) => ({ flag, eps }))
})

const totalCount = computed(() => episodes.value.length)
const totalBytes = computed(() =>
  episodes.value.reduce((s, e) => s + e.cachedBytes, 0),
)
const completedCount = computed(() =>
  episodes.value.filter(e => e.status === 'completed').length,
)

/** 剧封面:取该剧任意一集的 pic(所有集共享同一剧封面)。 */
const pic = computed(() => episodes.value.find(e => e.pic)?.pic || '')

/** 缩略图渲染:用 <image> 标签而不是 CSS background-image。
 *
 * 原因:webview 加载 file:///storage/emulated/0/... 在 Android 6+ scope storage 被系统
 * 静默拦截,表现为背景空白(无错误日志)。改用 <image> 标签后 APP 端走原生 image view,
 * file:// 加载稳定,且 onerror 事件可降级到下一档。详见 CacheItem.vue 注释。
 *
 * 三层降级:① 本地 file:// _cover.jpg  ② 在线 pic  ③ hsl 渐变 */
const localCoverExists = ref<boolean | null>(null)
const localCoverFailed = ref(false)
const onlineCoverFailed = ref(false)

const localCoverUrl = computed(() => {
  if (localCoverExists.value !== true) return ''
  if (!videoName.value || !videoId.value) return ''
  return toFileUrl(showCoverPath(videoName.value, videoId.value))
})
const onlineCoverUrl = computed(() => pic.value ? proxyResourceUrl(pic.value) : '')
const fallbackStyle = computed(() => {
  let h = 0
  for (const ch of videoName.value) {
    h = (h * 31 + ch.charCodeAt(0)) % 360
  }
  return { background: `linear-gradient(135deg, hsl(${h} 58% 55%), hsl(${(h + 40) % 360} 62% 45%))` }
})

async function probeLocalCover() {
  // #ifdef APP-PLUS
  if (!videoName.value || !videoId.value) return
  const coverPath = showCoverPath(videoName.value, videoId.value)
  localCoverExists.value = await checkShowCoverExists(coverPath)
  // #endif
}

function onLocalCoverError() {
  console.warn(`[thumb] show 本地封面加载失败,降级到 online: ${localCoverUrl.value}`)
  localCoverFailed.value = true
}
function onOnlineCoverError() {
  console.warn(`[thumb] show 在线封面加载失败,降级到渐变: ${onlineCoverUrl.value}`)
  onlineCoverFailed.value = true
}

const progressPct = computed(() => {
  if (!totalCount.value) return 0
  return Math.min(100, Math.round((completedCount.value / totalCount.value) * 100))
})

const mounted = ref(false)

onMounted(() => {
  const raf: (cb: () => void) => void =
    typeof requestAnimationFrame !== 'undefined'
      ? requestAnimationFrame
      : cb => setTimeout(cb, 16)
  raf(() => { mounted.value = true })
  void probeLocalCover()
})

onShow(() => {
  void refreshDiskInfo()
  void probeLocalCover()
})

function onBack() {
  uni.navigateBack()
}

function onEpRemoved() {
  void refreshDiskInfo()
}

interface PlayPayload {
  siteId: string
  videoId: string
  videoName: string
  epIndex: number
  epName: string
  playFlag: string
  playUrl: string
}

function onPlay(p: PlayPayload) {
  if (!p.playUrl) return
  const urls = JSON.stringify([p.playUrl])
  uni.navigateTo({
    url: `/pages-sub/player/index?id=${encodeURIComponent(p.videoId)}`
      + `&name=${encodeURIComponent(p.videoName)}`
      + `&flag=${encodeURIComponent(p.playFlag)}`
      + `&index=${p.epIndex}`
      + `&siteId=${encodeURIComponent(p.siteId)}`
      + `&urls=${encodeURIComponent(urls)}`,
  })
}

async function onClearShow() {
  const { confirm } = await uni.showModal({
    title: '清空整剧缓存',
    content: `移除「${videoName.value}」的所有本地缓存(共 ${totalCount.value} 集)?此操作不可撤销。`,
    confirmText: '清空',
    confirmColor: '#ef4444',
  })
  if (!confirm) return
  removeShow(siteId.value, videoId.value)
  uni.showToast({ title: '已清空', icon: 'none' })
  setTimeout(() => uni.navigateBack(), 400)
}

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B'
  if (bytes < 1024) return `${Math.ceil(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}
</script>

<template>
  <view
    class="page"
    :style="{
      paddingTop: `${statusBarHeight}px`,
      backgroundColor: 'var(--zy-bg)',
    }"
  >
    <!-- 导航栏 -->
    <view class="nav-bar" :class="{ 'is-mounted': mounted }">
      <view class="back-btn" @tap="onBack">
        <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
      </view>
      <text class="nav-title">
        {{ videoName || '剧集缓存' }}
      </text>
      <view class="nav-placeholder" />
    </view>

    <view class="app">
      <!-- 剧头部:封面 + 标题 + 聚合信息 + 清空按钮 -->
      <view class="show-header" :class="{ 'is-mounted': mounted }">
        <view class="header-thumb">
          <image
            v-if="localCoverExists === true && !localCoverFailed"
            :src="localCoverUrl"
            class="header-thumb-img"
            mode="aspectFill"
            @error="onLocalCoverError"
          />
          <image
            v-else-if="!onlineCoverFailed && onlineCoverUrl"
            :src="onlineCoverUrl"
            class="header-thumb-img"
            mode="aspectFill"
            @error="onOnlineCoverError"
          />
          <view v-else class="header-thumb-img" :style="fallbackStyle" />
          <view class="thumb-shade" />
        </view>
        <view class="header-info">
          <text class="header-title">
            {{ videoName }}
          </text>
          <text class="header-meta">
            {{ completedCount }}/{{ totalCount }} 集 · {{ formatBytes(totalBytes) }}
          </text>
          <wd-progress
            :percentage="progressPct"
            hide-text
            :stroke-width="8"
            custom-class="header-progress"
          />
        </view>
        <view class="header-action">
          <wd-button
            plain
            type="error"
            icon="delete"
            size="small"
            :round="false"
            @click="onClearShow"
          >
            清空
          </wd-button>
        </view>
      </view>

      <!-- 按线路分 section -->
      <view
        v-for="group in groupedByFlag"
        :key="group.flag"
        class="section"
        :class="{ 'is-mounted': mounted }"
      >
        <view class="section-header">
          <view class="section-title-row">
            <text class="section-title">
              {{ group.flag }}
            </text>
            <view class="section-count">
              {{ group.eps.length }}
            </view>
          </view>
        </view>
        <view class="card-list">
          <CacheItem
            v-for="(entry, idx) in group.eps"
            :key="entry.key"
            :entry="entry"
            :style="{ '--row-delay': `${idx * 40}ms` }"
            @removed="onEpRemoved"
            @play="onPlay"
          />
        </view>
      </view>

      <!-- Empty -->
      <view v-if="!totalCount" class="empty-state" :class="{ 'is-mounted': mounted }">
        <wd-status-tip image="content" tip="该剧暂无缓存" />
      </view>
    </view>
  </view>
</template>

<style lang="scss" scoped>
.page {
  min-height: 100vh;
  font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Segoe UI', system-ui, sans-serif;
  background:
    radial-gradient(ellipse at 0% 0%, color-mix(in srgb, var(--zy-accent) 4%, transparent) 0%, transparent 50%),
    radial-gradient(ellipse at 100% 100%, color-mix(in srgb, var(--zy-accent) 3%, transparent) 0%, transparent 50%),
    var(--zy-bg);
  padding-bottom: 80rpx;
  -webkit-font-smoothing: antialiased;
}

.nav-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12rpx 32rpx 16rpx;
  opacity: 0;
  transform: translateY(-6rpx);
  transition: opacity 400ms ease, transform 400ms ease;
}
.nav-bar.is-mounted { opacity: 1; transform: translateY(0); }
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
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  padding: 0 16rpx;
}
.nav-placeholder {
  width: 72rpx;
}

.app {
  padding: 0 32rpx;
}

/* ---------- 剧头部 ---------- */
.show-header {
  display: flex;
  gap: 24rpx;
  padding: 28rpx 24rpx;
  background: var(--zy-bg-card);
  border-radius: 28rpx;
  border: 1rpx solid var(--zy-border);
  margin-bottom: 40rpx;
  opacity: 0;
  transform: translateY(10rpx);
  transition: opacity 520ms 80ms cubic-bezier(0.22, 1, 0.36, 1),
              transform 520ms 80ms cubic-bezier(0.22, 1, 0.36, 1);
}
.show-header.is-mounted { opacity: 1; transform: translateY(0); }
.header-thumb {
  position: relative;
  flex-shrink: 0;
  width: 140rpx;
  height: 190rpx;
  border-radius: 18rpx;
  overflow: hidden;
  background-color: var(--zy-bg-card-hover);
  background-size: cover;
  background-position: center;
}
.header-thumb-img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}
.thumb-shade {
  position: absolute;
  inset: 0;
  background: radial-gradient(ellipse at center, transparent 40%, rgba(0, 0, 0, 0.2) 100%);
}
.header-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 12rpx;
}
.header-title {
  font-size: 32rpx;
  font-weight: 700;
  color: var(--zy-text);
  line-height: 1.3;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.header-meta {
  font-size: 24rpx;
  color: var(--zy-text-dim);
  font-variant-numeric: tabular-nums;
}
.header-action {
  align-self: center;
}

/* ---------- Section ---------- */
.section {
  margin-bottom: 40rpx;
  opacity: 0;
  transform: translateY(10rpx);
  transition: opacity 540ms 180ms cubic-bezier(0.22, 1, 0.36, 1),
              transform 540ms 180ms cubic-bezier(0.22, 1, 0.36, 1);
}
.section.is-mounted { opacity: 1; transform: translateY(0); }
.section-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 24rpx;
  padding: 0 4rpx;
}
.section-title-row {
  display: flex;
  align-items: center;
  gap: 12rpx;
}
.section-title {
  font-size: 22rpx;
  font-weight: 600;
  color: var(--zy-text-dim);
  text-transform: uppercase;
  letter-spacing: 0.06em;
}
.section-count {
  min-width: 32rpx;
  text-align: center;
  font-size: 20rpx;
  font-weight: 600;
  color: var(--zy-accent);
  background: color-mix(in srgb, var(--zy-accent) 15%, transparent);
  padding: 4rpx 12rpx;
  border-radius: 10rpx;
  font-variant-numeric: tabular-nums;
}
.card-list {
  display: flex;
  flex-direction: column;
  gap: 16rpx;
}

/* ---------- Empty ---------- */
.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  padding: 100rpx 40rpx;
  opacity: 0;
  transform: translateY(10rpx);
  transition: opacity 600ms 220ms cubic-bezier(0.22, 1, 0.36, 1),
              transform 600ms 220ms cubic-bezier(0.22, 1, 0.36, 1);
}
.empty-state.is-mounted { opacity: 1; transform: translateY(0); }
</style>
