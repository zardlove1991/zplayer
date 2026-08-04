<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NButton, NSelect, NSpin, NEmpty, NPopover, useMessage } from 'naive-ui'
import {
  useNovelBookmarkStore, useNovelSettingStore, READER_THEMES, FONT_SIZE_OPTIONS, LINE_HEIGHT_OPTIONS,
  type BookLookupHint,
} from '@zplayer/shared/novel'
import { useNovelReader } from '../../composables/useNovelReader'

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

// 解构出顶层 ref，模板才能自动解包（reader 是普通对象，不解构则 reader.chapter.title 是 undefined）
const reader = useNovelReader(site, bookId, hint)
const { loading, chapter, content, error, container, openChapter, onScroll, prevChapter, nextChapter, splitParagraphs, originalSite, originalBookId } = reader

const showBookmarks = ref(false)
const paragraphs = computed(() => splitParagraphs(content.value))

// 主题 → CSS 变量（桌面端渲染用，仿 mobile READER_THEMES 调色板）
const THEME_CSS: Record<string, { bg: string, fg: string }> = {
  light: { bg: '#ffffff', fg: '#333333' },
  sepia: { bg: '#f5eddf', fg: '#3a3630' },
  dark: { bg: '#16161a', fg: '#c9c9cf' },
  green: { bg: '#c9e8c9', fg: '#1f3d1f' },
}
const themeCss = computed(() => THEME_CSS[settingStore.readerTheme] || THEME_CSS.dark)

function keyHandler(e: KeyboardEvent) {
  const t = e.target as HTMLElement | null
  if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return
  if (e.key === 'ArrowLeft') prevChapter()
  if (e.key === 'ArrowRight') nextChapter()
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
    chapterId: chapter.value.id,
    chapterTitle: chapter.value.title,
    paragraphIndex: pidx,
    excerpt: paras[pidx]?.slice(0, 20) || '',
  })
  message.success('已加书签')
}

function jumpToBookmark(b: any) {
  router.push({ path: '/novel/reader', query: { site: originalSite, bookId: originalBookId, chapterId: b.chapterId, pidx: b.paragraphIndex } })
  showBookmarks.value = false
}

onMounted(() => {
  window.addEventListener('keydown', keyHandler)
  openChapter(initialChapter).then(() => {
    if (initialPidx < 0) return
    requestAnimationFrame(() => {
      const el = container.value
      const target = el?.querySelector(`[data-pidx="${initialPidx}"]`) as HTMLElement | null
      if (el && target) {
        // reader-content 未设 position:relative，offsetTop 相对 body 不准；用相对视口差量更稳
        const elRect = el.getBoundingClientRect()
        const targetRect = target.getBoundingClientRect()
        el.scrollTop += targetRect.top - elRect.top - el.clientHeight / 3
      }
    })
  })
})
onUnmounted(() => window.removeEventListener('keydown', keyHandler))
</script>

<template>
  <div class="reader">
    <header class="reader-toolbar">
      <div class="reader-tools">
        <n-button size="tiny" @click="prevChapter()">上一章</n-button>
        <n-button size="tiny" @click="nextChapter()">下一章</n-button>
        <n-select v-model:value="settingStore.fontSize" :options="FONT_SIZE_OPTIONS.map(f => ({ label: `${f}px`, value: f }))" size="tiny" class="tool-select" />
        <n-select v-model:value="settingStore.lineHeight" :options="LINE_HEIGHT_OPTIONS.map(l => ({ label: `${l.toFixed(1)}`, value: l }))" size="tiny" class="tool-select" />
        <n-select v-model:value="settingStore.readerTheme" :options="READER_THEMES.map(t => ({ label: t.label, value: t.value }))" size="tiny" class="tool-select" />
        <n-button size="tiny" @click="addBookmark">加书签</n-button>
        <n-popover v-model:show="showBookmarks" trigger="click" placement="bottom">
          <template #trigger>
            <n-button size="tiny">书签（{{ bookmarkStore.bookmarksOfBook(originalSite, originalBookId).length }}）</n-button>
          </template>
          <div class="bookmark-list">
            <div
              v-for="b in bookmarkStore.bookmarksOfBook(originalSite, originalBookId)"
              :key="`${b.chapterId}:${b.paragraphIndex}`"
              class="bookmark-item"
              @click="jumpToBookmark(b)"
            >
              <div class="bookmark-chapter">{{ b.chapterTitle }}</div>
              <div class="bookmark-excerpt">{{ b.excerpt }}…</div>
            </div>
            <div v-if="!bookmarkStore.bookmarksOfBook(originalSite, originalBookId).length" class="bookmark-empty">暂无书签</div>
          </div>
        </n-popover>
      </div>
      <div class="reader-chapter-title">{{ chapter?.title }}</div>
    </header>

    <div class="reader-body">
      <n-spin :show="loading">
        <n-empty v-if="error" :description="error" />
        <div
          ref="container"
          class="reader-content"
          :style="{
            background: themeCss.bg,
            color: themeCss.fg,
            fontSize: `${settingStore.fontSize}px`,
            lineHeight: settingStore.lineHeight,
          }"
          @scroll.passive="onScroll"
        >
          <h1 class="reader-title">{{ chapter?.title }}</h1>
          <p
            v-for="(p, i) in paragraphs"
            :key="i"
            class="reader-para"
            :data-pidx="i"
          >{{ p }}</p>
        </div>
      </n-spin>
    </div>
  </div>
</template>

<style scoped>
.reader { display: flex; flex-direction: column; height: 100%; }
.reader-toolbar {
  display: flex; align-items: center; gap: 12px; padding: 10px 24px;
  border-bottom: 1px solid var(--border); background: var(--bg-surface);
}
.reader-tools { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.tool-select { width: 90px; }
.reader-chapter-title { margin-left: auto; font-size: 13px; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.reader-body { flex: 1; min-height: 0; }
.reader-content {
  height: 100%; overflow-y: auto; padding: 40px 15%;
  font-family: 'Georgia', 'PingFang SC', 'Microsoft YaHei', serif;
}
.reader-title { font-size: 1.4em; text-align: center; margin-bottom: 1.2em; }
.reader-para { margin: 0 0 1em; text-indent: 2em; }
.bookmark-list { max-height: 300px; overflow-y: auto; width: 260px; }
.bookmark-item { padding: 8px; border-radius: 6px; cursor: pointer; }
.bookmark-item:hover { background: var(--bg-hover); }
.bookmark-chapter { font-size: 13px; color: var(--text-primary); }
.bookmark-excerpt { font-size: 12px; color: var(--text-muted); }
.bookmark-empty { padding: 12px; font-size: 12px; color: var(--text-muted); }
</style>
