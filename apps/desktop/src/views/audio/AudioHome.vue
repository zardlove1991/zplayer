<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { NButton, NIcon, NEmpty, NPopover, NTag, NSpin } from 'naive-ui'
import {
  AddOutline, SearchOutline, HeadsetOutline, TrashOutline,
} from '@vicons/ionicons5'
import {
  useAudio,
  useAudioSubscriptionStore,
  type AudioShow,
  type LrtsBook,
  type LrtsHomeFeed,
} from '@zplayer/shared/audio'
import { resolveImageSrc } from '@/composables/useFetchImage'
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

// LRTS 首页推荐（懒人听书 spec §1.1）
const homeFeed = ref<LrtsHomeFeed | null>(null)
const homeLoading = ref(false)
const homeError = ref<string | null>(null)

async function loadHomeFeed() {
  homeLoading.value = true
  homeError.value = null
  try {
    const feed = await audio.loadHomeFeed()
    if (feed) homeFeed.value = feed
    else if (audio.lastError.value) homeError.value = audio.lastError.value
  }
  finally {
    homeLoading.value = false
  }
}

onMounted(loadHomeFeed)

async function onSubscribeUrl() {
  const url = feedUrlInput.value.trim()
  if (!url) return
  subscribing.value = true
  try {
    // 手动输入框接受 raw RSS feedUrl，包成 `rss:<url>` id 再走 subscribeShow
    const show = await audio.subscribeShow(audio.rssId(url))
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
  await audio.unsubscribeShow(show.id)
  showToast({ title: `已取消订阅：${show.title}`, icon: 'info' })
}

function openShow(show: AudioShow) {
  // 新 id 模型：路由 query 用 id
  router.push({ name: 'AudioShow', query: { id: show.id } })
}

function openLrtsBook(book: LrtsBook) {
  // LRTS book 没订阅过：先调 subscribeShow 写到 store，再跳详情页
  const showId = audio.lrtsId(book.id)
  void audio.subscribeShow(showId).then((show) => {
    if (show) {
      router.push({ name: 'AudioShow', query: { id: show.id } })
    } else if (audio.lastError.value) {
      showToast({ title: audio.lastError.value, icon: 'error' })
    }
  })
}

function isLrtsSubscribed(bookId: number): boolean {
  return subStore.isSubscribed(audio.lrtsId(bookId))
}

function openSearch() {
  router.push({ name: 'AudioSearch' })
}
</script>

<template>
  <div class="audio-home main-content">
    <header class="page-header">
      <div class="page-header-copy">
        <span class="kicker">听</span>
        <span class="sep">·</span>
        <h1 class="page-title">节目</h1>
        <span class="desc">懒人听书 + RSS 订阅</span>
      </div>
      <div class="page-header-actions">
        <n-button size="small" @click="openSearch">
          <template #icon><n-icon><SearchOutline /></n-icon></template>
          搜索
        </n-button>
        <n-popover v-model:show="showAddPopover" trigger="click" placement="bottom-end" :width="400">
          <template #trigger>
            <n-button type="primary" size="small">
              <template #icon><n-icon><AddOutline /></n-icon></template>
              添加 RSS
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

    <!-- LRTS 原站体验（决策 #1 / #5）：首页推荐 -->
    <section class="section lrts-home">
      <div class="section-title">
        <span class="label">懒人听书</span>
        <span class="hint">{{ homeFeed ? `${homeFeed.featuredBooks.length + homeFeed.sections.reduce((s, x) => s + x.books.length, 0)} 本推荐` : '加载中...' }}</span>
      </div>

      <div v-if="homeLoading && !homeFeed" class="lrts-loading">
        <n-spin size="small" />
        <span>加载推荐中...</span>
      </div>

      <div v-else-if="homeError" class="lrts-error">
        {{ homeError }}<n-button text type="primary" size="tiny" @click="loadHomeFeed">重试</n-button>
      </div>

      <template v-else-if="homeFeed">
        <!-- 轮播 banner：纯链接到 bookId，跳详情 -->
        <div v-if="homeFeed.banners.length" class="banners">
          <button
            v-for="banner in homeFeed.banners"
            :key="banner.bookId"
            class="banner"
            type="button"
            @click="openLrtsBook({ id: banner.bookId, name: banner.title, author: '', cover: banner.image } as LrtsBook)"
            :aria-label="banner.title"
          >
            <img v-if="banner.image" :src="resolveImageSrc(banner.image)" :alt="banner.title" />
            <div class="banner-fallback" v-else>{{ banner.title }}</div>
          </button>
        </div>

        <!-- 精选书列表（featuredBooks） -->
        <div v-if="homeFeed.featuredBooks.length" class="grid">
          <div v-for="book in homeFeed.featuredBooks" :key="book.id" class="card-wrap">
            <div class="lrts-card" @click="openLrtsBook(book)" role="button" tabindex="0">
              <div class="lrts-cover">
                <img v-if="book.cover" :src="resolveImageSrc(book.cover)" :alt="book.name" loading="lazy" />
                <div v-else class="cover-fallback"><n-icon size="32"><HeadsetOutline /></n-icon></div>
              </div>
              <div class="lrts-title">{{ book.name }}</div>
              <div class="lrts-meta">{{ book.author }}<span v-if="book.sections"> · {{ book.sections }} 集</span></div>
            </div>
            <n-tag v-if="isLrtsSubscribed(book.id)" size="small" type="success" class="sub-badge">已订阅</n-tag>
          </div>
        </div>

        <!-- 分组（按 subTypeId 分类） -->
        <div v-for="section in homeFeed.sections" :key="section.categoryId" class="lrts-section">
          <div class="section-title">
            <span class="label">{{ section.title }}</span>
            <span class="hint">{{ section.books.length }} 本</span>
          </div>
          <div class="grid">
            <div v-for="book in section.books" :key="book.id" class="card-wrap">
              <div class="lrts-card" @click="openLrtsBook(book)" role="button" tabindex="0">
                <div class="lrts-cover">
                  <img v-if="book.cover" :src="resolveImageSrc(book.cover)" :alt="book.name" loading="lazy" />
                  <div v-else class="cover-fallback"><n-icon size="32"><HeadsetOutline /></n-icon></div>
                </div>
                <div class="lrts-title">{{ book.name }}</div>
                <div class="lrts-meta">{{ book.author }}<span v-if="book.sections"> · {{ book.sections }} 集</span></div>
              </div>
              <n-tag v-if="isLrtsSubscribed(book.id)" size="small" type="success" class="sub-badge">已订阅</n-tag>
            </div>
          </div>
        </div>
      </template>
    </section>

    <!-- 已订阅节目（RSS / LRTS 混合） -->
    <section class="section">
      <div class="section-title">
        <span class="label">已订阅</span>
        <span class="count">{{ subscriptions.length }}</span>
      </div>
      <div v-if="subscriptions.length" class="grid">
        <div v-for="show in subscriptions" :key="show.id" class="card-wrap">
          <ShowCard :show="show" @click="openShow(show)" />
          <button class="unsub-btn" type="button" :aria-label="`取消订阅 ${show.title}`" @click="onUnsubscribe(show, $event)">
            <n-icon size="14"><TrashOutline /></n-icon>
          </button>
        </div>
      </div>
      <n-empty v-else description="还没订阅任何节目，点上方「添加 RSS」开始，或在懒人听书推荐区点书收藏" class="empty">
        <template #icon><n-icon size="36"><HeadsetOutline /></n-icon></template>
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

/* LRTS 原站体验区 */
.lrts-home { margin-bottom: 32px; }
.lrts-loading, .lrts-error {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 24px;
  color: var(--text-muted);
  font-size: 13px;
}

.banners {
  display: flex;
  gap: 12px;
  margin-bottom: 18px;
  overflow-x: auto;
  scroll-snap-type: x mandatory;
  padding-bottom: 4px;
}
.banner {
  flex: 0 0 280px;
  aspect-ratio: 16 / 9;
  border: none;
  border-radius: var(--radius-md);
  overflow: hidden;
  background: var(--bg-elevated);
  cursor: pointer;
  scroll-snap-align: start;
  padding: 0;
  position: relative;
  transition: transform 0.15s;
}
.banner:hover { transform: scale(1.02); }
.banner img { width: 100%; height: 100%; object-fit: cover; display: block; }
.banner-fallback {
  display: flex; align-items: center; justify-content: center;
  width: 100%; height: 100%;
  font-size: 13px;
  color: var(--text-muted);
  padding: 8px;
  text-align: center;
}

.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: 14px;
  margin-bottom: 24px;
}
.lrts-section { margin-bottom: 18px; }
.lrts-section .grid { margin-bottom: 0; }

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