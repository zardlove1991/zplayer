<script setup lang="ts">
import { useRouter } from 'vue-router'
import { NEmpty, NButton } from 'naive-ui'
import { useComicBookshelfStore, type ComicBookshelfItem } from '@zplayer/shared/comic'
import ComicCard from '../../components/comic/ComicCard.vue'
import { scheduleDataSync } from '@/utils/webdav'

const router = useRouter()
const bookshelfStore = useComicBookshelfStore()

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
</style>