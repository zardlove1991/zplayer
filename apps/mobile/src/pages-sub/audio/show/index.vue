<script setup lang="ts">
import type { AudioEpisode, AudioShow } from '@zplayer/shared/audio'
/**
 * 节目详情页 —— 对齐桌面端 AudioShow.vue：
 * - refreshShow 拉最新元数据 + loadEpisodes 首页单集（getBookMenu 分页）
 * - 单集行：VIP 锁定置灰 / 已听完勾 / 播放中进度条
 * - LRTS 单集 audioUrl 为空，playEpisode 内部调 fetchPlayUrl 拿签名直链
 * - mobile 增强：未订阅的节目可直接点「订阅」（桌面端入口都先订阅再进详情，
 *   mobile 从搜索/榜单点进来不自动订阅，故详情页补订阅按钮）
 */
import { useAudio, useAudioSubscriptionStore } from '@zplayer/shared/audio'

definePage({
  layout: 'default',
  style: {
    navigationStyle: 'custom',
    navigationBarTitleText: '',
  },
})

const audio = useAudio()
const subStore = useAudioSubscriptionStore()
const player = useAudioPlayer()
const { statusBarHeight } = useStatusBar()

const showId = ref('')
const show = ref<AudioShow | null>(null)
const episodes = ref<AudioEpisode[]>([])
const totalEpisodes = ref(0)
const pageNum = ref(1)
const hasMore = ref(false)
const loadingEpisodes = ref(false)
const loadingMore = ref(false)
const errorMsg = ref('')
const unsubscribing = computed(() => !!show.value && subStore.isSubscribed(show.value.id))

async function loadFirstPage() {
  if (!showId.value) return
  loadingEpisodes.value = true
  errorMsg.value = ''
  episodes.value = []
  pageNum.value = 1
  try {
    // refreshShow 拉/刷新元数据并落 store（保留已有订阅状态）
    const refreshed = await audio.refreshShow(showId.value)
    if (!refreshed) throw new Error(audio.lastError.value || '节目刷新失败')
    show.value = refreshed
    const result = await audio.loadEpisodes(showId.value, 1)
    if (audio.lastError.value) throw new Error(audio.lastError.value)
    episodes.value = result.episodes
    totalEpisodes.value = result.total
    hasMore.value = result.hasMore
  }
  catch (e: any) {
    errorMsg.value = e?.message || '加载失败'
  }
  finally {
    loadingEpisodes.value = false
  }
}

async function loadNextPage() {
  if (loadingMore.value || !hasMore.value) return
  loadingMore.value = true
  try {
    const nextPage = pageNum.value + 1
    const result = await audio.loadEpisodes(showId.value, nextPage)
    episodes.value = episodes.value.concat(result.episodes)
    pageNum.value = nextPage
    totalEpisodes.value = result.total || totalEpisodes.value
    hasMore.value = result.hasMore
  }
  catch {
    hasMore.value = false
  }
  finally {
    loadingMore.value = false
  }
}

async function onRefresh() {
  await loadFirstPage()
  uni.showToast({ title: errorMsg.value ? errorMsg.value : '已刷新', icon: 'none' })
}

async function onToggleSubscribe() {
  if (!show.value) return
  if (unsubscribing.value) {
    const title = show.value.title
    uni.showModal({
      title: '取消订阅',
      content: `取消订阅「${title}」？节目元数据保留，重新订阅可恢复。`,
      success: (res) => {
        if (!res.confirm) return
        audio.unsubscribeShow(showId.value)
        uni.showToast({ title: `已取消订阅：${title}`, icon: 'none' })
      },
    })
  }
  else {
    // 详情页已有最新元数据（loadFirstPage 刚 refreshShow 过），直接写订阅 store，
    // 省一次 subscribeShow 的 SSR HTML 重拉（几百 KB）
    if (show.value) {
      subStore.subscribe(show.value)
      uni.showToast({ title: `已订阅：${show.value.title}`, icon: 'none' })
    }
  }
}

async function onPlayEpisode(ep: AudioEpisode) {
  if (!show.value) return
  const ok = await player.playEpisode(ep, show.value, episodes.value)
  if (ok) uni.navigateTo({ url: '/pages-sub/audio/player/index' })
}

/** 单集进度百分比（0~100，历史驱动） */
function epProgress(ep: AudioEpisode): number {
  if (!show.value) return 0
  const entry = player.historyStore.get(show.value.id, ep.id)
  if (!entry) return 0
  if (entry.completedAt) return 100
  if (!entry.duration) return 0
  return Math.round((entry.position / entry.duration) * 100)
}

function epCompleted(ep: AudioEpisode): boolean {
  if (!show.value) return false
  return !!player.historyStore.get(show.value.id, ep.id)?.completedAt
}

/** 时长格式化（听书单集常超 1 小时，支持 h:mm:ss） */
function fmtDuration(s?: number): string {
  if (!s || !Number.isFinite(s) || s <= 0) return ''
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = Math.floor(s % 60)
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
  return `${m}:${String(sec).padStart(2, '0')}`
}

function fmtPubDate(t?: number): string {
  if (!t) return ''
  const d = new Date(t)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function mediumLabel(medium?: string): string {
  if (medium === 'audiobook') return '有声书'
  if (medium === 'music') return '音乐'
  return '播客'
}

function goBack() { uni.navigateBack({ delta: 1 }) }

onLoad((options) => {
  const opts = (options || {}) as Record<string, string | undefined>
  // APP 端 uni-app 不自动 decode queryString，统一 decode 兼容两端（rss: feedUrl 含转义字符）
  showId.value = decodeURIComponent(opts.id || '')
  if (!showId.value) {
    errorMsg.value = '缺少节目 id'
    return
  }
  loadFirstPage()
})
</script>

<template>
  <view class="show-page" :style="{ paddingTop: `${statusBarHeight}px` }">
    <view class="header-bar">
      <view class="nav-btn" @tap="goBack">
        <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
      </view>
      <text class="header-title">
        节目详情
      </text>
      <view class="header-actions">
        <view class="nav-btn" :class="{ 'is-fav': unsubscribing }" @tap="onToggleSubscribe">
          <wd-icon
            :name="unsubscribing ? 'star-filled' : 'star'"
            size="20px"
            :color="unsubscribing ? '#ffffff' : 'var(--zy-text)'"
          />
        </view>
        <view class="nav-btn" @tap="onRefresh">
          <wd-icon name="refresh" size="20px" color="var(--zy-text)" />
        </view>
      </view>
    </view>

    <!-- 固定信息区：滚动单集列表时封面 / 标题保持可见（对齐桌面端 AudioShow 的 sticky header） -->
    <template v-if="show">
      <view class="show-header">
        <view class="show-cover" :style="show.cover ? { backgroundImage: `url(${show.cover})` } : {}">
          <wd-icon v-if="!show.cover" name="sound" size="40px" color="var(--zy-text-dim)" />
        </view>
        <view class="show-meta">
          <view class="badges">
            <text class="medium-badge">
              {{ mediumLabel(show.medium) }}
            </text>
            <text v-if="show.category" class="category-badge">
              {{ show.category }}
            </text>
          </view>
          <text class="show-title">
            {{ show.title }}
          </text>
          <text class="show-author">
            {{ show.author || '未知主播' }}
          </text>
        </view>
      </view>
      <view v-if="show.description" class="show-desc">
        {{ show.description }}
      </view>
    </template>

    <scroll-view scroll-y class="page-scroll" :lower-threshold="120" @scrolltolower="loadNextPage">
      <!-- 单集列表 -->
      <view class="episodes-section">
        <view class="episodes-header">
          <text class="episodes-label">
            单集
          </text>
          <text class="episodes-count">
            {{ totalEpisodes || episodes.length }}
          </text>
        </view>

        <view v-if="loadingEpisodes && !episodes.length" class="state-text">
          加载单集中…
        </view>
        <view v-else-if="errorMsg && !episodes.length" class="state-text state-retry" @tap="loadFirstPage">
          {{ errorMsg }}，点击重试
        </view>
        <view v-else-if="!episodes.length" class="state-text">
          该节目暂无单集
        </view>
        <template v-else>
          <view
            v-for="ep in episodes"
            :key="ep.id"
            class="ep-row"
            :class="{ 'ep-row--locked': ep.isVip }"
            @tap="!ep.isVip && onPlayEpisode(ep)"
          >
            <view class="ep-play">
              <wd-icon v-if="ep.isVip" name="lock-on" size="16px" color="var(--zy-text-dim)" />
              <wd-icon v-else-if="epCompleted(ep)" name="check-circle" size="16px" color="var(--zy-accent)" />
              <wd-icon v-else name="play" size="16px" color="var(--zy-text)" />
            </view>
            <view class="ep-meta">
              <view class="ep-title-row">
                <text class="ep-title">
                  {{ ep.title }}
                </text>
                <text v-if="ep.isVip" class="vip-badge">
                  VIP
                </text>
              </view>
              <view class="ep-sub">
                <text v-if="ep.isVip" class="ep-sub-tip">
                  需开通 VIP 后播放
                </text>
                <text v-else-if="ep.pubDate" class="ep-sub-item">
                  {{ fmtPubDate(ep.pubDate) }}
                </text>
                <text v-if="!ep.isVip && ep.durationSec" class="ep-sub-item">
                  {{ fmtDuration(ep.durationSec) }}
                </text>
              </view>
              <view v-if="epProgress(ep) > 0 && epProgress(ep) < 100" class="ep-progress">
                <view class="ep-progress-fill" :style="{ width: `${epProgress(ep)}%` }" />
              </view>
            </view>
          </view>
          <view v-if="loadingMore" class="state-text state-inline">
            加载中…
          </view>
          <view v-else-if="!hasMore" class="state-end">
            - 已加载全部 {{ episodes.length }} 集 -
          </view>
        </template>
      </view>
    </scroll-view>
  </view>
</template>

<style lang="scss" scoped>
.show-page {
  height: 100vh;
  display: flex;
  flex-direction: column;
  background: var(--zy-bg);
  overflow: hidden;
}

.header-bar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12rpx 24rpx 0;
}

.header-title {
  font-size: 32rpx;
  font-weight: 600;
  color: var(--zy-text);
}

.nav-btn {
  width: 64rpx;
  height: 64rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;

  &:active { opacity: 0.6; }

  /* 收藏点亮态：accent 圆钮白星 + 弹跳（收藏图标全局统一） */
  &.is-fav {
    background: linear-gradient(135deg, var(--zy-accent) 0%, var(--zy-accent-dark) 100%);

    :deep(.wd-icon) {
      animation: fav-pop 0.35s cubic-bezier(0.34, 1.56, 0.64, 1);
    }
  }
}

@keyframes fav-pop {
  0% { transform: scale(0.4); }
  60% { transform: scale(1.25); }
  100% { transform: scale(1); }
}

.page-scroll {
  flex: 1;
  min-height: 0;
  width: 100%;
}

/* 节目信息头 */
.show-header {
  display: flex;
  gap: 28rpx;
  padding: 24rpx 32rpx 0;
}

.show-cover {
  width: 200rpx;
  height: 200rpx;
  border-radius: 16rpx;
  background-size: cover;
  background-position: center;
  background-color: var(--zy-bg-card);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.show-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 10rpx;
}

.badges {
  display: flex;
  gap: 12rpx;
  flex-wrap: wrap;
}

.medium-badge {
  padding: 2rpx 16rpx;
  font-size: 20rpx;
  font-weight: 600;
  color: var(--zy-accent);
  background: var(--zy-bg-card);
  border-radius: 999rpx;
}

.category-badge {
  padding: 2rpx 16rpx;
  font-size: 20rpx;
  color: var(--zy-text-dim);
  background: var(--zy-bg-card);
  border-radius: 999rpx;
}

.show-title {
  font-size: 36rpx;
  font-weight: 700;
  color: var(--zy-text);
  line-height: 1.3;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.show-author {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
}

.show-desc {
  padding: 20rpx 32rpx 0;
  font-size: 23rpx;
  color: var(--zy-text-dim);
  line-height: 1.55;
  /* 固定区空间有限：2 行截断（桌面端 sticky 头为 4 行，移动端给单集列表留可视高度） */
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

/* 头部右上角：收藏 + 刷新 */
.header-actions {
  display: flex;
  align-items: center;
  gap: 4rpx;
}

/* 单集列表 */
.episodes-section {
  padding: 24rpx 32rpx 64rpx;
}

.episodes-header {
  display: flex;
  align-items: baseline;
  gap: 12rpx;
  margin-bottom: 12rpx;
}

.episodes-label {
  font-size: 30rpx;
  font-weight: 700;
  color: var(--zy-text);
}

.episodes-count {
  font-size: 21rpx;
  font-weight: 600;
  color: var(--zy-text-dim);
  padding: 2rpx 16rpx;
  background: var(--zy-bg-card);
  border-radius: 999rpx;
}

.ep-row {
  display: flex;
  align-items: center;
  gap: 20rpx;
  padding: 20rpx 0;
  border-bottom: 1rpx solid var(--zy-border);

  &:last-child { border-bottom: none; }
  &:active:not(.ep-row--locked) { opacity: 0.75; }
}

.ep-row--locked {
  opacity: 0.55;
}

.ep-play {
  width: 64rpx;
  height: 64rpx;
  border-radius: 50%;
  background: var(--zy-bg-card);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.ep-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6rpx;
}

.ep-title-row {
  display: flex;
  align-items: center;
  gap: 12rpx;
}

.ep-title {
  font-size: 26rpx;
  font-weight: 500;
  color: var(--zy-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: 1;
  min-width: 0;
}

.vip-badge {
  flex-shrink: 0;
  padding: 2rpx 10rpx;
  font-size: 18rpx;
  font-weight: 700;
  color: #b9800d;
  background: rgba(245, 158, 11, 0.15);
  border-radius: 6rpx;
  letter-spacing: 0.5px;
}

.ep-sub {
  display: flex;
  align-items: center;
  gap: 12rpx;
  font-size: 21rpx;
  color: var(--zy-text-dim);
  font-variant-numeric: tabular-nums;
}

.ep-sub-tip { color: var(--zy-text-dim); }

.ep-progress {
  width: 100%;
  height: 4rpx;
  background: var(--zy-border);
  border-radius: 999rpx;
  overflow: hidden;
  margin-top: 4rpx;
}

.ep-progress-fill {
  height: 100%;
  background: var(--zy-accent);
  transition: width 0.2s ease;
}

/* 状态 */
.state-inline {
  padding: 32rpx 0;
}

.state-end {
  text-align: center;
  font-size: 24rpx;
  color: var(--zy-text-dim);
  padding: 32rpx 0 0;
  letter-spacing: 1rpx;
}

.state-text {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 120rpx 0;
  font-size: 26rpx;
  color: var(--zy-text-dim);
  letter-spacing: 0.5rpx;
}

.state-retry {
  &:active { opacity: 0.6; }
}
</style>
