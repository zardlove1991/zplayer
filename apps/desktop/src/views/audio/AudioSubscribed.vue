<script setup lang="ts">
/**
 * AudioCollection —— 音频节目「收藏」独立页。
 *
 * 对齐视频模块 views/Favorites.vue：
 * - 收藏 tab = 已订阅节目（AudioSubscriptionStore）
 * - 历史 tab = 播放进度历史（AudioHistoryStore），显示进度条 + 继续播放入口
 *
 * 路由：/audio/subscribed
 */
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { NButton, NEmpty, NIcon, NInput, NPopover, NProgress, NTag } from 'naive-ui'
import { AddOutline, HeadsetOutline, PlayCircleOutline, TrashOutline } from '@vicons/ionicons5'
import {
  useAudio,
  useAudioHistoryStore,
  useAudioSubscriptionStore,
  type AudioShow,
} from '@zplayer/shared/audio'
import { useAudioPlayer } from '@/audio/useAudioPlayer'
import ShowCard from '@/components/audio/ShowCard.vue'
import MusicTabs from '@zplayer/app-core/components/TabBar.vue'
import PageHeader from '@zplayer/app-core/components/PageHeader.vue'
import { showToast } from '@zplayer/app-core/uni-shim/ui'

defineOptions({ name: 'AudioCollection' })

const router = useRouter()
const audio = useAudio()
const subStore = useAudioSubscriptionStore()
const historyStore = useAudioHistoryStore()
const player = useAudioPlayer()

type ActiveTab = 'subscribed' | 'history'
const activeTab = ref<ActiveTab>('subscribed')

const tabs = computed(() => [
  { key: 'subscribed' as ActiveTab, label: '收藏', count: subStore.subscribedShows.length },
  { key: 'history' as ActiveTab, label: '历史', count: historyStore.count },
])

// ─────────── 订阅状态 ───────────
const subscriptions = computed(() => subStore.subscribedShows)
const feedUrlInput = ref('')
const subscribing = ref(false)
const showAddPopover = ref(false)

// ─────────── 订阅事件 ───────────
/** 识别用户粘贴的内容：喜马拉雅专辑链接/纯数字专辑ID / 其他一律当 RSS feed URL。
 *  喜马拉雅两种形态：https://www.ximalaya.com/album/123456（可带 .xml 后缀或查询串）、裸 "123456"。 */
function parseSubscribeInput(raw: string): string {
  const s = raw.trim()
  const albumMatch = s.match(/ximalaya\.com\/album\/(\d+)/) ?? s.match(/^(\d{4,})$/)
  if (albumMatch) return audio.ximalayaId(albumMatch[1])
  return audio.rssId(s)
}

async function onSubscribeUrl() {
  const url = feedUrlInput.value.trim()
  if (!url) return
  subscribing.value = true
  try {
    const show = await audio.subscribeShow(parseSubscribeInput(url))
    if (show) {
      showToast({ title: `已订阅：${show.title}`, icon: 'success' })
      feedUrlInput.value = ''
      showAddPopover.value = false
    }
    else if (audio.lastError.value) {
      showToast({ title: audio.lastError.value, icon: 'error' })
    }
  }
  finally {
    subscribing.value = false
  }
}

async function onUnsubscribe(show: AudioShow, e: Event) {
  e.stopPropagation()
  await audio.unsubscribeShow(show.id)
  showToast({ title: `已取消订阅：${show.title}`, icon: 'info' })
}

function openShow(show: AudioShow) {
  void router.push({ name: 'AudioShow', query: { id: show.id } })
}

function isLrtsSubscribed(bookId: number): boolean {
  return subStore.isSubscribed(audio.lrtsId(bookId))
}

// ─────────── 历史事件 ───────────
const history = computed(() => historyStore.history)

function formatTime(sec: number): string {
  if (!sec || sec <= 0) return '00:00'
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  return `${m}:${s.toString().padStart(2, '0')}`
}

function historyShow(entry: { showId: string }): AudioShow | undefined {
  return subStore.getShow(entry.showId)
}

async function continuePlay(entry: { showId: string, episodeId: string }) {
  const show = subStore.getShow(entry.showId)
  if (!show) {
    showToast({ title: '节目已下架或未订阅', icon: 'error' })
    return
  }
  // 拉 episodes 找到对应 episode → 播放
  const result = await audio.loadEpisodes(entry.showId, 1)
  const ep = result.episodes.find(e => e.id === entry.episodeId)
  if (!ep) {
    showToast({ title: '未找到对应单集', icon: 'error' })
    return
  }
  let playableEp = ep
  if (!ep.audioUrl && show.sourceKind === 'lrts') {
    try {
      const url = await audio.loadPlayUrl(ep)
      playableEp = { ...ep, audioUrl: url }
    }
    catch (e: any) {
      showToast({ title: e?.message || '播放 URL 获取失败', icon: 'error' })
      return
    }
  }
  void player.playEpisode(playableEp, show, result.episodes)
  void router.push({ name: 'AudioPlayer' })
}

function clearHistory() {
  historyStore.clear()
  showToast({ title: '已清空收听历史', icon: 'success' })
}
</script>

<template>
  <div class="audio-collection main-content">
    <PageHeader title="收藏" description="订阅节目与收听历史">
      <template #side>
        <n-popover v-model:show="showAddPopover" trigger="click" placement="bottom-end" :width="400">
          <template #trigger>
            <n-button type="primary" size="small">
              <template #icon><n-icon><AddOutline /></n-icon></template>
              添加 RSS
            </n-button>
          </template>
          <div class="content-stack">
            <div class="add-popover-title">输入节目 RSS feedUrl</div>
            <n-input
              v-model:value="feedUrlInput"
              placeholder="RSS 链接 或 喜马拉雅专辑链接/ID"
              :disabled="subscribing"
              clearable
              @keydown.enter="onSubscribeUrl()"
            />
            <div class="add-popover-actions">
              <n-button size="small" @click="feedUrlInput = ''">清空</n-button>
              <n-button type="primary" size="small" :loading="subscribing" @click="onSubscribeUrl()">导入</n-button>
            </div>
          </div>
        </n-popover>
      </template>
    </PageHeader>

    <MusicTabs :tabs="tabs" v-model="activeTab" class="collection-tabs" />

    <!-- 收藏 tab -->
    <section v-if="activeTab === 'subscribed'" class="tab-content">
      <div v-if="subscriptions.length" class="grid">
        <div v-for="show in subscriptions" :key="show.id" class="card-wrap">
          <ShowCard :show="show" @click="openShow(show)" />
          <button class="unsub-btn" type="button" :aria-label="`取消订阅 ${show.title}`" @click="onUnsubscribe(show, $event)">
            <n-icon size="14"><TrashOutline /></n-icon>
          </button>
        </div>
      </div>
      <n-empty
        v-else
        description="还没订阅任何节目，可去懒人听书收藏感兴趣的书，或搜索 RSS / Apple Podcasts"
        class="empty"
      >
        <template #icon><n-icon size="36"><HeadsetOutline /></n-icon></template>
      </n-empty>
    </section>

    <!-- 历史 tab -->
    <section v-else class="tab-content">
      <div v-if="history.length" class="history-header">
        <span class="history-count">共 {{ history.length }} 条记录</span>
        <n-button size="small" type="error" ghost @click="clearHistory">清空历史</n-button>
      </div>
      <div v-if="history.length" class="history-list">
        <div
          v-for="entry in history"
          :key="`${entry.showId}::${entry.episodeId}`"
          class="history-row"
        >
          <div class="history-cover">
            <img
              v-if="historyShow(entry)?.cover"
              :src="historyShow(entry)!.cover"
              :alt="historyShow(entry)!.title"
            />
            <div v-else class="cover-fallback"><n-icon size="20"><HeadsetOutline /></n-icon></div>
          </div>
          <div class="history-meta">
            <div class="history-title">{{ historyShow(entry)?.title || entry.showId }}</div>
            <div class="history-sub">单集 {{ entry.episodeId }}</div>
            <n-progress
              class="history-progress"
              type="line"
              :percentage="Math.round((entry.progress || 0) * 100)"
              :show-indicator="false"
              :height="4"
            />
            <div class="history-time">
              <span>{{ formatTime(entry.position) }} / {{ formatTime(entry.duration) }}</span>
              <span class="history-done" v-if="entry.completedAt">已听完</span>
            </div>
          </div>
          <button class="history-play" type="button" title="继续播放" @click="continuePlay(entry)">
            <n-icon size="20"><PlayCircleOutline /></n-icon>
          </button>
        </div>
      </div>
      <n-empty v-else description="暂无收听历史" class="empty">
        <template #icon><n-icon size="36"><HeadsetOutline /></n-icon></template>
      </n-empty>
    </section>
  </div>
</template>

<style scoped>
.audio-collection { padding: 18px 24px 32px; max-width: 1200px; margin: 0 auto; }

.collection-tabs { margin-bottom: 18px; }

/* ─── 添加 RSS popover ─── */
.content-stack { display: flex; flex-direction: column; gap: 12px; }
.add-popover-title { font-size: 13px; font-weight: 600; color: var(--text-primary); }
.add-popover-actions { display: flex; justify-content: flex-end; gap: 8px; }

/* ─── 收藏 grid ─── */
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: 14px;
  margin-bottom: 24px;
}
.card-wrap { position: relative; }
.card-wrap :deep(.show-card) { width: 100%; }

.unsub-btn {
  position: absolute;
  top: 6px; right: 6px;
  width: 26px; height: 26px;
  display: flex; align-items: center; justify-content: center;
  border: none; border-radius: 50%;
  background: rgba(0, 0, 0, 0.55);
  color: #fff;
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.15s, background 0.15s;
  z-index: 2;
}
.card-wrap:hover .unsub-btn { opacity: 1; }
.unsub-btn:hover { background: rgba(220, 38, 38, 0.85); }

/* ─── 历史 ─── */
.history-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}
.history-count { font-size: 13px; color: var(--text-secondary); }

.history-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.history-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  transition: border-color 0.15s;
}
.history-row:hover { border-color: var(--accent); }

.history-cover {
  width: 48px; height: 48px;
  border-radius: var(--radius-sm);
  overflow: hidden;
  background: var(--bg-elevated);
  flex-shrink: 0;
  display: flex; align-items: center; justify-content: center;
}
.history-cover img { width: 100%; height: 100%; object-fit: cover; }
.cover-fallback { color: var(--text-muted); }

.history-meta { flex: 1; min-width: 0; }
.history-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.history-sub { font-size: 11px; color: var(--text-muted); margin-top: 2px; }
.history-progress { margin-top: 6px; }
.history-time {
  display: flex;
  justify-content: space-between;
  font-size: 11px;
  color: var(--text-muted);
  margin-top: 4px;
}
.history-done { color: var(--accent); }
.history-play {
  flex-shrink: 0;
  border: none;
  background: transparent;
  color: var(--accent);
  cursor: pointer;
  padding: 6px;
  border-radius: 50%;
  transition: background 0.15s;
}
.history-play:hover { background: var(--accent-bg); }

.empty { padding: 48px 0; }
</style>
