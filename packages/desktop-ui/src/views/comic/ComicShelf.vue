<script setup lang="ts">
import { ref, computed } from 'vue'
import { useRouter } from 'vue-router'
import { NEmpty, NButton, NPopconfirm, NIcon } from 'naive-ui'
import { BookOutline } from '@vicons/ionicons5'
import { useComicBookshelfStore, useComicHistoryStore, type ComicBookshelfItem } from '@zplayer/shared/comic'
import ComicCard from '../../components/comic/ComicCard.vue'
import { openComicCardShare } from '@/composables/useSharePoster'
import { getDesktopPlatform } from '@/platform/current'
import { scheduleDataSync } from '@/utils/webdav'

const router = useRouter()
const bookshelfStore = useComicBookshelfStore()
const historyStore = useComicHistoryStore()

/* redesign：继续阅读 hero = 最近一条漫画阅读历史（无历史时整块隐藏） */
const continueHero = computed(() => historyStore.history[0] || null)
function heroTime(ts: number) {
  const startOfDay = new Date(new Date().setHours(0, 0, 0, 0)).getTime()
  const DAY = 86400000
  const hhmm = new Date(ts).toTimeString().slice(0, 5)
  if (ts >= startOfDay) return `今天 ${hhmm}`
  if (ts >= startOfDay - DAY) return `昨天 ${hhmm}`
  return new Date(ts).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}
function heroContinue() {
  const h = continueHero.value
  if (!h) return
  router.push({
    path: '/comic/reader',
    query: {
      site: h.site,
      bookId: h.bookId,
      chapterId: h.chapterId,
      title: h.title || '',
      authors: h.authors?.join(' / ') || '',
    },
  })
}

// ── 卡片悬浮分享（desktop 专属）：拉章节目录 → 海报，手机扫码选话看图 ──
const canShare = getDesktopPlatform().capabilities.legacyServices
const sharingComicKey = ref('')
function shareComic(item: ComicBookshelfItem, key: string) {
  if (sharingComicKey.value) return
  sharingComicKey.value = key
  void openComicCardShare(item).finally(() => { sharingComicKey.value = '' })
}

function openBook(item: ComicBookshelfItem) {
  router.push({
    path: '/comic/detail',
    query: {
      site: item.site,
      bookId: item.bookId,
      title: item.title || '',
      authors: item.authors?.join(' / ') || '',
    },
  })
}

function removeBook(item: ComicBookshelfItem) {
  bookshelfStore.removeBook(item.site, item.bookId)
  scheduleDataSync()
}

function clearAll() {
  bookshelfStore.clearAll()
  scheduleDataSync()
}
</script>

<template>
  <div class="page">
    <header class="page-header">
      <div class="header-main">
        <h1 class="page-title">漫画书架</h1>
        <span v-if="bookshelfStore.books.length" class="page-hint">共 {{ bookshelfStore.books.length }} 部</span>
      </div>
      <div class="page-actions">
        <NPopconfirm v-if="bookshelfStore.books.length" @positive-click="clearAll">
          <template #trigger>
            <n-button size="small" type="error" ghost>清空</n-button>
          </template>
          确定清空漫画书架吗？
        </NPopconfirm>
      </div>
    </header>

    <div v-if="continueHero" class="rz-hero shelf-hero">
      <img v-if="continueHero.coverUrl" :src="continueHero.coverUrl" class="hero-cover" />
      <div v-else class="hero-cover hero-cover-fallback"><NIcon :component="BookOutline" :size="16" /></div>
      <div class="hero-info">
        <div class="hero-eyebrow">继续阅读</div>
        <div class="hero-title">{{ continueHero.title }}</div>
        <div class="hero-progress">读到 {{ continueHero.chapterTitle }} · {{ heroTime(continueHero.updatedAt) }}</div>
      </div>
      <button class="rz-cta" @click="heroContinue">继续阅读</button>
    </div>

    <n-empty v-if="!bookshelfStore.books.length" description="书架空空如也，去漫画库发现好漫画" class="empty" />
    <div v-else class="shelf-grid">
      <div v-for="b in bookshelfStore.books" :key="b.id" class="shelf-item" @click="openBook(b)">
        <ComicCard :cover-url="b.coverUrl" :title="b.title" :authors="b.authors" :last-chapter="b.lastChapter" />
        <button
          v-if="canShare"
          class="comic-share"
          title="分享漫画，手机扫码选话阅读"
          :disabled="sharingComicKey === `${b.site}:${b.bookId}`"
          @click.stop="shareComic(b, `${b.site}:${b.bookId}`)"
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="#fff"><path d="M18 16.08c-.76 0-1.44.3-1.96.77L8.91 12.7c.05-.23.09-.46.09-.7s-.04-.47-.09-.7l7.05-4.11c.54.5 1.25.81 2.04.81 1.66 0 3-1.34 3-3s-1.34-3-3-3-3 1.34-3 3c0 .24.04.47.09.7L8.04 9.81C7.5 9.31 6.79 9 6 9c-1.66 0-3 1.34-3 3s1.34 3 3 3c.79 0 1.5-.31 2.04-.81l7.12 4.16c-.05.21-.08.43-.08.65 0 1.61 1.31 2.92 2.92 2.92 1.61 0 2.92-1.31 2.92-2.92s-1.31-2.92-2.92-2.92z"/></svg>
        </button>
        <button class="shelf-remove" title="移出书架" @click.stop="removeBook(b)">×</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.page { padding: 24px 32px; display: flex; flex-direction: column; gap: 16px; height: 100%; overflow-y: auto; }
.page-header { display: flex; align-items: center; justify-content: space-between; }
.header-main { display: flex; align-items: baseline; gap: 10px; }
.page-title { font-family: var(--font-display); font-size: 21px; font-weight: 700; letter-spacing: var(--tracking-tighter); color: var(--text-primary); margin: 0; }
.page-hint { font-size: 11.5px; color: var(--text-muted); }
.page-actions { display: flex; gap: 8px; }
.shelf-hero { margin-bottom: 8px; }
.hero-cover { width: 54px; height: 74px; object-fit: cover; border-radius: 8px; border: 1px solid var(--border); flex-shrink: 0; }
.hero-cover-fallback { display: flex; align-items: center; justify-content: center; background: linear-gradient(160deg, var(--bg-elevated), var(--bg-active)); color: var(--text-muted); }
.hero-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
.hero-eyebrow { font-size: 10.5px; letter-spacing: 1.5px; color: var(--accent-text); }
.hero-title { font-size: 15.5px; font-weight: 700; color: var(--text-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hero-progress { font-size: 11.5px; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.empty { padding: 80px 0; }
.shelf-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 18px; }
.shelf-item { position: relative; cursor: pointer; }
.shelf-remove {
  position: absolute; top: -6px; right: -6px; z-index: 1;
  width: 22px; height: 22px; border-radius: 50%;
  background: var(--danger, #e5484d); color: #fff; font-size: 14px; line-height: 1;
  display: flex; align-items: center; justify-content: center; cursor: pointer;
  border: none;
}
/* 悬浮分享入口（desktop 专属 canShare 才渲染）：与移除角标同族，排其左侧 */
.comic-share {
  position: absolute; top: -6px; right: 20px; z-index: 1;
  width: 22px; height: 22px; border-radius: 50%;
  background: var(--accent, #5b8cff); color: #fff;
  display: flex; align-items: center; justify-content: center; cursor: pointer;
  border: none;
}
.comic-share:disabled { opacity: 0.6; cursor: default; }
</style>