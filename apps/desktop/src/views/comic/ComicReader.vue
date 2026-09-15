<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NIcon, NEmpty, useMessage } from 'naive-ui'
import { ArrowBackOutline, ChevronBackOutline, ChevronForwardOutline, DownloadOutline, SwapHorizontalOutline } from '@vicons/ionicons5'
import { MorphIcon } from 'morphicons/vue'
import { useComicReader, type ComicReaderHint } from '../../composables/useComicReader'

// 与 TopBarTheme 同款 ☀ ↔ ☾ 自画路径（9 subpath 同结构，1 中心元素 + 8 装饰），
// morphicons 2D Procrustes 能稳定对齐两端
const SUN_ICON_D = 'M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10zM12 2v3M12 19v3M4.22 4.22l2.12 2.12M17.66 17.66l2.12 2.12M2 12h3M19 12h3M4.22 19.78l2.12-2.12M17.66 6.34l2.12-2.12'
const MOON_ICON_D = 'M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79zM12 2v1.5M12 20.5v1.5M4.93 4.93l1.06 1.06M18.01 18.01l1.06 1.06M2 12h1.5M20.5 12h1.5M4.93 19.07l1.06-1.06M18.01 5.99l1.06-1.06'

const route = useRoute()
const router = useRouter()
const message = useMessage()

const site = String(route.query.site || '')
const bookId = String(route.query.bookId || '')
const chapterId = String(route.query.chapterId || '')
const routeTitle = String(route.query.title || '')
const routeAuthors = String(route.query.authors || '')

const hint: ComicReaderHint | undefined = routeTitle || routeAuthors
  ? { title: routeTitle, authors: routeAuthors ? routeAuthors.split(' / ') : undefined }
  : undefined

const reader = useComicReader(site, bookId, hint)
const {
  chapter, pages, loading, error, container, scrollProgress,
  openChapter, onScroll, prevChapter, nextChapter, hasPrev, hasNext,
  isHorizontalReading, restoreProgressAfterModeChange,
  isChapterCached: isCached, cachingChapter: caching, cacheCurrentChapter, settingStore,
} = reader

const zoomed = ref(false)
const zoomSrc = ref('')

const progressStyle = computed(() => ({ width: `${(scrollProgress.value * 100).toFixed(2)}%` }))
const isLight = computed(() => settingStore.readerBackground === 'light')

function toggleBackground() {
  settingStore.readerBackground = isLight.value ? 'dark' : 'light'
}

function toggleReadingMode() {
  settingStore.readingMode = isHorizontalReading.value ? 'vertical' : 'horizontal'
  void nextTick(restoreProgressAfterModeChange)
}

function scrollHorizontalPage(direction: 1 | -1) {
  const el = container.value
  if (!el) return
  el.scrollBy({ left: direction * el.clientWidth * 0.82, behavior: 'smooth' })
}

function openZoom(url: string) {
  zoomSrc.value = url
  zoomed.value = true
}

function closeZoom() {
  zoomed.value = false
}

async function onCacheChapter() {
  try {
    const result = await cacheCurrentChapter()
    if (!result) return
    if (result.status === 'error') message.error(result.error || '缓存失败')
    else if (result.status === 'downloaded') message.success('本章已缓存到本地')
  }
  catch (error: unknown) {
    message.error(error instanceof Error ? error.message : '缓存失败')
  }
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && zoomed.value) closeZoom()
  if (zoomed.value || !isHorizontalReading.value) return
  if (e.key === 'ArrowRight') {
    e.preventDefault()
    scrollHorizontalPage(1)
  }
  if (e.key === 'ArrowLeft') {
    e.preventDefault()
    scrollHorizontalPage(-1)
  }
}

function goBack() {
  if (window.history.length > 1) router.back()
  else router.push('/comic')
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  if (chapterId) openChapter(chapterId)
})

onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <div class="reader" :class="{ 'reader--light': isLight }">
    <!-- 顶栏 -->
    <header class="reader-topbar">
      <div class="topbar-left">
        <button class="topbar-btn" @click="goBack">
          <n-icon :component="ArrowBackOutline" size="20" />
        </button>
        <div class="topbar-title">{{ routeTitle || '漫画阅读' }}</div>
      </div>
      <div class="topbar-right">
        <button class="topbar-btn topbar-btn--text" :disabled="!hasPrev" @click="prevChapter">
          <n-icon :component="ChevronBackOutline" size="16" />
          上一话
        </button>
        <button class="topbar-btn topbar-btn--text" :disabled="!hasNext" @click="nextChapter">
          下一话
          <n-icon :component="ChevronForwardOutline" size="16" />
        </button>
        <button
          class="topbar-btn"
          :disabled="isCached || caching"
          :title="isCached ? '本章已缓存' : (caching ? '缓存中…' : '缓存本章')"
          @click="onCacheChapter"
        >
          <n-icon :component="DownloadOutline" size="18" />
        </button>
        <button
          class="topbar-btn"
          :title="isLight ? '切换为夜间' : '切换为日间'"
          @click="toggleBackground"
        >
          <MorphIcon
            :icon="isLight ? MOON_ICON_D : SUN_ICON_D"
            :size="18"
            :stroke-width="2"
            spring="snappy"
            reduced-motion="user"
          />
        </button>
        <button
          class="topbar-btn"
          :title="isHorizontalReading ? '切换为上下滚动' : '切换为左右翻页'"
          @click="toggleReadingMode"
        >
          <n-icon :component="SwapHorizontalOutline" size="18" />
        </button>
      </div>
    </header>

    <!-- 进度条 -->
    <div class="progress-track">
      <div class="progress-fill" :style="progressStyle" />
    </div>

    <!-- 正文 -->
    <div class="reader-body">
      <div
        ref="container"
        class="reader-content"
        :class="{ 'reader-content--horizontal': isHorizontalReading }"
        @scroll="onScroll"
      >
        <div v-if="loading" class="reader-loading">
          <div v-for="i in 4" :key="'sk' + i" class="comic-skel" />
        </div>

        <n-empty v-else-if="error" :description="error" class="reader-error" />

        <div
          v-else-if="pages.length"
          class="page-list"
          :class="{ 'page-list--horizontal': isHorizontalReading }"
        >
          <h2 class="chapter-title" :class="{ 'chapter-title--horizontal': isHorizontalReading }">
            {{ chapter?.title }}
          </h2>
          <img
            v-for="p in pages"
            :key="p.index"
            :src="p.url"
            class="comic-page"
            :class="{ 'comic-page--horizontal': isHorizontalReading }"
            :alt="`第 ${p.index + 1} 页`"
            loading="lazy"
            @click="openZoom(p.url)"
          />
          <div class="chapter-nav">
            <button class="nav-chapter-btn" :disabled="!hasPrev" @click="prevChapter">
              上一话
            </button>
            <button class="nav-chapter-btn nav-chapter-btn--primary" :disabled="!hasNext" @click="nextChapter">
              下一话
            </button>
          </div>
        </div>

        <n-empty v-else description="章节内容为空" class="reader-error" />
      </div>
    </div>

    <!-- 点击放大遮罩 -->
    <teleport to="body">
      <div v-if="zoomed" class="zoom-overlay" @click="closeZoom">
        <img :src="zoomSrc" class="zoom-image" @click.stop />
        <span class="zoom-hint">点击任意位置关闭（Esc）</span>
      </div>
    </teleport>
  </div>
</template>

<style scoped>
.reader {
  display: flex;
  flex-direction: column;
  height: 100%;
  position: relative;
  background: var(--bg-surface);
}

/* ── 顶栏 ── */
.reader-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 20px;
  flex-shrink: 0;
  border-bottom: 1px solid rgba(255,255,255,0.04);
}
.topbar-left { display: flex; align-items: center; gap: 12px; min-width: 0; }
.topbar-right { display: flex; align-items: center; gap: 8px; }
.topbar-btn {
  position: relative;
  height: 34px;
  border-radius: var(--radius-md);
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  background: transparent;
  border: none;
  color: var(--text-secondary);
  font-size: 13px;
  cursor: pointer;
  transition: all 0.15s;
}
.topbar-btn--text { padding: 0 10px; }
.topbar-btn:hover:not(:disabled) { background: var(--bg-hover); color: var(--text-primary); }
.topbar-btn:disabled { opacity: 0.3; cursor: not-allowed; }
.topbar-title {
  font-size: 14px;
  color: var(--text-secondary);
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* ── 进度条 ── */
.progress-track { height: 2px; background: rgba(255,255,255,0.04); flex-shrink: 0; }
.progress-fill {
  height: 100%;
  background: var(--accent);
  transition: width 0.1s linear;
  border-radius: 0 1px 1px 0;
}

/* ── 正文 ── */
.reader-body { flex: 1; min-height: 0; }
.reader-content { height: 100%; overflow-y: auto; }
.reader-content--horizontal { overflow-x: auto; overflow-y: hidden; }
.page-list {
  max-width: 720px;
  margin: 0 auto;
  padding: 24px 24px 48px;
}
.page-list--horizontal {
  display: flex;
  align-items: center;
  width: max-content;
  min-width: 100%;
  min-height: 100%;
  max-width: none;
  gap: 14px;
  padding: 18px 28px;
  box-sizing: border-box;
}
.chapter-title {
  font-size: 1.3em;
  font-weight: 700;
  text-align: center;
  margin: 0 0 24px;
  color: var(--text-primary);
}
.chapter-title--horizontal {
  width: 2em;
  flex: 0 0 auto;
  margin: 0;
  writing-mode: vertical-rl;
  text-align: left;
}
.comic-page {
  display: block;
  width: 100%;
  margin: 0 0 12px;
  border-radius: var(--radius-xs);
  cursor: zoom-in;
  background: var(--bg-elevated);
}
.comic-page--horizontal {
  width: min(78vw, 1100px);
  height: calc(100vh - 118px);
  flex: 0 0 auto;
  margin: 0;
  object-fit: contain;
}
.reader-loading { max-width: 720px; margin: 0 auto; padding: 24px; }
.comic-skel { aspect-ratio: 2 / 3; border-radius: var(--radius-xs); background: var(--bg-elevated); margin-bottom: 12px; }
.reader-error { padding: 80px 0; }

/* ── 章节底部导航 ── */
.chapter-nav {
  display: flex;
  gap: 12px;
  justify-content: center;
  padding: 32px 0 0;
}
.page-list--horizontal .chapter-nav {
  flex: 0 0 auto;
  flex-direction: column;
  min-height: 220px;
  justify-content: center;
}
.nav-chapter-btn {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 24px;
  border-radius: var(--radius-md);
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  color: var(--text-secondary);
  font-size: 14px;
  cursor: pointer;
  transition: all 0.15s;
}
.nav-chapter-btn:hover:not(:disabled) { color: var(--text-primary); border-color: var(--border-hover); }
.nav-chapter-btn--primary { background: var(--accent-bg); color: var(--accent); border-color: transparent; }
.nav-chapter-btn--primary:hover:not(:disabled) { background: var(--accent); color: #fff; }
.nav-chapter-btn:disabled { opacity: 0.3; cursor: not-allowed; }

/* ── 放大遮罩 ── */
.zoom-overlay {
  position: fixed;
  inset: 0;
  z-index: 9999;
  background: rgba(0,0,0,0.94);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: zoom-out;
}
.zoom-image {
  max-width: 96vw;
  max-height: 94vh;
  object-fit: contain;
  border-radius: var(--radius-xs);
  cursor: default;
}
.zoom-hint {
  position: absolute;
  bottom: 24px;
  left: 50%;
  transform: translateX(-50%);
  font-size: 12px;
  color: rgba(255,255,255,0.5);
}

/* ── 日间模式覆盖 ── */
.reader--light { background: #f5f5f4; }
.reader--light .reader-topbar { border-bottom: 1px solid rgba(0,0,0,0.08); }
.reader--light .topbar-btn { color: #555; }
.reader--light .topbar-btn:hover:not(:disabled) { background: rgba(0,0,0,0.06); color: #111; }
.reader--light .topbar-title { color: #333; }
.reader--light .progress-track { background: rgba(0,0,0,0.08); }
.reader--light .chapter-title { color: #1a1a1a; }
.reader--light .comic-page { background: #e8e8e6; }
.reader--light .comic-skel { background: #e8e8e6; }
.reader--light .nav-chapter-btn { background: #fff; border-color: rgba(0,0,0,0.1); color: #444; }
.reader--light .nav-chapter-btn:hover:not(:disabled) { color: #111; border-color: rgba(0,0,0,0.25); }
.reader--light .nav-chapter-btn--primary { background: var(--accent-bg); color: var(--accent); border-color: transparent; }
.reader--light .nav-chapter-btn--primary:hover:not(:disabled) { background: var(--accent); color: #fff; }
</style>
