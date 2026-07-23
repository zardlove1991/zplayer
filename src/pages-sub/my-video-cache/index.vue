<script setup lang="ts">
import { useVideoCacheStore } from '@/stores/video-cache'
import CacheItem from './components/CacheItem.vue'
import QuotaBar from './components/QuotaBar.vue'

definePage({
  layout: 'default',
  style: { navigationBarTitleText: '视频缓存', navigationStyle: 'custom' },
})

const store = useVideoCacheStore()
const { cleanupLegacyCache } = useVideoCache()
const { statusBarHeight } = useStatusBar()

const sortedEntries = computed(() =>
  Object.values(store.entries).sort((a, b) => b.lastAccessedAt - a.lastAccessedAt),
)

/** 全局编号：每个 entry 一个 ARCH-NNNN，按 lastAccessedAt 倒序派生。
 *  编号语义来自纸质档案柜（archive box / 馆藏编号），跟"个人影像档案"叙事对齐。 */
const numberedEntries = computed(() =>
  sortedEntries.value.map((entry, i) => ({
    entry,
    archiveNo: `ARCH-${String(i + 1).padStart(4, '0')}`,
  })),
)

/** 元数据：日期（YYYY.MM.DD）、集数、估算条目。 */
const today = computed(() => {
  const d = new Date()
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`
})
const issueId = computed(() => `VOL.${new Date().getFullYear() - 2024} · ISSUE № 002`)

const mounted = ref(false)

function onRemoved() {
  store.updateQuotaWarning()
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

onMounted(() => {
  // APP 端逻辑层（JSCore/V8 isolate）无 window.requestAnimationFrame，
  // 直接调会 ReferenceError 炸掉 mounted 钩子。这里 typeof 兜底，H5 走原生 raf，
  // APP 走 setTimeout 模拟（视觉差异 16ms 可忽略）。
  const raf: (cb: () => void) => void =
    typeof requestAnimationFrame !== 'undefined'
      ? requestAnimationFrame
      : cb => setTimeout(cb, 16)
  raf(() => { mounted.value = true })

  // 一次性清理 v1 旧缓存目录（内部按持久化标记去重）
  cleanupLegacyCache()
})

onShow(() => {
  store.updateQuotaWarning()
  // 进页面顺手拉一次磁盘剩余（refreshDiskInfo 自身 5 分钟去重）
  void store.refreshDiskInfo()
})
</script>

<template>
  <view class="page" :style="{ paddingTop: `${statusBarHeight + 12}px` }">
    <!-- ========== Masthead：编辑刊头 ========== -->
    <view class="masthead" :class="{ 'is-mounted': mounted }">
      <text class="masthead-line">{{ issueId }} · {{ today }}</text>
      <text class="masthead-rule">━━ PERSONAL ARCHIVE ━━</text>
    </view>

    <!-- ========== Title Block：超大衬线主标题 ========== -->
    <view class="title-block" :class="{ 'is-mounted': mounted }">
      <text class="kicker">PERSONAL VIDEOTHEQUE</text>
      <view class="title-row">
        <text class="title">视频</text>
        <text class="title-accent">缓存</text>
      </view>
      <text class="title-en">— A Personal Archive of Borrowed Light</text>
      <view class="lede">
        <text class="lede-text">本机离线保存的影片档案。每条记录对应一次缓存，按最近访问时间倒序排列。</text>
        <text class="lede-stat">{{ sortedEntries.length }} 条记录 · 最后同步于 {{ today }}</text>
      </view>
    </view>

    <!-- ========== Quota ========== -->
    <view class="quota-slot" :class="{ 'is-mounted': mounted }">
      <QuotaBar @removed="onRemoved" />
    </view>

    <!-- ========== List / Empty ========== -->
    <view v-if="numberedEntries.length" class="list">
      <CacheItem
        v-for="(item, idx) in numberedEntries"
        :key="item.entry.key"
        :entry="item.entry"
        :archive-no="item.archiveNo"
        :style="{ '--row-delay': `${idx * 40}ms` }"
        @removed="onRemoved"
        @play="onPlay"
      />
    </view>
    <view v-else class="empty">
      <text class="empty-mark">[ Q-001 ]</text>
      <text class="empty-title">尚未归档</text>
      <text class="empty-quote">"每一段被收藏的影像，都是时间的一次切分。"</text>
      <text class="empty-hint">→ 在详情页或播放页点击「缓存」按钮，影片将被收录于此。</text>
    </view>

    <!-- ========== Footer ========== -->
    <view class="footer" :class="{ 'is-mounted': mounted }">
      <text class="footer-rule">────────── END ──────────</text>
      <text class="footer-meta">ZPLAYER · 私人影像档案库 · MMXXVI</text>
    </view>
  </view>
</template>

<style lang="scss" scoped>
.page {
  min-height: 100vh;
  background: var(--zy-bg);
  padding-bottom: 80rpx;
}

/* ---------- Masthead ---------- */
.masthead {
  padding: 24rpx 40rpx 16rpx;
  display: flex;
  flex-direction: column;
  gap: 6rpx;
  opacity: 0;
  transform: translateY(-6rpx);
  transition: opacity 480ms ease, transform 480ms ease;
}
.masthead.is-mounted { opacity: 1; transform: translateY(0); }

.masthead-line {
  font-family: 'JetBrains Mono', 'SF Mono', monospace;
  font-size: 20rpx;
  font-weight: 600;
  letter-spacing: 0.18em;
  color: var(--zy-text-dim);
  text-transform: uppercase;
}
.masthead-rule {
  font-family: 'JetBrains Mono', 'SF Mono', monospace;
  font-size: 18rpx;
  letter-spacing: 0.14em;
  color: var(--zy-accent);
  text-align: center;
}

/* ---------- Title Block ---------- */
.title-block {
  padding: 24rpx 40rpx 32rpx;
  border-bottom: 1rpx solid var(--zy-border);
  opacity: 0;
  transform: translateY(-12rpx);
  transition: opacity 600ms 80ms cubic-bezier(0.22, 1, 0.36, 1), transform 600ms 80ms cubic-bezier(0.22, 1, 0.36, 1);
}
.title-block.is-mounted { opacity: 1; transform: translateY(0); }

.kicker {
  font-family: 'JetBrains Mono', 'SF Mono', monospace;
  font-size: 22rpx;
  font-weight: 700;
  letter-spacing: 0.32em;
  color: var(--zy-accent);
  text-transform: uppercase;
  margin-bottom: 16rpx;
}
.title-row {
  display: flex;
  align-items: baseline;
  gap: 16rpx;
  flex-wrap: wrap;
}
.title {
  font-family: Georgia, 'Times New Roman', 'Songti SC', 'STSong', serif;
  font-size: 96rpx;
  font-weight: 400;
  color: var(--zy-text);
  line-height: 1;
  letter-spacing: -0.04em;
}
.title-accent {
  font-family: Georgia, 'Times New Roman', 'Songti SC', 'STSong', serif;
  font-size: 96rpx;
  font-weight: 400;
  font-style: italic;
  color: var(--zy-accent);
  line-height: 1;
  letter-spacing: -0.04em;
}
.title-en {
  display: block;
  margin-top: 16rpx;
  font-family: Georgia, 'Times New Roman', serif;
  font-size: 26rpx;
  font-style: italic;
  color: var(--zy-text-secondary);
  letter-spacing: 0.02em;
}
.lede {
  margin-top: 28rpx;
  padding-right: 40rpx;
}
.lede-text {
  font-family: 'PingFang SC', system-ui, sans-serif;
  font-size: 26rpx;
  color: var(--zy-text-secondary);
  line-height: 1.7;
  letter-spacing: 0.01em;
}
.lede-stat {
  display: block;
  margin-top: 12rpx;
  font-family: 'JetBrains Mono', 'SF Mono', monospace;
  font-size: 20rpx;
  font-weight: 600;
  letter-spacing: 0.1em;
  color: var(--zy-text-dim);
}

/* ---------- Quota slot ---------- */
.quota-slot {
  margin: 28rpx 40rpx 8rpx;
  opacity: 0;
  transform: translateY(8rpx);
  transition: opacity 520ms 200ms cubic-bezier(0.22, 1, 0.36, 1), transform 520ms 200ms cubic-bezier(0.22, 1, 0.36, 1);
}
.quota-slot.is-mounted { opacity: 1; transform: translateY(0); }

/* ---------- List ---------- */
.list {
  margin: 24rpx 40rpx 48rpx;
  display: flex;
  flex-direction: column;
  gap: 16rpx;
}

/* ---------- Empty ---------- */
.empty {
  margin: 80rpx 80rpx;
  padding: 80rpx 40rpx;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 20rpx;
  border-top: 1rpx solid var(--zy-border);
  border-bottom: 1rpx solid var(--zy-border);
}
.empty-mark {
  font-family: 'JetBrains Mono', 'SF Mono', monospace;
  font-size: 22rpx;
  font-weight: 700;
  letter-spacing: 0.14em;
  color: var(--zy-text-dim);
}
.empty-title {
  font-family: Georgia, 'Songti SC', 'STSong', serif;
  font-size: 44rpx;
  font-weight: 400;
  font-style: italic;
  color: var(--zy-text);
  letter-spacing: -0.01em;
}
.empty-quote {
  font-family: Georgia, 'Songti SC', serif;
  font-size: 26rpx;
  font-style: italic;
  color: var(--zy-text-secondary);
  text-align: center;
  line-height: 1.6;
  max-width: 480rpx;
}
.empty-hint {
  font-family: 'JetBrains Mono', 'SF Mono', monospace;
  font-size: 22rpx;
  letter-spacing: 0.04em;
  color: var(--zy-text-dim);
  text-align: center;
  margin-top: 8rpx;
}

/* ---------- Footer ---------- */
.footer {
  margin: 80rpx 40rpx 0;
  padding-top: 32rpx;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12rpx;
  opacity: 0;
  transition: opacity 600ms 320ms ease;
}
.footer.is-mounted { opacity: 1; }

.footer-rule {
  font-family: 'JetBrains Mono', 'SF Mono', monospace;
  font-size: 22rpx;
  letter-spacing: 0.18em;
  color: var(--zy-border);
}
.footer-meta {
  font-family: 'JetBrains Mono', 'SF Mono', monospace;
  font-size: 18rpx;
  font-weight: 600;
  letter-spacing: 0.22em;
  color: var(--zy-text-dim);
  text-transform: uppercase;
}
</style>