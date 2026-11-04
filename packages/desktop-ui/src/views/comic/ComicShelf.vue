<script setup lang="ts">
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { NEmpty, NButton } from 'naive-ui'
import { useComicBookshelfStore, type ComicBookshelfItem } from '@zplayer/shared/comic'
import ComicCard from '../../components/comic/ComicCard.vue'
import { openComicCardShare } from '@/composables/useSharePoster'
import { getDesktopPlatform } from '@/platform/current'
import { scheduleDataSync } from '@/utils/webdav'

const router = useRouter()
const bookshelfStore = useComicBookshelfStore()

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
      <h1 class="page-title">漫画书架</h1>
      <div class="page-actions">
        <n-button v-if="bookshelfStore.books.length" size="small" @click="clearAll">清空</n-button>
      </div>
    </header>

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
.page { padding: 24px 32px; }
.page-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 20px; }
.page-title { font-family: var(--font-display); font-size: 22px; font-weight: 600; letter-spacing: var(--tracking-tighter); color: var(--text-primary); }
.page-actions { display: flex; gap: 8px; }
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