<script setup lang="ts">
import { ref, computed, nextTick, onMounted, onUnmounted, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NButton, NSelect, NEmpty, NPopover, NIcon, useMessage } from 'naive-ui'
import {
  ArrowBackOutline, ChevronBackOutline, ChevronForwardOutline,
  BookmarkOutline, BookmarkSharp, TextOutline,
  HeadsetOutline, CloudDownloadOutline,
} from '@vicons/ionicons5'
import {
  useNovelBookmarkStore, useNovelSettingStore, READER_THEMES, FONT_SIZE_OPTIONS, LINE_HEIGHT_OPTIONS, CHAR_SET_OPTIONS,
  useNovelTtsGlobal,
  type BookLookupHint,
} from '@zplayer/shared/novel'
import { useNovelReader } from '../../composables/useNovelReader'
import { cacheNovelChapter, isNovelChapterCached } from '@/utils/novel-cache'
import { useMusicPlayer } from '@/composables/useMusicPlayer'
import { scheduleDataSync } from '@/utils/webdav'

const route = useRoute()
const router = useRouter()
const message = useMessage()
const bookmarkStore = useNovelBookmarkStore()
const settingStore = useNovelSettingStore()

const site = String(route.query.site || '')
const bookId = String(route.query.bookId || '')
const initialChapter = String(route.query.chapterId || '')
const initialPidx = Number(route.query.pidx ?? -1)
const routeTitle = String(route.query.title || '')
const routeAuthor = String(route.query.author || '')
const hint: BookLookupHint | undefined = routeTitle ? { title: routeTitle, author: routeAuthor } : undefined

const reader = useNovelReader(site, bookId, hint)
const { loading, chapter, content, error, container, openChapter, onScroll, loadNextChapterPage, prevChapter, nextChapter, splitParagraphs, loadingMore, appendedSections, appendingNext, originalSite, originalBookId } = reader

const showBookmarks = ref(false)
const showSettings = ref(false)
const caching = ref(false)
const isCached = computed(() => (chapter.value ? isNovelChapterCached(originalSite, originalBookId, chapter.value.id) : false))
const paragraphs = computed(() => splitParagraphs(content.value))
const scrollProgress = ref(0)

const musicPlayer = useMusicPlayer()
const tts = useNovelTtsGlobal()
const { isPlaying: ttsPlaying, isPaused: ttsPaused, currentParagraph: ttsParagraph, totalParagraphs: ttsTotal } = tts
const ttsMode = computed(() => tts.isActive.value)

function registerTtsContext() {
  tts.setContext({
    content,
    getProgressKey: () => (chapter.value ? { site: originalSite, bookId: originalBookId, chapterId: chapter.value.id } : null),
    onChapterEnd: handleChapterEnd,
    onError: (msg) => message.error(`听书失败：${msg}`),
    getMeta: () => (chapter.value ? {
      bookTitle: reader.book.value?.title || routeTitle || '听书',
      chapterTitle: chapter.value.title,
    } : null),
    getReaderRoute: () => (chapter.value ? { site: originalSite, bookId: originalBookId, chapterId: chapter.value.id } : null),
  })
}

async function handleChapterEnd() {
  if (loading.value) return
  // 自动翻章开关：autoLoadNext 关闭时读完本章即停听书（此前该配置在桌面端无消费点，是死开关）
  if (!settingStore.autoLoadNext) {
    tts.stop()
    message.info('已读完本章（自动翻章已关闭）')
    return
  }
  const chapters = reader.book.value?.chapters || []
  const idx = chapter.value ? chapters.findIndex(c => c.id === chapter.value!.id) : -1
  if (!chapters.length || idx >= chapters.length - 1) {
    message.info('已是最后一章')
    tts.stop()
    return
  }
  try {
    await nextChapter()
  }
  catch (err) {
    // 兜底：openChapter 内部通常吞错，这里防止未捕获 rejection 导致听书静默停止
    message.error(`自动翻章失败：${err instanceof Error ? err.message : String(err)}`)
    tts.stop()
    return
  }
  // openChapter 失败时只写 error.value（不抛错）：此时章节/正文未真正更新，
  // 若继续 play() 会拿旧章节文本按新章节 key 记进度，必须停下等用户手动翻章
  if (error.value) {
    message.error(`自动翻章失败：${error.value}`)
    tts.stop()
    return
  }
  tts.play()
}

async function cacheCurrentChapter() {
  if (!chapter.value || caching.value || loading.value) return
  caching.value = true
  try {
    const result = await cacheNovelChapter({
      site: originalSite,
      bookId: originalBookId,
      bookTitle: reader.book.value?.title || routeTitle,
      author: routeAuthor || reader.book.value?.author,
      coverUrl: reader.book.value?.coverUrl,
      chapter: chapter.value,
      catalog: reader.book.value ?? undefined,
    })
    if (result.status === 'cached') {
      message.info('本章已缓存')
    }
    else if (result.status === 'downloaded') {
      message.success('本章已缓存到本地')
    }
    else {
      message.error(`缓存失败：${result.error || '未知错误'}`)
    }
  }
  finally {
    caching.value = false
  }
}

async function navigateChapter(fn: () => Promise<void>) {
  const wasListening = ttsPlaying.value || ttsPaused.value
  tts.stop()
  try {
    await fn()
  }
  finally {
    // 无论翻章成功/失败都恢复播放：成功则从新章保存的听书进度续听；
    // 失败则正文未变，但 stop() 已把 currentParagraph 重置为 -1，
    // play() 会按旧章 key 读回已保存的段落进度继续。
    if (wasListening) tts.play()
  }
}

function toggleTts() {
  if (ttsMode.value) {
    tts.stop()
  }
  else {
    registerTtsContext()
    // 互斥：开始听书前暂停音乐（不停止，切回可继续）
    if (musicPlayer.musicStore.playing) {
      musicPlayer.engine.pause()
      musicPlayer.musicStore.setPlaying(false)
    }
    tts.play()
  }
}

function onParagraphClick(i: number) {
  if (!ttsMode.value) return
  tts.playFrom(i)
}


const THEME_CSS: Record<string, { bg: string, fg: string, skel: string }> = {
  light: { bg: '#ffffff', fg: '#333333', skel: 'rgba(0,0,0,0.08)' },
  sepia: { bg: '#f5eddf', fg: '#3a3630', skel: 'rgba(58,54,48,0.1)' },
  dark: { bg: '#111418', fg: '#c4c8d0', skel: 'rgba(255,255,255,0.08)' },
  green: { bg: '#c9e8c9', fg: '#1f3d1f', skel: 'rgba(31,61,31,0.1)' },
}
const themeCss = computed(() => THEME_CSS[settingStore.readerTheme] || THEME_CSS.dark)

function updateProgress() {
  const el = container.value
  if (!el) return
  const max = el.scrollHeight - el.clientHeight
  scrollProgress.value = max > 0 ? Math.min(1, el.scrollTop / max) : 0
}

function handleScroll() {
  onScroll()
  updateProgress()
}

function keyHandler(e: KeyboardEvent) {
  const t = e.target as HTMLElement | null
  if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return
  if (e.key === 'ArrowLeft') navigateChapter(prevChapter)
  if (e.key === 'ArrowRight') navigateChapter(nextChapter)
  if (e.key === ' ') {
    e.preventDefault()
    const el = container.value
    if (el) el.scrollTop += el.clientHeight * 0.8
  }
}

function addBookmark() {
  const el = container.value
  if (!el || !chapter.value) return
  const mid = el.scrollTop + el.clientHeight / 2
  const paras = paragraphs.value
  const pidx = paras.length ? Math.max(0, Math.min(paras.length - 1, Math.floor((mid / (el.scrollHeight || 1)) * paras.length))) : 0
  bookmarkStore.addBookmark({
    site: originalSite, bookId: originalBookId,
    chapterId: chapter.value.id, chapterTitle: chapter.value.title,
    paragraphIndex: pidx, excerpt: paras[pidx]?.slice(0, 20) || '',
  })
  message.success('已加书签')
  scheduleDataSync()
}

function jumpToBookmark(b: any) {
  router.push({ path: '/novel/reader', query: { site: originalSite, bookId: originalBookId, chapterId: b.chapterId, pidx: b.paragraphIndex } })
  showBookmarks.value = false
}

function goBack() {
  if (window.history.length > 1) router.back()
  else router.push('/novel')
}

const bookmarkCount = computed(() => bookmarkStore.bookmarksOfBook(originalSite, originalBookId).length)

watch(() => chapter.value?.id, () => {
  scrollProgress.value = 0
  const el = container.value
  if (el) el.scrollTop = 0
})

watch(ttsParagraph, (pidx) => {
  if (!ttsMode.value || pidx < 0) return
  nextTick(() => {
    const el = container.value
    const target = el?.querySelector(`[data-pidx="${pidx}"]`) as HTMLElement | null
    if (el && target) target.scrollIntoView({ block: 'center', behavior: 'smooth' })
  })
})

onMounted(() => {
  registerTtsContext()
  window.addEventListener('keydown', keyHandler)
  openChapter(initialChapter).then(() => {
    if (initialPidx < 0) return
    requestAnimationFrame(() => {
      const el = container.value
      const target = el?.querySelector(`[data-pidx="${initialPidx}"]`) as HTMLElement | null
      if (el && target) {
        const elRect = el.getBoundingClientRect()
        const targetRect = target.getBoundingClientRect()
        el.scrollTop += targetRect.top - elRect.top - el.clientHeight / 3
      }
    })
  })
})
onUnmounted(() => {
  window.removeEventListener('keydown', keyHandler)
  scheduleDataSync()
})
</script>

<template>
  <div class="reader" :style="{ background: themeCss.bg }">
    <!-- 顶部工具栏 -->
    <header class="reader-topbar">
      <div class="topbar-left">
        <button class="topbar-btn" @click="goBack">
          <n-icon :component="ArrowBackOutline" size="20" />
        </button>
        <div class="topbar-title">{{ routeTitle || chapter?.title }}</div>
      </div>
      <div class="topbar-right">
        <button
          class="topbar-btn"
          :class="{ 'topbar-btn--active': ttsMode }"
          :title="ttsMode ? '关闭听书' : '听书'"
          @click="toggleTts"
        >
          <n-icon :component="HeadsetOutline" size="18" />
        </button>
        <button
          class="topbar-btn"
          :class="{ 'topbar-btn--active': isCached }"
          :title="isCached ? '本章已缓存' : (caching ? '缓存中…' : '缓存本章')"
          :disabled="caching || loading || !chapter"
          @click="cacheCurrentChapter"
        >
          <n-icon :component="CloudDownloadOutline" size="18" />
        </button>
        <n-popover v-model:show="showBookmarks" trigger="click" placement="bottom-end">
          <template #trigger>
            <button class="topbar-btn">
              <n-icon :component="bookmarkCount ? BookmarkSharp : BookmarkOutline" size="18" />
              <span v-if="bookmarkCount" class="btn-count">{{ bookmarkCount }}</span>
            </button>
          </template>
          <div class="bookmark-list">
            <div
              v-for="b in bookmarkStore.bookmarksOfBook(originalSite, originalBookId)"
              :key="`${b.chapterId}:${b.paragraphIndex}`"
              class="bookmark-item"
              @click="jumpToBookmark(b)"
            >
              <div class="bookmark-chapter">{{ b.chapterTitle }}</div>
              <div class="bookmark-excerpt">{{ b.excerpt }}</div>
            </div>
            <div v-if="!bookmarkCount" class="bookmark-empty">暂无书签</div>
          </div>
        </n-popover>
      </div>
    </header>

    <!-- 进度条 -->
    <div class="progress-track">
      <div class="progress-fill" :style="{ width: `${scrollProgress * 100}%` }" />
    </div>

    <!-- 正文区域 -->
    <div class="reader-body">
      <n-empty v-if="error" :description="error" class="reader-error" />
      <!-- Skeleton -->
      <div
        v-else-if="loading"
        class="reader-content"
        :style="{ background: themeCss.bg, fontSize: `${settingStore.fontSize}px`, lineHeight: settingStore.lineHeight }"
      >
        <div class="reader-inner">
          <div class="nv-skel nv-skel-title" :style="{ width: '50%', height: '24px', marginBottom: '24px', background: themeCss.skel }" />
          <div
            v-for="i in 12"
            :key="'sk' + i"
            class="nv-skel"
            :style="{ width: (88 + (i % 4) * 3) + '%', height: `${settingStore.fontSize}px`, marginBottom: `${settingStore.fontSize * 0.6}px`, background: themeCss.skel }"
          />
        </div>
      </div>
      <div
        v-else
        ref="container"
        class="reader-content"
        :style="{
          background: themeCss.bg,
          color: themeCss.fg,
          fontSize: `${settingStore.fontSize}px`,
          lineHeight: settingStore.lineHeight,
        }"
        @scroll.passive="handleScroll"
      >
        <div class="reader-inner">
          <h1 class="chapter-title">{{ chapter?.title }}</h1>
          <p
            v-for="(p, i) in paragraphs"
            :key="i"
            class="reader-para"
            :class="{ 'reader-para--tts': ttsMode && i === ttsParagraph }"
            :data-pidx="i"
            @click="onParagraphClick(i)"
          >{{ p }}</p>

          <!-- 章内分页：接近底部时懒加载下一页 -->
          <div v-if="loadingMore" class="reader-loading-more">加载下一页…</div>

          <!-- 连续滚动衔接章（autoLoadNext 开启时滚近底部自动追加） -->
          <template v-for="sec in appendedSections" :key="sec.chapter.id">
            <h1 class="chapter-title chapter-title--appended" :data-append-head="sec.chapter.id">{{ sec.chapter.title }}</h1>
            <p
              v-for="(p, i) in splitParagraphs(sec.content)"
              :key="sec.chapter.id + '-' + i"
              class="reader-para"
            >{{ p }}</p>
          </template>
          <div v-if="appendingNext" class="reader-loading-more">正在衔接下一章…</div>

          <!-- 章节底部导航 -->
          <div class="chapter-nav">
            <button class="nav-chapter-btn" @click="navigateChapter(prevChapter)">
              <n-icon :component="ChevronBackOutline" size="16" />
            上一章
            </button>
            <button class="nav-chapter-btn nav-chapter-btn--primary" @click="navigateChapter(nextChapter)">
            下一章
              <n-icon :component="ChevronForwardOutline" size="16" />
            </button>
          </div>
        </div>
      </div>
    </div>

    <div class="reader-dock">
      <button class="dock-btn" :disabled="loading" @click="navigateChapter(prevChapter)">
        <n-icon :component="ChevronBackOutline" size="20" />
      </button>
      <button class="dock-btn" @click="addBookmark">
        <n-icon :component="bookmarkCount ? BookmarkSharp : BookmarkOutline" size="20" />
      </button>
      <n-popover v-model:show="showSettings" trigger="click" placement="top">
        <template #trigger>
          <button class="dock-btn dock-btn--center">
            <n-icon :component="TextOutline" size="20" />
          </button>
        </template>
        <div class="settings-panel">
          <div class="setting-row">
            <span class="setting-label">字号</span>
            <n-select
              v-model:value="settingStore.fontSize"
              :options="FONT_SIZE_OPTIONS.map(f => ({ label: `${f}px`, value: f }))"
              size="small"
              style="width: 100px"
            />
          </div>
          <div class="setting-row">
            <span class="setting-label">行距</span>
            <n-select
              v-model:value="settingStore.lineHeight"
              :options="LINE_HEIGHT_OPTIONS.map(l => ({ label: l.toFixed(1), value: l }))"
              size="small"
              style="width: 100px"
            />
          </div>
          <div class="setting-row">
            <span class="setting-label">主题</span>
            <n-select
              v-model:value="settingStore.readerTheme"
              :options="READER_THEMES.map(t => ({ label: t.label, value: t.value }))"
              size="small"
              style="width: 100px"
            />
          </div>
          <div class="setting-row">
            <span class="setting-label">简繁</span>
            <n-select
              v-model:value="settingStore.charSet"
              :options="CHAR_SET_OPTIONS.map(c => ({ label: c.label, value: c.value }))"
              size="small"
              style="width: 100px"
            />
          </div>
        </div>
      </n-popover>
      <span class="dock-progress">{{ Math.round(scrollProgress * 100) }}%</span>
      <button class="dock-btn" :disabled="loading" @click="navigateChapter(nextChapter)">
        <n-icon :component="ChevronForwardOutline" size="20" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.reader { display: flex; flex-direction: column; height: 100%; position: relative; }

/* ── 顶部栏 ── */
.reader-topbar {
  display: flex; align-items: center; justify-content: space-between;
  padding: 10px 20px; flex-shrink: 0;
  border-bottom: 1px solid rgba(255,255,255,0.04);
}
.topbar-left { display: flex; align-items: center; gap: 12px; min-width: 0; }
.topbar-right { display: flex; align-items: center; gap: 8px; }
.topbar-btn {
  position: relative;
  width: 34px; height: 34px; border-radius: var(--radius-md);
  display: flex; align-items: center; justify-content: center;
  background: transparent; border: none;
  color: var(--text-secondary); cursor: pointer; transition: all 0.15s;
}
.topbar-btn:hover { background: var(--bg-hover); color: var(--text-primary); }
.btn-count {
  position: absolute; top: 2px; right: 2px;
  font-size: 10px; min-width: 14px; height: 14px;
  border-radius: 7px; background: var(--accent); color: #fff;
  display: flex; align-items: center; justify-content: center; padding: 0 3px;
}
.topbar-title {
  font-size: 14px; color: var(--text-secondary); font-weight: 500;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}

/* ── 进度条 ── */
.progress-track { height: 2px; background: rgba(255,255,255,0.04); flex-shrink: 0; }
.progress-fill {
  height: 100%; background: var(--accent);
  transition: width 0.1s linear; border-radius: 0 1px 1px 0;
}

/* ── 正文 ── */
.reader-body { flex: 1; min-height: 0; }
.reader-content {
  height: 100%; overflow-y: auto;
  font-family: 'Georgia', 'PingFang SC', 'Microsoft YaHei', serif;
}
.reader-inner {
  min-height: 100%;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  max-width: 680px;
  margin: 0 auto;
  padding: 48px 48px 64px;
}
.reader-inner::before,
.reader-inner::after {
  content: '';
  margin: auto;
}
.chapter-title {
  font-size: var(--reader-title-size);
  font-weight: var(--reader-title-weight);
  text-align: center;
  margin: 0 0 1.8em;
  opacity: 0.9;
  letter-spacing: var(--tracking-tighter);
}
/* 连续滚动衔接章标题：与首章标题同款，加大上边距做章节分隔 */
.chapter-title--appended {
  margin-top: 72px;
  padding-top: 24px;
  border-top: 1px solid color-mix(in oklab, currentColor 14%, transparent);
}
.reader-para { margin: 0 0 1em; text-indent: 2em; word-break: break-word; }
.reader-error { padding: 80px 0; }

/* ── 章节底部导航 ── */
.chapter-nav {
  display: flex; gap: 12px; justify-content: center;
  padding: 40px 0 0;
}
.nav-chapter-btn {
  display: flex; align-items: center; gap: 6px;
  padding: 10px 24px; border-radius: var(--radius-md);
  background: var(--bg-elevated); border: 1px solid var(--border);
  color: var(--text-secondary); font-size: 14px; cursor: pointer; transition: all 0.15s;
}
.nav-chapter-btn:hover { color: var(--text-primary); border-color: var(--border-hover); }
.nav-chapter-btn--primary {
  background: var(--accent-bg); color: var(--accent); border-color: transparent;
}
.nav-chapter-btn--primary:hover { background: var(--accent); color: #fff; }

/* ── 底部浮动 Dock ── */
.reader-dock {
  display: flex; align-items: center; gap: 4px;
  padding: 8px 16px; flex-shrink: 0;
  border-top: 1px solid rgba(255,255,255,0.04);
}
.dock-btn {
  width: 38px; height: 38px; border-radius: var(--radius-md);
  display: flex; align-items: center; justify-content: center;
  background: transparent; border: none;
  color: var(--text-secondary); cursor: pointer; transition: all 0.15s;
}
.dock-btn:hover:not(:disabled) { background: var(--bg-hover); color: var(--text-primary); }
.dock-btn:disabled { opacity: 0.3; cursor: not-allowed; }
.dock-btn--center {
  background: var(--bg-elevated); border: 1px solid var(--border);
  margin: 0 8px;
}
.dock-progress {
  flex: 1; text-align: center; font-size: 13px;
  color: var(--text-muted); font-variant-numeric: tabular-nums;
}

/* ── 书签列表 ── */
.bookmark-list { max-height: 320px; overflow-y: auto; width: 260px; }
.bookmark-item { padding: 10px; border-radius: var(--radius-sm); cursor: pointer; }
.bookmark-item:hover { background: var(--bg-hover); }
.bookmark-chapter { font-size: 13px; color: var(--text-primary); margin-bottom: 2px; }
.bookmark-excerpt { font-size: 12px; color: var(--text-muted); }
.bookmark-empty { padding: 16px; font-size: 13px; color: var(--text-muted); text-align: center; }

/* ── 章内分页加载 ── */
.reader-loading-more { padding: 20px 0; text-align: center; font-size: 14px; color: var(--text-muted); }

/* ── 设置面板 ── */
.settings-panel { display: flex; flex-direction: column; gap: 12px; padding: 4px; }
.setting-row { display: flex; align-items: center; gap: 12px; }
.setting-label { font-size: 13px; color: var(--text-secondary); min-width: 32px; }

/* 听书高亮：当前朗读段落 */
.reader-para--tts {
  background: var(--accent-bg);
  border-radius: var(--radius-xs);
  color: var(--accent) !important;
}

/* 顶栏听书入口激活态 */
.topbar-btn--active { background: var(--accent-bg); color: var(--accent); }
</style>
