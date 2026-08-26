<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NButton, NIcon, NEmpty, NPopconfirm } from 'naive-ui'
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
import { showToast } from '@/uni-shim/ui'

defineOptions({ name: 'AudioShow' })

const route = useRoute()
const router = useRouter()
const audio = useAudio()
const subStore = useAudioSubscriptionStore()
const player = useAudioPlayer()

const showId = computed(() => String(route.query.id || ''))
const show = computed(() => subStore.getShow(showId.value))
const episodes = ref<AudioEpisode[]>([])
const loadingEpisodes = ref(false)
const errorMsg = ref<string | null>(null)

async function loadAll() {
  if (!showId.value) return
  loadingEpisodes.value = true
  errorMsg.value = null
  try {
    const refreshedShow = await audio.refreshShow(showId.value)
    if (!refreshedShow) {
      throw new Error(audio.lastError.value || '节目刷新失败')
    }

    const loadedEpisodes = await audio.loadEpisodes(showId.value)
    if (audio.lastError.value) {
      throw new Error(audio.lastError.value)
    }
    episodes.value = loadedEpisodes
  } catch (e: any) {
    errorMsg.value = e?.message || '加载失败'
  } finally {
    loadingEpisodes.value = false
  }
}

onMounted(loadAll)
watch(showId, loadAll)

async function onRefresh() {
  await loadAll()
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
  // LRTS 单集的 audioUrl 在 adapter fetchEpisodes 时为空字符串（spec §1.3 调研未完成），
  // 播放前调 fetchPlayUrl 拿直链。失败 toast 提示；占位不影响订阅 store / history / UI 流程。
  let playableEp = ep
  if (!ep.audioUrl && show.value.sourceKind === 'lrts') {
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
        <span class="count">{{ episodes.length }}</span>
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
      <div v-else-if="episodes.length" class="ep-list">
        <EpisodeRow
          v-for="ep in episodes"
          :key="ep.id"
          :episode="ep"
          :show="show!"
          @play="onPlayEpisode"
        />
      </div>
      <n-empty v-else-if="errorMsg" :description="errorMsg" class="empty" />
      <n-empty v-else description="该节目暂无单集" class="empty" />
    </section>
  </div>
</template>

<style scoped>
.audio-show { padding: 18px 24px 32px; max-width: 1080px; margin: 0 auto; }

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
