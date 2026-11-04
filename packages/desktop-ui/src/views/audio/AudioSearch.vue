<script setup lang="ts">
/**
 * AudioSearch —— 音频节目独立搜索页。
 *
 * 对齐视频模块 views/Search.vue 与音乐模块 views/music/MusicSearch.vue：
 * - 搜索条（n-input + 搜索按钮）
 * - 搜索历史 tags（audio-search-history store 持久化）
 * - 搜索结果分 3 个 section：本地订阅匹配 / 懒人听书关键词搜索 / Apple Podcasts
 * - URL ?q= 深链：进页自动触发搜索
 *
 * 路由：/audio/search
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NButton, NEmpty, NIcon, NInput, NTag } from 'naive-ui'
import { CloseCircle, HeadsetOutline, SearchOutline, TrashOutline } from '@vicons/ionicons5'
import {
  useAudio,
  useAudioSearchHistoryStore,
  useAudioSubscriptionStore,
  type AudioShow,
  type LrtsBook,
  type NeteaseRadio,
} from '@zplayer/shared/audio'
import { resolveImageSrc } from '@/composables/useFetchImage'
import ShowCard from '@/components/audio/ShowCard.vue'
import PageHeader from '@zplayer/app-core/components/PageHeader.vue'
import { showToast } from '@zplayer/app-core/uni-shim/ui'

defineOptions({ name: 'AudioSearch' })

const router = useRouter()
const route = useRoute()
const audio = useAudio()
const subStore = useAudioSubscriptionStore()
const searchHistory = useAudioSearchHistoryStore()

// ─────────── 搜索状态 ───────────
const searchKeyword = ref('')
const lrtsResults = ref<LrtsBook[]>([])
const neteaseResults = ref<NeteaseRadio[]>([])
const itunesResults = ref<AudioShow[]>([])
const localMatches = ref<AudioShow[]>([])
const searchLoading = ref(false)
const searchError = ref<string | null>(null)
const hasSearched = ref(false)

// ─────────── 计算属性 ───────────
const searchHero = computed(() => !hasSearched.value)
const searchEmpty = computed(() =>
  hasSearched.value
  && !searchLoading.value
  && lrtsResults.value.length === 0
  && neteaseResults.value.length === 0
  && itunesResults.value.length === 0
  && localMatches.value.length === 0,
)
const canShowLocalMatches = computed(() => localMatches.value.length > 0)

// ─────────── 搜索执行 ───────────
async function runSearch(kwOverride?: string) {
  const kw = String(kwOverride ?? searchKeyword.value ?? '').trim()
  if (kwOverride) searchKeyword.value = kw
  if (!kw) {
    lrtsResults.value = []
    neteaseResults.value = []
    itunesResults.value = []
    localMatches.value = []
    hasSearched.value = false
    return
  }
  hasSearched.value = true
  searchHistory.add(kw)
  // 本地订阅过滤（同步）
  localMatches.value = audio.filterSubscribed(kw)
  // LRTS 关键词搜索 + 网易云电台搜索 + iTunes 搜索（并发；各路自带 try/catch 返 []）
  searchLoading.value = true
  searchError.value = null
  try {
    const [lrts, netease, itunes] = await Promise.all([
      audio.searchLrtsBooks(kw),
      audio.searchNeteaseRadios(kw),
      audio.searchPodcasts(kw),
    ])
    lrtsResults.value = lrts
    neteaseResults.value = netease
    itunesResults.value = itunes
    if (audio.lastError.value) searchError.value = audio.lastError.value
  }
  finally {
    searchLoading.value = false
  }
}

function quickSearch(kw: string) {
  void runSearch(kw)
}

function removeHistoryItem(kw: string) {
  searchHistory.remove(kw)
}

function clearHistory() {
  searchHistory.clear()
}

function goToLrtsShow(book: LrtsBook) {
  const id = audio.lrtsId(book.id)
  void router.push({ name: 'AudioShow', query: { id } })
}

/** 网易云搜索结果点击：直接跳详情（AudioShow 的 refreshShow 会拉元数据并 upsert）。 */
function goToNeteaseShow(radio: NeteaseRadio) {
  const id = audio.neteaseId(radio.id)
  void router.push({ name: 'AudioShow', query: { id } })
}

function openShow(show: AudioShow) {
  void router.push({ name: 'AudioShow', query: { id: show.id } })
}

async function onUnsubscribe(show: AudioShow, e: Event) {
  e.stopPropagation()
  await audio.unsubscribeShow(show.id)
  showToast({ title: `已取消订阅：${show.title}`, icon: 'info' })
}

/**
 * iTunes 搜索结果的订阅 id：落 `rss:<feedUrl>`（itunes 发现层不持久化，
 * 单集列表/播放全走 rss adapter；直接订阅 itunes id 会因 adapter 无
 * fetchShow/fetchEpisodes 而失败）。
 */
function itunesSubId(show: AudioShow): string | null {
  return show.feedUrl ? audio.rssId(show.feedUrl) : null
}

function itunesSubscribed(show: AudioShow): boolean {
  const subId = itunesSubId(show)
  return !!subId && subStore.isSubscribed(subId)
}

function isNeteaseSubscribed(radioId: number): boolean {
  return subStore.isSubscribed(audio.neteaseId(radioId))
}

/** iTunes 搜索结果点击：已订阅跳详情，没订阅过先订阅再跳 */
async function openItunesShow(show: AudioShow) {
  const subId = itunesSubId(show)
  if (!subId) {
    showToast({ title: '该节目缺少 RSS feed，无法订阅', icon: 'error' })
    return
  }
  const existing = subStore.getShow(subId)
  if (existing) {
    void router.push({ name: 'AudioShow', query: { id: subId } })
    return
  }
  const subscribed = await audio.subscribeShow(subId)
  if (subscribed) {
    void router.push({ name: 'AudioShow', query: { id: subscribed.id } })
  }
  else if (audio.lastError.value) {
    showToast({ title: audio.lastError.value, icon: 'error' })
  }
}

function handleSearch() {
  const q = searchKeyword.value.trim()
  if (q) router.replace({ path: '/audio/search', query: { q } })
}

// URL ?q= 变化：触发搜索（immediate 进页即搜）
watch(() => route.query.q, (q) => {
  if (q) {
    searchKeyword.value = String(q)
    void runSearch()
  }
}, { immediate: true })
</script>

<template>
  <div class="audio-search main-content">
    <PageHeader kicker="听" title="搜索" description="懒人听书 + 网易云电台 + Apple Podcasts + 本地订阅" />

    <!-- 大搜索框 -->
    <div class="search-bar">
      <n-input
        v-model:value="searchKeyword"
        placeholder="搜索懒人听书、网易云电台、Apple Podcasts 或你的订阅"
        size="large"
        round
        clearable
        @keyup.enter="runSearch()"
      >
        <template #prefix><n-icon><SearchOutline /></n-icon></template>
      </n-input>
      <button class="search-go" type="button" @click="handleSearch">搜索</button>
    </div>

    <!-- Hero：搜索历史 -->
    <div v-if="searchHero" class="hero-area">
      <div v-if="searchHistory.history.length" class="history-section">
        <div class="history-header">
          <span class="history-title">搜索历史</span>
          <button class="history-clear" type="button" @click="clearHistory">清空</button>
        </div>
        <div class="history-tags">
          <n-tag
            v-for="h in searchHistory.history"
            :key="h"
            size="small"
            round
            checkable
            class="history-tag"
            @click="quickSearch(h)"
          >
            {{ h }}
            <n-icon size="12" class="tag-close" @click.stop="removeHistoryItem(h)"><CloseCircle /></n-icon>
          </n-tag>
        </div>
      </div>
      <div v-else class="hero-hint">输入关键词搜索有声书（懒人听书 + 网易云电台 + Apple Podcasts + 本地订阅）</div>
    </div>

    <template v-else>
      <div v-if="searchLoading && !lrtsResults.length && !neteaseResults.length && !itunesResults.length && !localMatches.length" class="grid" aria-hidden="true">
        <div v-for="i in 12" :key="i" class="sk-card">
          <div class="sk-cover"></div>
          <div class="sk-text"></div>
          <div class="sk-text sk-text--short"></div>
        </div>
      </div>
      <div v-else-if="searchError" class="lrts-error">
        {{ searchError }}<n-button text type="primary" size="tiny" @click="runSearch()">重试</n-button>
      </div>

      <!-- 本地订阅匹配 -->
      <section v-if="canShowLocalMatches" class="result-section">
        <div class="section-title">
          <span class="label">你的订阅里</span>
          <span class="count">{{ localMatches.length }}</span>
        </div>
        <div class="grid">
          <div v-for="show in localMatches" :key="show.id" class="card-wrap">
            <ShowCard :show="show" @click="openShow(show)" />
            <button class="unsub-btn" type="button" :aria-label="`取消订阅 ${show.title}`" @click="onUnsubscribe(show, $event)">
              <n-icon size="14"><TrashOutline /></n-icon>
            </button>
          </div>
        </div>
      </section>

      <!-- 懒人听书搜索结果 -->
      <section v-if="lrtsResults.length" class="result-section">
        <div class="section-title">
          <span class="label">懒人听书</span>
          <span class="count">{{ lrtsResults.length }}</span>
        </div>
        <div class="grid">
          <div v-for="book in lrtsResults" :key="book.id" class="card-wrap">
            <div class="lrts-card" @click="goToLrtsShow(book)" role="button" tabindex="0">
              <div class="lrts-cover">
                <img v-if="book.cover" :src="resolveImageSrc(book.cover)" :alt="book.name" loading="lazy" />
                <div v-else class="cover-fallback"><n-icon size="32"><HeadsetOutline /></n-icon></div>
              </div>
              <div class="lrts-title">{{ book.name }}</div>
              <div class="lrts-meta">{{ book.author }}{{ book.announcer ? ` · ${book.announcer}` : "" }}</div>
            </div>
          </div>
        </div>
      </section>

      <!-- 网易云电台搜索结果 -->
      <section v-if="neteaseResults.length" class="result-section">
        <div class="section-title">
          <span class="label">网易云电台</span>
          <span class="count">{{ neteaseResults.length }}</span>
        </div>
        <div class="grid">
          <div v-for="radio in neteaseResults" :key="radio.id" class="card-wrap">
            <div class="lrts-card" @click="goToNeteaseShow(radio)" role="button" tabindex="0">
              <div class="lrts-cover">
                <img v-if="radio.cover" :src="resolveImageSrc(radio.cover)" :alt="radio.name" loading="lazy" />
                <div v-else class="cover-fallback"><n-icon size="32"><HeadsetOutline /></n-icon></div>
              </div>
              <div class="lrts-title">{{ radio.name }}</div>
              <div class="lrts-meta">{{ radio.author }}{{ radio.category ? ` · ${radio.category}` : "" }}</div>
            </div>
            <n-tag v-if="isNeteaseSubscribed(radio.id)" size="small" type="success" class="sub-badge">已订阅</n-tag>
          </div>
        </div>
      </section>

      <!-- iTunes 搜索结果 -->
      <section class="result-section">
        <div class="section-title">
          <span class="label">Apple Podcasts</span>
          <span class="count">{{ itunesResults.length }}</span>
        </div>
        <div v-if="itunesResults.length" class="grid">
          <div v-for="show in itunesResults" :key="show.id" class="card-wrap">
            <div class="lrts-card" @click="openItunesShow(show)" role="button" tabindex="0">
              <div class="lrts-cover">
                <img v-if="show.cover" :src="resolveImageSrc(show.cover)" :alt="show.title" loading="lazy" />
                <div v-else class="cover-fallback"><n-icon size="32"><HeadsetOutline /></n-icon></div>
              </div>
              <div class="lrts-title">{{ show.title }}</div>
              <div class="lrts-meta">{{ show.author }}</div>
            </div>
            <n-tag v-if="itunesSubscribed(show)" size="small" type="success" class="sub-badge">已订阅</n-tag>
          </div>
        </div>
        <n-empty v-else-if="!searchLoading" description="未在 Apple Podcasts 找到结果" class="empty" />
      </section>

      <n-empty v-if="searchEmpty && !searchLoading && !searchError" description="未找到结果" class="empty" />
    </template>
  </div>
</template>

<style scoped>
.audio-search { padding: 18px 24px 32px; max-width: 1200px; margin: 0 auto; }

/* ─── 搜索条 ─── */
.search-bar {
  display: flex;
  gap: 8px;
  margin-bottom: 18px;
}
.search-bar > :first-child { flex: 1; }
.search-go {
  padding: 0 18px;
  border: none;
  border-radius: var(--radius-md);
  background: var(--accent);
  color: #fff;
  font: inherit;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.15s;
}
.search-go:hover { background: var(--accent-hover, var(--accent)); filter: brightness(0.92); }

/* ─── Hero 空状态 ─── */
.hero-area { padding-top: 12px; }
.hero-hint {
  padding: 32px 16px;
  color: var(--text-muted);
  font-size: 13px;
  text-align: center;
}

/* ─── 搜索历史 ─── */
.history-section { margin-bottom: 24px; }
.history-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}
.history-title { font-size: 14px; font-weight: 700; color: var(--text-primary); }
.history-clear {
  border: none;
  background: transparent;
  color: var(--text-muted);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  padding: 2px 6px;
  border-radius: var(--radius-xs);
}
.history-clear:hover { color: var(--text-primary); background: var(--bg-hover); }

.history-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.history-tag { cursor: pointer; }
.tag-close { margin-left: 4px; vertical-align: middle; opacity: 0.6; }
.tag-close:hover { opacity: 1; }

/* ─── 通用 loading / error ─── */
.lrts-loading, .lrts-error {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 24px;
  color: var(--text-muted);
  font-size: 13px;
}

/* ─── 结果 section ─── */
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: 14px;
  margin-bottom: 24px;
}

/* ─── 骨架屏（与 AudioShow/AudioHome sk-* 同视觉语言） ─── */
.sk-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}
.sk-cover { aspect-ratio: 1 / 1; border-radius: var(--radius-sm); background: var(--bg-elevated); }
.sk-text { height: 12px; border-radius: var(--radius-xs); background: var(--bg-elevated); }
.sk-text--short { width: 40%; }
.result-section { margin-bottom: 28px; }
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

/* ─── 卡片 ─── */
.lrts-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: border-color 0.12s, transform 0.12s;
  outline: none;
}
.lrts-card:hover { border-color: var(--accent); }
.lrts-card:focus-visible { border-color: var(--accent); }
.lrts-cover {
  aspect-ratio: 1 / 1;
  border-radius: var(--radius-sm);
  overflow: hidden;
  background: var(--bg-elevated);
  display: flex; align-items: center; justify-content: center;
}
.lrts-cover img { width: 100%; height: 100%; object-fit: cover; display: block; }
.cover-fallback { color: var(--text-muted); }
.lrts-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.lrts-meta {
  font-size: 10px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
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
</style>
