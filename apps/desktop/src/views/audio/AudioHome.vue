<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { NInput, NButton, NIcon, NEmpty, NPopover, NTag } from 'naive-ui'
import {
  AddOutline, SearchOutline, HeadsetOutline, RefreshOutline, TrashOutline,
} from '@vicons/ionicons5'
import {
  useAudio,
  useAudioSubscriptionStore,
  type AudioShow,
} from '@zplayer/shared/audio'
import ShowCard from '@/components/audio/ShowCard.vue'
import { showToast } from '@/uni-shim/ui'

defineOptions({ name: 'AudioHome' })
const router = useRouter()
const audio = useAudio()
const subStore = useAudioSubscriptionStore()

const subscriptions = computed(() => subStore.subscribedShows)
const feedUrlInput = ref('')
const subscribing = ref(false)
const showAddPopover = ref(false)

async function onSubscribeUrl() {
  const url = feedUrlInput.value.trim()
  if (!url) return
  subscribing.value = true
  try {
    const show = await audio.subscribeShow(url)
    if (show) {
      showToast({ title: `已订阅：${show.title}`, icon: 'success' })
      feedUrlInput.value = ''
      showAddPopover.value = false
    } else if (audio.lastError.value) {
      showToast({ title: audio.lastError.value, icon: 'error' })
    }
  } finally {
    subscribing.value = false
  }
}

async function onUnsubscribe(show: AudioShow, e: Event) {
  e.stopPropagation()
  await audio.unsubscribeShow(show.feedUrl)
  showToast({ title: `已取消订阅：${show.title}`, icon: 'info' })
}

const searchKeyword = ref('')
const searchResults = ref<AudioShow[]>([])
const searching = computed(() => audio.loading.value)

async function doSearch() {
  const kw = searchKeyword.value.trim()
  if (!kw) { searchResults.value = []; return }
  const r = await audio.searchPodcasts(kw)
  searchResults.value = r
  if (r.length === 0 && audio.lastError.value) {
    showToast({ title: audio.lastError.value, icon: 'error' })
  }
}

async function onSearchShowClick(show: AudioShow) {
  if (!show.feedUrl) {
    showToast({ title: '该节目缺少 feedUrl，无法订阅', icon: 'error' })
    return
  }
  // 已是订阅
  if (subStore.isSubscribed(show.feedUrl)) {
    openShow(show)
    return
  }
  const result = await audio.subscribeShow(show.feedUrl)
  if (result) {
    showToast({ title: `已订阅：${result.title}`, icon: 'success' })
  } else {
    showToast({ title: audio.lastError.value || '订阅失败', icon: 'error' })
  }
}

function openShow(show: AudioShow) {
  router.push({ name: 'AudioShow', query: { feed: show.feedUrl } })
}

function isSubscribed(feedUrl: string) {
  return subStore.isSubscribed(feedUrl)
}
</script>

<template>
  <div class="audio-home main-content">
    <header class="page-header">
      <div class="page-header-copy">
        <span class="kicker">听</span>
        <span class="sep">·</span>
        <h1 class="page-title">节目</h1>
        <span class="desc">RSS 订阅 + Apple Search 发现</span>
      </div>
      <div class="page-header-actions">
        <n-popover v-model:show="showAddPopover" trigger="click" placement="bottom-end" :width="400">
          <template #trigger>
            <n-button type="primary" size="small">
              <template #icon><n-icon><AddOutline /></n-icon></template>
              添加订阅
            </n-button>
          </template>
          <div class="add-popover">
            <div class="add-popover-title">输入节目 RSS feedUrl</div>
            <n-input
              v-model:value="feedUrlInput"
              placeholder="https://example.com/podcast.xml"
              :disabled="subscribing"
              clearable
              @keydown.enter="onSubscribeUrl"
            />
            <div class="add-popover-actions">
              <n-button size="small" @click="feedUrlInput = ''">清空</n-button>
              <n-button type="primary" size="small" :loading="subscribing" @click="onSubscribeUrl">导入</n-button>
            </div>
          </div>
        </n-popover>
      </div>
    </header>

    <section class="section">
      <div class="section-title">
        <span class="label">已订阅</span>
        <span class="count">{{ subscriptions.length }}</span>
      </div>
      <div v-if="subscriptions.length" class="grid">
        <div v-for="show in subscriptions" :key="show.feedUrl" class="card-wrap">
          <ShowCard :show="show" @click="openShow(show)" />
          <button class="unsub-btn" type="button" :aria-label="`取消订阅 ${show.title}`" @click="onUnsubscribe(show, $event)">
            <n-icon size="14"><TrashOutline /></n-icon>
          </button>
        </div>
      </div>
      <n-empty v-else description="还没订阅任何节目，点右上角「添加订阅」开始" class="empty">
        <template #icon><n-icon size="36"><HeadsetOutline /></n-icon></template>
      </n-empty>
    </section>

    <section class="section search-section">
      <div class="section-title">
        <span class="label">发现</span>
        <span class="hint">Apple Podcasts</span>
      </div>
      <div class="search-bar">
        <n-input
          v-model:value="searchKeyword"
          placeholder="搜索节目（中文 / 英文关键词）"
          clearable
          @keydown.enter="doSearch"
        >
          <template #prefix><n-icon><SearchOutline /></n-icon></template>
        </n-input>
        <n-button type="primary" :loading="searching" @click="doSearch">搜索</n-button>
      </div>

      <div v-if="searching && !searchResults.length" class="grid">
        <div v-for="i in 6" :key="i" class="skeleton-card">
          <div class="sk-cover"></div>
          <div class="sk-line"></div>
          <div class="sk-line sk-line--short"></div>
        </div>
      </div>
      <div v-else-if="searchResults.length" class="grid">
        <div v-for="show in searchResults" :key="show.id" class="card-wrap">
          <ShowCard :show="show" @click="onSearchShowClick(show)" />
          <n-tag v-if="isSubscribed(show.feedUrl)" size="small" type="success" class="sub-badge">已订阅</n-tag>
        </div>
      </div>
      <n-empty
        v-else-if="searchKeyword.trim() && !searching"
        description="没找到相关节目"
        class="empty"
      />
      <n-empty
        v-else
        description="输入关键词搜 Apple Podcasts"
        class="empty"
      >
        <template #icon><n-icon size="36"><SearchOutline /></n-icon></template>
      </n-empty>
    </section>
  </div>
</template>

<style scoped>
.audio-home { padding: 18px 24px 32px; max-width: 1200px; margin: 0 auto; }

.page-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 20px;
}
.page-header-copy {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
}
.kicker { font-size: 10px; font-weight: 700; color: var(--accent); text-transform: uppercase; }
.sep { font-size: 12px; color: var(--text-muted); }
.page-title { flex-shrink: 0; margin: 0; font-family: var(--font-display); font-size: 18px; font-weight: 600; letter-spacing: var(--tracking-tighter); color: var(--text-primary); }
.desc { font-size: 12px; color: var(--text-secondary); overflow: hidden; text-overflow: ellipsis; }
.page-header-actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }

.add-popover { display: flex; flex-direction: column; gap: 12px; }
.add-popover-title { font-size: 13px; font-weight: 600; color: var(--text-primary); }
.add-popover-actions { display: flex; justify-content: flex-end; gap: 8px; }

.section { margin-bottom: 28px; }
.section-title {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 12px;
}
.section-title .label { font-size: 14px; font-weight: 700; color: var(--text-primary); }
.section-title .count {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  padding: 1px 8px;
  background: var(--bg-elevated);
  border-radius: 999px;
}
.section-title .hint { font-size: 11px; color: var(--text-muted); }

.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
  gap: 14px;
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

.sub-badge {
  position: absolute;
  top: 8px; left: 8px;
  z-index: 2;
}

.empty { padding: 48px 0; }

.search-bar {
  display: flex;
  gap: 8px;
  margin-bottom: 14px;
}
.search-bar > :first-child { flex: 1; }

.skeleton-card {
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
}
.sk-cover { aspect-ratio: 1 / 1; background: var(--bg-elevated); }
.sk-line { height: 12px; margin: 12px 12px 0; background: var(--bg-elevated); border-radius: var(--radius-xs); }
.sk-line--short { width: 60%; margin: 8px 12px 12px; }
</style>
