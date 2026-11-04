<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NButton, NEmpty, NIcon, NInfiniteScroll, NPopconfirm, NSkeleton } from 'naive-ui'
import {
  ArrowBackOutline, RefreshOutline, TrashOutline, HeadsetOutline,
} from '@vicons/ionicons5'
import {
  useAudio,
  useAudioSubscriptionStore,
  type AudioEpisode,
} from '@zplayer/shared/audio'
import { useAudioPlayer } from '@/audio/useAudioPlayer'
import { resolveImageSrc } from '@/composables/useFetchImage'
import EpisodeRow from '@/components/audio/EpisodeRow.vue'
import { showToast } from '@zplayer/app-core/uni-shim/ui'

defineOptions({ name: 'AudioShow' })

const route = useRoute()
const router = useRouter()
const audio = useAudio()
const subStore = useAudioSubscriptionStore()
const player = useAudioPlayer()

const showId = computed(() => String(route.query.id || ''))
const show = computed(() => subStore.getShow(showId.value))
const episodes = ref<AudioEpisode[]>([])
const totalEpisodes = ref(0)
const pageNum = ref(1)
const hasMore = ref(false)
const loadingEpisodes = ref(false)
const loadingMore = ref(false)
const errorMsg = ref<string | null>(null)
const scrollAreaRef = ref<HTMLElement | null>(null)

async function loadFirstPage() {
  if (!showId.value) return
  loadingEpisodes.value = true
  errorMsg.value = null
  episodes.value = []
  pageNum.value = 1
  try {
    const refreshedShow = await audio.refreshShow(showId.value)
    if (!refreshedShow) {
      throw new Error(audio.lastError.value || '节目刷新失败')
    }
    const result = await audio.loadEpisodes(showId.value, 1)
    if (audio.lastError.value) {
      throw new Error(audio.lastError.value)
    }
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
  catch (e: any) {
    hasMore.value = false
  }
  finally {
    loadingMore.value = false
  }
}

onMounted(loadFirstPage)
watch(showId, loadFirstPage)

async function onRefresh() {
  await loadFirstPage()
  if (errorMsg.value) {
    showToast({ title: errorMsg.value, icon: 'error' })
  } else {
    showToast({ title: '已刷新', icon: 'success' })
  }
}

async function onUnsubscribe() {
  if (!show.value) return
  await audio.unsubscribeShow(showId.value)
  showToast({ title: `已取消订阅：${show.value.title}`, icon: 'info' })
  router.push({ name: 'Audio' })
}

async function onPlayEpisode(ep: AudioEpisode) {
  if (!show.value) return
  // VIP 锁定集（LRTS payType / 网易云 fee）：UI 层已置灰禁点，这里兜底拦截防外部直链绕过。
  if (ep.isVip) {
    showToast({ title: '需开通 VIP 后播放', icon: 'error' })
    return
  }
  // lrts / netease 单集的 audioUrl 在 adapter fetchEpisodes 时为空字符串，
  // 播放前按 showId 的 kind 路由到对应 adapter 的 fetchPlayUrl 拿时效直链。
  // 失败 toast 提示；占位不影响订阅 store / history / UI 流程。
  let playableEp = ep
  if (!ep.audioUrl) {
    try {
      const url = await audio.loadPlayUrl(ep)
      playableEp = { ...ep, audioUrl: url }
    }
    catch (e: any) {
      showToast({ title: e?.message || '播放 URL 获取失败', icon: 'error' })
      return
    }
  }
  void player.playEpisode(playableEp, show.value, episodes.value)
  router.push({ name: 'AudioPlayer' })
}

function mediumLabel(medium?: string): string {
  if (medium === 'audiobook') return '有声书'
  if (medium === 'music') return '音乐'
  return '播客'
}
</script>

<template>
  <div class="audio-show main-content">
    <button class="back-btn" type="button" @click="router.back()" aria-label="返回">
      <n-icon size="16"><ArrowBackOutline /></n-icon>
      <span>返回</span>
    </button>

    <div v-if="show" class="header">
      <div class="cover">
        <img v-if="show.cover" :src="resolveImageSrc(show.cover)" :alt="show.title" />
        <div v-else class="cover-empty"><n-icon size="48"><HeadsetOutline /></n-icon></div>
      </div>
      <div class="meta">
        <div class="badges">
          <span class="medium-badge">{{ mediumLabel(show.medium) }}</span>
          <span v-if="show.category" class="category">{{ show.category }}</span>
        </div>
        <h1 class="title">{{ show.title }}</h1>
        <div class="author">{{ show.author || '未知主播' }}</div>
        <p v-if="show.description" class="desc">{{ show.description }}</p>
        <div class="actions">
          <n-button size="small" :loading="loadingEpisodes" @click="onRefresh">
            <template #icon><n-icon><RefreshOutline /></n-icon></template>
            刷新
          </n-button>
          <n-popconfirm placement="bottom-end" @positive-click="onUnsubscribe">
            <template #trigger>
              <n-button size="small" type="warning" ghost>
                <template #icon><n-icon><TrashOutline /></n-icon></template>
                取消订阅
              </n-button>
            </template>
            取消订阅「{{ show.title }}」？节目元数据保留，重新订阅可恢复。
          </n-popconfirm>
        </div>
      </div>
    </div>

    <section class="episodes">
      <div class="episodes-header">
        <span class="label">单集</span>
        <span class="count">{{ totalEpisodes || episodes.length }}</span>
      </div>

      <div v-if="loadingEpisodes && !episodes.length" class="sk-list">
        <div v-for="i in 6" :key="i" class="sk-row">
          <div class="sk-circle"></div>
          <div class="sk-meta">
            <div class="sk-line"></div>
            <div class="sk-line sk-line--short"></div>
          </div>
        </div>
      </div>
      <n-infinite-scroll
        v-else-if="episodes.length"
        ref="scrollAreaRef"
        class="ep-list"
        :distance="200"
        @load="loadNextPage"
      >
        <EpisodeRow
          v-for="ep in episodes"
          :key="ep.id"
          :episode="ep"
          :show="show!"
          @play="onPlayEpisode"
        />
        <div v-if="loadingMore" class="loading-more">
          <n-skeleton v-for="i in 3" :key="i" animated text :repeat="2" class="sk-row" />
        </div>
        <p v-else-if="!hasMore && episodes.length" class="no-more">已加载全部 {{ episodes.length }} 集</p>
      </n-infinite-scroll>
      <n-empty v-else-if="errorMsg" :description="errorMsg" class="empty" />
      <n-empty v-else description="该节目暂无单集" class="empty" />
    </section>
  </div>
</template>

<style scoped>
.audio-show {
  padding: 18px 24px 32px;
  max-width: 1080px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  min-height: 100%;
}

.back-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-bottom: 14px;
  padding: 4px 8px;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  font-size: 12px;
  border-radius: var(--radius-xs);
  transition: color 0.12s, background 0.12s;
  flex-shrink: 0;
}
.back-btn:hover { color: var(--text-primary); background: var(--bg-hover); }

.header {
  display: flex;
  gap: 20px;
  padding: 18px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  margin-bottom: 24px;
  position: sticky;
  top: 0;
  z-index: 10;
  flex-shrink: 0;
}
.cover {
  width: 140px; height: 140px;
  flex-shrink: 0;
  border-radius: var(--radius-md);
  overflow: hidden;
  background: var(--bg-elevated);
  display: flex; align-items: center; justify-content: center;
}
.cover img { width: 100%; height: 100%; object-fit: cover; }
.cover-empty { color: var(--text-muted); }

.meta { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 8px; }
.badges { display: flex; gap: 6px; flex-wrap: wrap; }
.medium-badge {
  display: inline-flex;
  padding: 2px 8px;
  font-size: 10px;
  background: var(--accent-bg);
  color: var(--accent);
  border-radius: 999px;
  font-weight: 600;
}
.category {
  font-size: 11px;
  color: var(--text-muted);
  padding: 2px 8px;
  background: var(--bg-elevated);
  border-radius: 999px;
}
.title { margin: 0; font-size: 20px; font-weight: 700; color: var(--text-primary); line-height: 1.3; }
.author { font-size: 13px; color: var(--text-secondary); }
.desc {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 4;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.actions { display: flex; gap: 8px; margin-top: 4px; }

.episodes {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}
.episodes-header {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 12px;
}
.episodes-header .label { font-size: 14px; font-weight: 700; color: var(--text-primary); }
.episodes-header .count {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  padding: 1px 8px;
  background: var(--bg-elevated);
  border-radius: 999px;
}

.ep-list {
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  overflow: hidden;
}
.ep-list :deep(.ep-row:last-child) { border-bottom: none; }
.loading-more { padding: 12px; }
.no-more { text-align: center; padding: 16px; font-size: 12px; color: var(--text-muted); }

.sk-list { display: flex; flex-direction: column; gap: 8px; }
.sk-row {
  display: flex;
  gap: 12px;
  padding: 12px 14px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}
.sk-circle { width: 36px; height: 36px; border-radius: 50%; background: var(--bg-elevated); flex-shrink: 0; }
.sk-meta { flex: 1; }
.sk-line { height: 12px; background: var(--bg-elevated); border-radius: var(--radius-xs); margin-bottom: 8px; }
.sk-line--short { width: 40%; margin-bottom: 0; }

.empty { padding: 48px 0; }
</style>
