<script setup lang="ts">
import { useRouter } from 'vue-router'
import { NEmpty, NButton, NPopconfirm } from 'naive-ui'
import { useComicHistoryStore, type ComicHistoryItem } from '@zplayer/shared/comic'
import { scheduleDataSync } from '@/utils/webdav'

const router = useRouter()
const historyStore = useComicHistoryStore()

function continueRead(item: ComicHistoryItem) {
  router.push({
    path: '/comic/reader',
    query: {
      site: item.site,
      bookId: item.bookId,
      chapterId: item.chapterId,
      title: item.title || '',
      authors: item.authors?.join(' / ') || '',
    },
  })
}

function openDetail(item: ComicHistoryItem) {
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

function clearHistory() {
  historyStore.clearHistory()
  scheduleDataSync()
}

function removeHistory(item: ComicHistoryItem) {
  historyStore.removeHistory(item.site, item.bookId)
  scheduleDataSync()
}
</script>

<template>
  <div class="page">
    <header class="page-header">
      <h1 class="page-title">阅读历史</h1>
      <n-button v-if="historyStore.history.length" size="small" @click="clearHistory">清空</n-button>
    </header>

    <n-empty v-if="!historyStore.history.length" description="暂无阅读历史" class="empty" />
    <div v-else class="history-list">
      <div v-for="h in historyStore.history" :key="h.id" class="history-item">
        <img v-if="h.coverUrl" :src="h.coverUrl" class="history-cover" />
        <div class="history-info" @click="openDetail(h)">
          <div class="history-title">{{ h.title }}</div>
          <div class="history-author">{{ h.authors?.join(' / ') || '未知作者' }}</div>
          <div class="history-chapter">读到：{{ h.chapterTitle }}</div>
        </div>
        <div class="history-actions">
          <n-button size="small" type="primary" @click="continueRead(h)">继续阅读</n-button>
          <n-popconfirm @positive-click="removeHistory(h)">
            <template #trigger>
              <n-button size="small">删除</n-button>
            </template>
            删除这条历史？
          </n-popconfirm>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.page { padding: 24px 32px; }
.page-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 20px; }
.page-title { font-family: var(--font-display); font-size: 22px; font-weight: 600; letter-spacing: var(--tracking-tighter); color: var(--text-primary); }
.empty { padding: 80px 0; }
.history-list { display: flex; flex-direction: column; gap: 12px; }
.history-item {
  display: flex; gap: 14px; align-items: center; padding: 12px;
  background: var(--bg-elevated); border: 1px solid var(--border); border-radius: var(--radius-md);
}
.history-cover { width: 48px; height: 72px; object-fit: cover; border-radius: var(--radius-sm); flex-shrink: 0; }
.history-info { flex: 1; min-width: 0; cursor: pointer; }
.history-title { font-size: 15px; font-weight: 600; color: var(--text-primary); }
.history-author { font-size: 13px; color: var(--text-muted); }
.history-chapter { font-size: 13px; color: var(--text-secondary); margin-top: 2px; }
.history-actions { display: flex; gap: 8px; flex-shrink: 0; }
</style>