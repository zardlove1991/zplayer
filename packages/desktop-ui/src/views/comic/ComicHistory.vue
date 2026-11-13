<script setup lang="ts">
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { NEmpty, NPopconfirm, NIcon } from 'naive-ui'
import { BookOutline, PlayOutline, TrashOutline, TimeOutline } from '@vicons/ionicons5'
import { useComicHistoryStore, type ComicHistoryItem } from '@zplayer/shared/comic'
import { scheduleDataSync } from '@/utils/webdav'

defineOptions({ name: 'ComicHistory' })

const router = useRouter()
const historyStore = useComicHistoryStore()

function authorText(item: ComicHistoryItem) {
  return item.authors?.join(' / ') || '未知作者'
}

function continueRead(item: ComicHistoryItem) {
  router.push({
    path: '/comic/reader',
    query: {
      site: item.site,
      bookId: item.bookId,
      chapterId: item.chapterId,
      title: item.title || '',
      authors: authorText(item),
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
      authors: authorText(item),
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

/* redesign：时间分组（今天/昨天/本周/更早），组内保持 store 时间倒序 */
interface HistoryGroup {
  label: string
  items: Array<{ item: ComicHistoryItem; time: string }>
}
const DAY = 86400000
const groups = computed<HistoryGroup[]>(() => {
  const buckets: Record<string, Array<{ item: ComicHistoryItem; time: string }>> = { today: [], yesterday: [], week: [], earlier: [] }
  const startOfDay = new Date(new Date().setHours(0, 0, 0, 0)).getTime()
  for (const h of historyStore.history) {
    const ts = h.updatedAt
    const hhmm = new Date(ts).toTimeString().slice(0, 5)
    let bucket = 'earlier'
    let time = hhmm
    if (ts >= startOfDay) bucket = 'today'
    else if (ts >= startOfDay - DAY) { bucket = 'yesterday'; time = `昨天 ${hhmm}` }
    else if (ts >= startOfDay - 6 * DAY) { bucket = 'week'; time = `周${['日', '一', '二', '三', '四', '五', '六'][new Date(ts).getDay()]} ${hhmm}` }
    buckets[bucket].push({ item: h, time })
  }
  const order: Array<[string, string]> = [['today', '今天'], ['yesterday', '昨天'], ['week', '本周'], ['earlier', '更早']]
  return order.filter(([k]) => buckets[k].length > 0).map(([k, label]) => ({ label, items: buckets[k] }))
})
</script>

<template>
  <div class="page">
    <header class="page-header">
      <div class="header-main">
        <h1 class="page-title">阅读历史</h1>
        <span v-if="historyStore.history.length" class="page-hint">{{ historyStore.history.length }} 条记录 · 保留最近 500 条</span>
      </div>
      <NPopconfirm v-if="historyStore.history.length" @positive-click="clearHistory">
        <template #trigger>
          <button class="rz-danger">
            <NIcon :component="TrashOutline" :size="13" />
            清空
          </button>
        </template>
        确定清空全部阅读历史吗？
      </NPopconfirm>
    </header>

    <NEmpty v-if="!historyStore.history.length" description="暂无阅读历史" class="empty" />
    <template v-else>
      <section v-for="g in groups" :key="g.label" class="history-group">
        <div class="rz-group-label">{{ g.label }}</div>
        <div class="history-rows">
          <div v-for="entry in g.items" :key="entry.item.id" class="rz-row history-row">
            <img v-if="entry.item.coverUrl" :src="entry.item.coverUrl" class="row-cover" @click="openDetail(entry.item)" />
            <div v-else class="row-cover row-cover-fallback" @click="openDetail(entry.item)">
              <NIcon :component="BookOutline" :size="16" />
            </div>
            <div class="row-info" @click="openDetail(entry.item)">
              <div class="row-title">{{ entry.item.title }}</div>
              <div class="row-author">{{ authorText(entry.item) }}</div>
              <div class="row-progress">
                <NIcon :component="TimeOutline" :size="11" class="prog-icon" />
                <span>读到 {{ entry.item.chapterTitle }}</span>
                <span class="prog-sep">·</span>
                <span class="prog-time">{{ entry.time }}</span>
              </div>
            </div>
            <button class="rz-cta row-cta" @click="continueRead(entry.item)">
              <NIcon :component="PlayOutline" :size="12" />
              继续阅读
            </button>
            <NPopconfirm @positive-click="removeHistory(entry.item)">
              <template #trigger>
                <button class="row-delete">
                  <NIcon :component="TrashOutline" :size="14" />
                </button>
              </template>
              <span>删除这条历史？</span>
            </NPopconfirm>
          </div>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.page { padding: 20px 28px 32px; display: flex; flex-direction: column; gap: 8px; height: 100%; overflow-y: auto; }
.page-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 4px; }
.header-main { display: flex; align-items: baseline; gap: 10px; }
.page-title { font-family: var(--font-display); font-size: 21px; font-weight: 700; letter-spacing: var(--tracking-tighter); color: var(--text-primary); margin: 0; }
.page-hint { font-size: 11.5px; color: var(--text-muted); }
.empty { padding: 80px 0; }
.history-group { display: flex; flex-direction: column; gap: 4px; }
.history-rows { display: flex; flex-direction: column; gap: 8px; }
.history-row { min-height: 84px; }
.row-cover {
  width: 46px; height: 64px; object-fit: cover; border-radius: 8px; flex-shrink: 0;
  border: 1px solid var(--border); cursor: pointer;
}
.row-cover-fallback {
  display: flex; align-items: center; justify-content: center;
  background: linear-gradient(160deg, var(--bg-elevated), var(--bg-active));
  color: var(--text-muted);
}
.row-info { flex: 1; min-width: 0; cursor: pointer; }
.row-title { font-size: 14px; font-weight: 700; color: var(--text-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.row-author { font-size: 11.5px; color: var(--text-muted); margin-top: 3px; }
.row-progress { display: flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--text-secondary); margin-top: 5px; }
.prog-icon { color: var(--accent-text); flex-shrink: 0; }
.prog-sep { color: var(--text-muted); }
.prog-time { font-size: 10.5px; color: var(--text-muted); }
.row-cta { flex-shrink: 0; }
.row-delete {
  width: 36px; height: 36px; flex-shrink: 0;
  display: flex; align-items: center; justify-content: center;
  border: none; border-radius: 9px;
  background: rgba(255, 255, 255, 0.04);
  color: var(--text-muted); cursor: pointer;
  transition: background var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}
.row-delete:hover { background: color-mix(in oklab, var(--danger) 14%, transparent); color: var(--danger); }
</style>
