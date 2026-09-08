<script setup lang="ts">
import type { AudioEpisode, AudioShow } from '@zplayer/shared/audio'
/**
 * 节目库收藏页 —— 对齐桌面端 AudioSubscribed.vue（AudioCollection）：
 * - 收藏 tab：已订阅节目列表（取消订阅）+ 手动添加 RSS 订阅
 * - 历史 tab：收听进度（进度条 / 已听完 / 继续播放）+ 清空历史
 * 继续播放：loadEpisodes 找到对应单集 → playEpisode（LRTS 直链在内部解析）→ 跳播放页
 */
import {
  useAudio,
  useAudioHistoryStore,
  useAudioSubscriptionStore,
} from '@zplayer/shared/audio'

definePage({
  layout: 'default',
  style: {
    navigationStyle: 'custom',
    navigationBarTitleText: '',
  },
})

const audio = useAudio()
const subStore = useAudioSubscriptionStore()
const historyStore = useAudioHistoryStore()
const player = useAudioPlayer()
const { statusBarHeight } = useStatusBar()

type TabKey = 'subscribed' | 'history'
const tabs: { key: TabKey, label: string }[] = [
  { key: 'subscribed', label: '收藏' },
  { key: 'history', label: '历史' },
]
const activeTab = ref<TabKey>('subscribed')

const subscriptions = computed(() => subStore.subscribedShows)
const history = computed(() => historyStore.history)

// ── 收藏 ──
function openShow(show: AudioShow) {
  uni.navigateTo({ url: `/pages-sub/audio/show/index?id=${encodeURIComponent(show.id)}` })
}

function onUnsubscribe(show: AudioShow) {
  uni.showModal({
    title: '取消订阅',
    content: `取消订阅「${show.title}」？节目元数据保留，重新订阅可恢复。`,
    success: (r) => {
      if (!r.confirm) return
      audio.unsubscribeShow(show.id)
      uni.showToast({ title: `已取消订阅：${show.title}`, icon: 'none' })
    },
  })
}

/** 手动添加 RSS 订阅（uni.showModal editable：H5/APP 均支持） */
function onAddRss() {
  uni.showModal({
    title: '添加 RSS 节目',
    editable: true,
    placeholderText: 'https://example.com/podcast.xml',
    success: async (r) => {
      const url = (r.content || '').trim()
      if (!r.confirm || !url) return
      const show = await audio.subscribeShow(audio.rssId(url))
      if (show) uni.showToast({ title: `已订阅：${show.title}`, icon: 'none' })
      else if (audio.lastError.value) uni.showToast({ title: audio.lastError.value, icon: 'none' })
    },
  })
}

// ── 历史 ──
function historyShow(entry: { showId: string }): AudioShow | undefined {
  return subStore.getShow(entry.showId)
}

async function continuePlay(entry: { showId: string, episodeId: string }) {
  const show = subStore.getShow(entry.showId)
  if (!show) {
    uni.showToast({ title: '节目已下架或未订阅', icon: 'none' })
    return
  }
  // 跨页查找目标单集：历史进度可能落在第 50 集之后（长篇听书动辄几百上千集），
  // 只查第一页会误报「未找到对应单集」。逐页累积为完整播放列表供上下集连播。
  const MAX_PAGES = 20 // 20 × 50 = 1000 集上限，保护异常 total
  const all: AudioEpisode[] = []
  let pageNum = 1
  for (;;) {
    const result = await audio.loadEpisodes(entry.showId, pageNum)
    if (!result.episodes.length) break
    all.push(...result.episodes)
    const ep = result.episodes.find(e => e.id === entry.episodeId)
    if (ep) {
      const ok = await player.playEpisode(ep, show, all)
      if (ok) uni.navigateTo({ url: '/pages-sub/audio/player/index' })
      return
    }
    if (!result.hasMore || pageNum >= MAX_PAGES) break
    pageNum++
  }
  uni.showToast({ title: '未找到对应单集', icon: 'none' })
}

function onClearHistory() {
  uni.showModal({
    title: '清空历史',
    content: '将清空全部收听历史，确定？',
    success: (r) => {
      if (!r.confirm) return
      historyStore.clear()
      uni.showToast({ title: '已清空收听历史', icon: 'none' })
    },
  })
}

function onLongPressHistory(entry: { showId: string, episodeId: string }) {
  uni.showActionSheet({
    itemList: ['删除该条记录'],
    success: (r) => {
      if (r.tapIndex === 0) historyStore.remove(entry.showId, entry.episodeId)
    },
  })
}

function fmtTime(sec: number): string {
  if (!sec || sec <= 0) return '00:00'
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = Math.floor(sec % 60)
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  return `${m}:${String(s).padStart(2, '0')}`
}

function goBack() { uni.navigateBack({ delta: 1 }) }
</script>

<template>
  <view class="subscribed-page" :style="{ paddingTop: `${statusBarHeight}px` }">
    <view class="header-bar">
      <view class="nav-btn" @tap="goBack">
        <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
      </view>
      <view class="tabs">
        <view
          v-for="t in tabs"
          :key="t.key"
          class="tab"
          :class="{ active: activeTab === t.key }"
          @tap="activeTab = t.key"
        >
          <text class="tab-text">
            {{ t.label }}
          </text>
        </view>
      </view>
      <view class="nav-btn" @tap="onAddRss">
        <wd-icon name="add" size="22px" color="var(--zy-text)" />
      </view>
    </view>

    <scroll-view scroll-y class="page-scroll">
      <!-- 收藏 tab -->
      <view v-if="activeTab === 'subscribed'" class="tab-content">
        <view v-if="subscriptions.length" class="sub-list">
          <view v-for="show in subscriptions" :key="show.id" class="show-row" @tap="openShow(show)">
            <view class="show-cover" :style="show.cover ? { backgroundImage: `url(${show.cover})` } : {}">
              <wd-icon v-if="!show.cover" name="sound" size="24px" color="var(--zy-text-dim)" />
            </view>
            <view class="show-meta">
              <text class="show-name">
                {{ show.title }}
              </text>
              <text class="show-sub">
                {{ show.author || '未知主播' }}
              </text>
            </view>
            <view class="unsub-btn" @tap.stop="onUnsubscribe(show)">
              <wd-icon name="close" size="13px" color="var(--zy-text-dim)" />
            </view>
          </view>
        </view>
        <view v-else class="state-text">
          还没订阅任何节目，去节目库或搜索看看吧
        </view>
      </view>

      <!-- 历史 tab -->
      <view v-else class="tab-content">
        <template v-if="history.length">
          <view class="history-header">
            <text class="history-count">
              共 {{ history.length }} 条记录
            </text>
            <text class="history-clear" @tap="onClearHistory">
              清空历史
            </text>
          </view>
          <view class="history-list">
            <view
              v-for="entry in history"
              :key="`${entry.showId}::${entry.episodeId}`"
              class="history-row"
              @tap="continuePlay(entry)"
              @longpress="onLongPressHistory(entry)"
            >
              <view class="history-cover" :style="historyShow(entry)?.cover ? { backgroundImage: `url(${historyShow(entry)!.cover})` } : {}">
                <wd-icon v-if="!historyShow(entry)?.cover" name="sound" size="20px" color="var(--zy-text-dim)" />
              </view>
              <view class="history-meta">
                <text class="history-title">
                  {{ historyShow(entry)?.title || entry.showId }}
                </text>
                <view class="history-progress">
                  <view class="history-progress-fill" :style="{ width: `${Math.round((entry.progress || 0) * 100)}%` }" />
                </view>
                <view class="history-time-row">
                  <text class="history-time">
                    {{ fmtTime(entry.position) }} / {{ fmtTime(entry.duration) }}
                  </text>
                  <text v-if="entry.completedAt" class="history-done">
                    已听完
                  </text>
                </view>
              </view>
              <view class="history-play" @tap.stop="continuePlay(entry)">
                <wd-icon name="play-circle-filled" size="26px" color="var(--zy-accent)" />
              </view>
            </view>
          </view>
        </template>
        <view v-else class="state-text">
          暂无收听历史
        </view>
      </view>
    </scroll-view>
  </view>
</template>

<style lang="scss" scoped>
.subscribed-page {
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
  padding: 12rpx 24rpx 0;
}

.nav-btn {
  width: 64rpx;
  height: 64rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;

  &:active { opacity: 0.6; }
}

.tabs {
  flex: 1;
  display: flex;
  justify-content: center;
  gap: 48rpx;
}

.tab {
  padding: 16rpx 0;
  position: relative;

  &:active { opacity: 0.7; }
}

.tab-text {
  font-size: 30rpx;
  font-weight: 500;
  color: var(--zy-text-secondary);
}

.tab.active .tab-text {
  font-size: 34rpx;
  font-weight: 700;
  color: var(--zy-text);
}

.tab.active::after {
  content: '';
  position: absolute;
  bottom: 6rpx;
  left: 50%;
  width: 44rpx;
  height: 6rpx;
  border-radius: 3rpx;
  background: var(--zy-accent);
  transform: translateX(-50%);
}

.page-scroll {
  flex: 1;
  min-height: 0;
  width: 100%;
}

.tab-content {
  padding: 16rpx 32rpx 64rpx;
}

/* 收藏列表 */
.sub-list {
  display: flex;
  flex-direction: column;
}

.show-row {
  display: flex;
  align-items: center;
  gap: 20rpx;
  padding: 16rpx 0;
  border-bottom: 1rpx solid var(--zy-border);

  &:last-child { border-bottom: none; }
  &:active { opacity: 0.75; }
}

.show-cover {
  width: 96rpx;
  height: 96rpx;
  border-radius: 12rpx;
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
  gap: 6rpx;
}

.show-name {
  font-size: 28rpx;
  font-weight: 500;
  color: var(--zy-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.show-sub {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.unsub-btn {
  flex-shrink: 0;
  width: 52rpx;
  height: 52rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;

  &:active { opacity: 0.6; }
}

/* 历史 */
.history-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 16rpx;
}

.history-count {
  font-size: 24rpx;
  color: var(--zy-text-secondary);
}

.history-clear {
  font-size: 24rpx;
  color: var(--zy-text-dim);
  padding: 4rpx 8rpx;

  &:active { opacity: 0.6; }
}

.history-list {
  display: flex;
  flex-direction: column;
  gap: 16rpx;
}

.history-row {
  display: flex;
  align-items: center;
  gap: 20rpx;
  padding: 20rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 16rpx;

  &:active { border-color: var(--zy-accent); }
}

.history-cover {
  width: 88rpx;
  height: 88rpx;
  border-radius: 10rpx;
  background-size: cover;
  background-position: center;
  background-color: var(--zy-bg);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.history-meta {
  flex: 1;
  min-width: 0;
}

.history-title {
  font-size: 26rpx;
  font-weight: 500;
  color: var(--zy-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  display: block;
}

.history-progress {
  width: 100%;
  height: 6rpx;
  background: var(--zy-border);
  border-radius: 999rpx;
  overflow: hidden;
  margin-top: 12rpx;
}

.history-progress-fill {
  height: 100%;
  background: var(--zy-accent);
  transition: width 0.2s ease;
}

.history-time-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 8rpx;
}

.history-time {
  font-size: 20rpx;
  color: var(--zy-text-dim);
  font-variant-numeric: tabular-nums;
}

.history-done {
  font-size: 20rpx;
  color: var(--zy-accent);
}

.history-play {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 8rpx;

  &:active { opacity: 0.6; }
}

/* 状态 */
.state-text {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 200rpx 0;
  font-size: 26rpx;
  color: var(--zy-text-dim);
  letter-spacing: 0.5rpx;
}
</style>
