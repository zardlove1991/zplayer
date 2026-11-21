<script setup lang="ts">
// 小说书架 + 阅读历史合并页（2026-11-21 按设计稿 novel-library.html 家族语言还原：
// eyebrow 大标题 + 计数 pill、下划线双 tab（我的书架/阅读历史）+ ?tab= 深链、
// 书架 stats 行（藏书/在读/未开始/已读完）+ 继续阅读 hero（accent 渐变 + SVG ring）+
// 工具条（筛选/排序/网格列表切换/批量管理）+ 藏书卡墙（网格/列表双视图）+
// 历史 stats 行 + 时间线两分组（本周/更早）+ 行卡（进度/继续阅读/删除）。
// 设计稿：OpenDesign 9b24961a novel-library.html（token 映射到主题变量，跟随主题）。
// 诚实数据红线——设计稿与真实数据的偏差，均有依据：
// 1) tabs-note 设计稿写「仅存本机」→ novel-bookshelf/novel-history 都是 sync 域，改「进度云同步」；
// 2) 历史保留上限设计稿写 500 → 真实 MAX_HISTORY=200，import 真实值展示；
// 3) 设计稿 b-author「author · cat」分类字段真实数据没有 → 只显示 author；
// 4) hero/卡片/历史行进度 pct 在 totalChapters 未知时显示 '—'，不编造百分比。
import { ref, computed, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NButton, NEmpty, NIcon, NInput, NModal, NPopconfirm, useDialog, useMessage } from 'naive-ui'
import {
  AddOutline,
  BookOutline,
  CheckmarkOutline,
  CheckboxOutline,
  ChevronDownOutline,
  DocumentTextOutline,
  GridOutline,
  LibraryOutline,
  ListOutline,
  PlayOutline,
  SearchOutline,
  TimeOutline,
  TrashOutline,
} from '@vicons/ionicons5'
import {
  useNovelBookshelfStore,
  useNovelSourceStore,
  useNovelExportStore,
  useNovelHistoryStore,
  parseImportRules,
  syncCustomRuleAdapters,
  novelFormatRecordTime,
  NOVEL_EXPORT_KIND_LABELS,
  NOVEL_EXPORT_FORMAT_LABELS,
  formatNovelExportBytes,
  importLocalNovelFromPicker,
  deleteLocalNovelBook,
  LOCAL_NOVEL_SITE,
  MAX_HISTORY,
} from '@zplayer/shared/novel'
import type { BookshelfItem, NovelExportRecord, NovelHistoryItem } from '@zplayer/shared/novel'
import { scheduleDataSync } from '@/utils/webdav'

defineOptions({ name: 'NovelShelf' })

const router = useRouter()
const route = useRoute()
const message = useMessage()
const dialog = useDialog()
const bookshelfStore = useNovelBookshelfStore()
const sourceStore = useNovelSourceStore()
const exportStore = useNovelExportStore()
const historyStore = useNovelHistoryStore()

/* ─── tab：?tab= 深链（Library.vue 同款；KeepAlive 活着时深链再进也要切） ─── */
type ShelfTab = 'shelf' | 'history'
const shelfEl = ref<HTMLElement | null>(null)
const activeTab = ref<ShelfTab>(route.query.tab === 'history' ? 'history' : 'shelf')
watch(() => route.query.tab, (t) => {
  if (t === 'history') activeTab.value = 'history'
}, { immediate: true })

function switchTab(tab: ShelfTab) {
  activeTab.value = tab
  // 深链 query 不残留（切回书架时清掉，避免下次进页又被带进历史 tab）
  if (route.query.tab && tab === 'shelf') {
    void router.replace({ path: '/novel/shelf' })
  }
  // 切 tab 清空筛选词（两面板共用一个 query，防互相干扰）+ 回顶（设计稿 setTab 语义）
  query.value = ''
  shelfEl.value?.scrollTo({ top: 0 })
}

const activeCount = computed(() =>
  activeTab.value === 'shelf' ? bookshelfStore.books.length : historyStore.history.length,
)

/** 页头副标题随 tab 切换（设计稿 setTab 语义）；历史文案诚实化——sync 域不写「仅保存在此设备」 */
const pageSub = computed(() =>
  activeTab.value === 'shelf'
    ? '继续未读完的故事，或添加新的 TXT 开始阅读'
    : '按时间回顾读过的章节，进度跨设备同步',
)

/* ─── 书架：合并视图模型（书架条目 + 阅读历史进度） ─── */
interface ShelfRow {
  book: BookshelfItem
  hist: NovelHistoryItem | null
  /** 全书进度百分比；totalChapters 未知时为 null（不编造） */
  pct: number | null
  status: 'new' | 'reading' | 'done'
  chapterText: string
  when: string
}

const bookRows = computed<ShelfRow[]>(() =>
  bookshelfStore.books.map((book) => {
    const hist = historyStore.history.find(h => h.id === book.id) || null
    // 末章按 100% 计（打开末章即视为读完）——totalChapters 是阅读时刻快照，粗粒度近似
    const pct = hist && hist.totalChapters > 0
      ? Math.min(100, Math.round(((hist.chapterIndex + 1) / hist.totalChapters) * 100))
      : null
    const status: ShelfRow['status'] = !hist ? 'new' : (pct !== null && pct >= 100) ? 'done' : 'reading'
    return {
      book,
      hist,
      pct,
      status,
      chapterText: hist ? hist.chapterTitle : (book.latestChapter || '尚未开始阅读'),
      when: hist ? novelFormatRecordTime(hist.updatedAt) : '—',
    }
  }),
)

const STATUS_LABEL: Record<ShelfRow['status'], string> = { new: '未开始', reading: '在读', done: '已读完' }

const stats = computed(() => {
  const rows = bookRows.value
  return {
    total: rows.length,
    reading: rows.filter(r => r.status === 'reading').length,
    fresh: rows.filter(r => r.status === 'new').length,
    done: rows.filter(r => r.status === 'done').length,
  }
})

/** 继续阅读 hero：最近在读的书架书优先，否则书架第一本（未开始态）；书架空 → hero 空态。 */
const heroRow = computed<ShelfRow | null>(() => {
  const reading = bookRows.value
    .filter(r => r.status === 'reading')
    .sort((a, b) => (b.hist?.updatedAt ?? 0) - (a.hist?.updatedAt ?? 0))
  return reading[0] ?? bookRows.value[0] ?? null
})

const RING_C = (2 * Math.PI * 22).toFixed(1)
const heroRing = computed(() => {
  const r = heroRow.value
  const pct = r?.pct ?? 0
  return {
    offset: (2 * Math.PI * 22 * (1 - pct / 100)).toFixed(1),
    label: r ? (r.pct !== null ? `${r.pct}%` : '—') : '',
  }
})

/* ─── 书架工具条：筛选（与历史面板共用一个词，设计稿三输入同词）/ 排序 / 视图 ─── */
const query = ref('')
const bookSort = ref<'recent' | 'title' | 'progress'>('recent')
const listMode = ref(false)

const visibleBooks = computed<ShelfRow[]>(() => {
  const q = query.value.trim().toLowerCase()
  let list = bookRows.value.filter(r =>
    !q || r.book.title.toLowerCase().includes(q) || (r.book.author || '').toLowerCase().includes(q),
  )
  if (bookSort.value === 'title') {
    list = [...list].sort((a, b) => a.book.title.localeCompare(b.book.title, 'zh'))
  }
  else if (bookSort.value === 'progress') {
    // 按进度降序，未知进度垫底
    list = [...list].sort((a, b) => (b.pct ?? -1) - (a.pct ?? -1))
  }
  else {
    // 最近阅读：读过按历史时间，没读过的按上架时间（store 本身最新在前，但排序键要显式）
    list = [...list].sort((a, b) =>
      (b.hist?.updatedAt ?? b.book.addedAt) - (a.hist?.updatedAt ?? a.book.addedAt),
    )
  }
  return list
})

/* ─── 批量管理 ─── */
const batch = ref(false)
const picked = ref(new Set<string>())

function toggleBatch() {
  batch.value = !batch.value
  if (!batch.value) picked.value = new Set()
}

function togglePick(row: ShelfRow) {
  if (!batch.value) {
    // 非管理态点选圈 = 直接进入管理态并选中（设计稿 hover 可见 pick 圈的自然延伸）
    batch.value = true
    picked.value = new Set([row.book.id])
    return
  }
  const next = new Set(picked.value)
  if (next.has(row.book.id)) next.delete(row.book.id)
  else next.add(row.book.id)
  picked.value = next
}

function pickAllVisible() {
  picked.value = new Set(visibleBooks.value.map(r => r.book.id))
}

function confirmBatchRemove() {
  const n = picked.value.size
  if (!n) return
  const rows = bookRows.value.filter(r => picked.value.has(r.book.id))
  const localCount = rows.filter(r => r.book.site === LOCAL_NOVEL_SITE).length
  dialog.warning({
    title: '移出书架',
    content: localCount
      ? `确定移出选中的 ${n} 本吗？其中 ${localCount} 本是本地导入书，文本文件将一并删除且不可恢复`
      : `确定把选中的 ${n} 本移出书架吗？（不影响书籍详情与阅读历史）`,
    positiveText: '移出',
    negativeText: '取消',
    onPositiveClick: () => {
      for (const r of rows) {
        if (r.book.site === LOCAL_NOVEL_SITE) deleteLocalNovelBook(r.book.site, r.book.bookId)
        bookshelfStore.removeBook(r.book.site, r.book.bookId)
      }
      scheduleDataSync()
      message.success(`已移出 ${n} 本`)
      batch.value = false
      picked.value = new Set()
    },
  })
}

/* ─── 阅读历史 ─── */
const histSort = ref<'recent' | 'title'>('recent')

const visibleRecords = computed<NovelHistoryItem[]>(() => {
  const q = query.value.trim().toLowerCase()
  let list = historyStore.history.filter(r =>
    !q
    || r.title.toLowerCase().includes(q)
    || (r.author || '').toLowerCase().includes(q)
    || r.chapterTitle.toLowerCase().includes(q),
  )
  if (histSort.value === 'title') {
    list = [...list].sort((a, b) => a.title.localeCompare(b.title, 'zh'))
  }
  return list
})

/** 本自然周周一 0 点（本周/更早分组与 stats 共用边界）。 */
function weekStartOf(): number {
  const startOfDay = new Date(new Date().setHours(0, 0, 0, 0)).getTime()
  const dow = (new Date().getDay() + 6) % 7 // 周一 = 0
  return startOfDay - dow * DAY
}

/** 时间线两分组（设计稿 GROUPS 语义）：本周 = 本自然周周一 0 点以来（含今天/昨天）。 */
const DAY = 86400000
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
interface HistGroup {
  key: 'week' | 'older'
  label: string
  items: Array<{ item: NovelHistoryItem, pct: number | null, when: string }>
}

const histGroups = computed<HistGroup[]>(() => {
  const weekStart = weekStartOf()
  const buckets: Record<HistGroup['key'], HistGroup['items']> = { week: [], older: [] }
  for (const h of visibleRecords.value) {
    const d = new Date(h.updatedAt)
    const hhmm = d.toTimeString().slice(0, 5)
    const pct = h.totalChapters > 0
      ? Math.min(100, Math.round(((h.chapterIndex + 1) / h.totalChapters) * 100))
      : null
    if (h.updatedAt >= weekStart) {
      buckets.week.push({ item: h, pct, when: `${WEEKDAYS[d.getDay()]} ${hhmm}` })
    }
    else {
      // 更早：M/D HH:MM（不丢日期）
      buckets.older.push({ item: h, pct, when: `${d.getMonth() + 1}/${d.getDate()} ${hhmm}` })
    }
  }
  return ([
    { key: 'week', label: '本周' },
    { key: 'older', label: '更早' },
  ] as Array<{ key: HistGroup['key'], label: string }>)
    .filter(g => buckets[g.key].length > 0)
    .map(g => ({ key: g.key, label: g.label, items: buckets[g.key] }))
})

const histStats = computed(() => {
  // 统计口径用全量记录（visibleRecords 受筛选词影响，不能当分母）
  const week = historyStore.history.filter(h => h.updatedAt >= weekStartOf()).length
  const all = historyStore.history.length
  return { all, week, older: all - week }
})

const histStatsWeek = computed(() => histStats.value.week)

/* ─── 动作 ─── */
function openBook(book: BookshelfItem) {
  router.push({ path: '/novel/detail', query: { site: book.site, bookId: book.bookId, title: book.title || '', author: book.author || '' } })
}

function continueRead(row: ShelfRow) {
  if (!row.hist) {
    openBook(row.book)
    return
  }
  router.push({ path: '/novel/reader', query: { site: row.book.site, bookId: row.book.bookId, chapterId: row.hist.chapterId, title: row.book.title || '', author: row.book.author || '' } })
}

function continueReadItem(item: NovelHistoryItem) {
  router.push({ path: '/novel/reader', query: { site: item.site, bookId: item.bookId, chapterId: item.chapterId, title: item.title || '', author: item.author || '' } })
}

function openDetail(item: NovelHistoryItem) {
  router.push({ path: '/novel/detail', query: { site: item.site, bookId: item.bookId, title: item.title || '', author: item.author || '' } })
}

function removeHistoryRow(item: NovelHistoryItem) {
  historyStore.removeHistory(item.site, item.bookId)
  scheduleDataSync()
}

function confirmClearHistory() {
  const n = historyStore.history.length
  if (!n) return
  dialog.warning({
    title: '清空阅读历史',
    content: `确定清空全部 ${n} 条阅读历史吗？`,
    positiveText: '清空',
    negativeText: '取消',
    onPositiveClick: () => {
      historyStore.clearHistory()
      scheduleDataSync()
      message.success('已清空阅读历史')
    },
  })
}

/* ─── 导入 TXT / 规则导入导出 / 导出记录（自旧版书架页原样迁移） ─── */
const showImport = ref(false)
const showExport = ref(false)
const importText = ref('')
const importingLocal = ref(false)

async function importLocalTxt() {
  if (importingLocal.value) return
  importingLocal.value = true
  try {
    const res = await importLocalNovelFromPicker()
    if (res.status === 'canceled') {
      if (res.error) message.warning(res.error)
      return
    }
    if (res.status === 'duplicate') {
      message.info(`《${res.meta!.title}》已在书架（相同内容不重复导入）`)
      return
    }
    message.success(`已导入《${res.meta!.title}》共 ${res.meta!.chapters.length} 章`)
    scheduleDataSync()
  }
  finally {
    importingLocal.value = false
  }
}

function exportRules() {
  const text = sourceStore.exportRules()
  navigator.clipboard.writeText(text).then(() => {
    message.success('规则已复制到剪贴板')
  })
}

function copyExportPath(record: NovelExportRecord) {
  if (!record.savedPath) {
    message.warning('该记录没有保存路径')
    return
  }
  navigator.clipboard.writeText(record.savedPath).then(() => {
    message.success('路径已复制到剪贴板')
  })
}

function removeExport(record: NovelExportRecord) {
  exportStore.removeRecord(record.id)
}

function clearExports() {
  if (!exportStore.count) return
  dialog.warning({
    title: '清空导出记录',
    content: `确定删除全部 ${exportStore.count} 条导出记录吗？（不会删除已导出的文件）`,
    positiveText: '清空',
    negativeText: '取消',
    onPositiveClick: () => {
      exportStore.clearRecords()
      message.success('已清空导出记录')
    },
  })
}

function doImport() {
  try {
    const rules = parseImportRules(importText.value)
    const n = sourceStore.importRules(JSON.stringify(rules))
    if (n > 0) {
      syncCustomRuleAdapters()
      message.success(`导入 ${n} 条规则`)
    }
    else {
      message.warning('无新规则（已存在或格式不符）')
    }
    scheduleDataSync()
  }
  catch {
    message.error('JSON 解析失败')
  }
  showImport.value = false
  importText.value = ''
}
</script>

<template>
  <div ref="shelfEl" class="shelf">
    <div class="shelf-inner">
      <header class="page-head">
        <div>
          <p class="eyebrow">小说 · 我的收藏</p>
          <h1>我的小说 <span class="count num">{{ activeCount }}</span></h1>
          <p class="sub">{{ pageSub }}</p>
        </div>
        <div class="head-actions">
          <template v-if="activeTab === 'shelf'">
            <button class="btn btn-ghost" @click="showExport = true">导出记录</button>
            <button class="btn btn-ghost" @click="exportRules">导出规则</button>
            <button class="btn btn-ghost" @click="showImport = true">导入规则</button>
            <button class="btn btn-primary" :disabled="importingLocal" @click="importLocalTxt">
              <NIcon :component="AddOutline" :size="15" />
              <span>{{ importingLocal ? '导入中…' : '导入 TXT' }}</span>
            </button>
          </template>
          <button
            v-else-if="historyStore.history.length"
            class="btn btn-danger-ghost"
            @click="confirmClearHistory"
          >
            <NIcon :component="TrashOutline" :size="15" />
            <span>清空</span>
          </button>
        </div>
      </header>

      <nav class="tabs">
        <div class="tabs-main">
          <button class="tab" :class="{ 'is-on': activeTab === 'shelf' }" @click="switchTab('shelf')">
            <NIcon :component="LibraryOutline" :size="15" />
            我的书架 <span class="n num">{{ bookshelfStore.books.length }}</span>
          </button>
          <button class="tab" :class="{ 'is-on': activeTab === 'history' }" @click="switchTab('history')">
            <NIcon :component="TimeOutline" :size="15" />
            阅读历史 <span class="n num">{{ historyStore.history.length }}</span>
          </button>
        </div>
        <span class="tabs-note"><span class="dot"></span>随阅读自动记录 · 进度云同步</span>
      </nav>

      <!-- ============ 书架面板 ============ -->
      <template v-if="activeTab === 'shelf'">
        <div class="stats">
          <div class="stat"><span class="v num">{{ stats.total }}</span><span class="k">藏书</span></div>
          <div class="stat is-live"><span class="v num is-accent">{{ stats.reading }}</span><span class="k">在读</span></div>
          <div class="stat"><span class="v num">{{ stats.fresh }}</span><span class="k">未开始</span></div>
          <div class="stat"><span class="v num">{{ stats.done }}</span><span class="k">已读完</span></div>
        </div>

        <section class="hero" :class="{ 'is-empty': !heroRow }">
          <template v-if="heroRow">
            <div class="hero-cover">
              <img v-if="heroRow.book.coverUrl" :src="heroRow.book.coverUrl" :alt="`《${heroRow.book.title}》封面`" />
              <div v-else class="hero-cover-fallback"><NIcon :component="BookOutline" :size="26" /></div>
            </div>
            <div class="hero-body">
              <p class="hero-eyebrow"><span class="live-dot"></span>继续阅读</p>
              <h2>{{ heroRow.book.title }}</h2>
              <p class="hero-sub">{{ heroRow.book.author || '未知作者' }}</p>
              <div class="hero-meta">
                <span class="chap">{{ heroRow.chapterText }}</span>
                <span class="dot"></span>
                <span class="when num">{{ heroRow.status === 'new' ? '尚未开始' : heroRow.when }}</span>
              </div>
              <div class="hero-bar"><span :style="{ width: `${heroRow.pct ?? 0}%` }"></span></div>
            </div>
            <div class="hero-right">
              <div class="dial" :aria-label="`阅读进度 ${heroRing.label}`">
                <svg viewBox="0 0 54 54" width="54" height="54">
                  <circle class="track" cx="27" cy="27" r="22" />
                  <circle
                    class="ind"
                    cx="27" cy="27" r="22"
                    :stroke-dasharray="RING_C"
                    :stroke-dashoffset="heroRing.offset"
                  />
                </svg>
                <span class="pct num">{{ heroRing.label }}</span>
              </div>
              <button class="hero-btn" @click="continueRead(heroRow)">
                <NIcon :component="PlayOutline" :size="14" />
                <span>{{ heroRow.hist ? '继续阅读' : '开始阅读' }}</span>
              </button>
            </div>
          </template>
          <div v-else class="hero-empty">
            <span class="hero-empty-ic"><NIcon :component="BookOutline" :size="24" /></span>
            <div>
              <p class="hero-eyebrow">继续阅读</p>
              <h2>书架还是空的</h2>
              <p class="hero-sub">导入一本 TXT，开始你的阅读</p>
            </div>
            <button class="hero-btn" @click="importLocalTxt">
              <NIcon :component="AddOutline" :size="14" />
              导入 TXT
            </button>
          </div>
        </section>

        <template v-if="bookshelfStore.books.length">
          <div class="lib-head">
            <h2>我的藏书</h2>
            <span class="lib-n num">{{ visibleBooks.length }} 本</span>
            <div class="tools">
              <div class="tool-search">
                <NIcon :component="SearchOutline" :size="14" class="tool-search-ic" />
                <input v-model="query" type="search" placeholder="筛选藏书…" aria-label="筛选藏书" autocomplete="off">
              </div>
              <span class="select-wrap">
                <select v-model="bookSort" aria-label="排序方式">
                  <option value="recent">最近阅读</option>
                  <option value="title">按书名</option>
                  <option value="progress">按进度</option>
                </select>
                <NIcon :component="ChevronDownOutline" :size="13" class="sel-chev" />
              </span>
              <div class="seg" role="group" aria-label="视图切换">
                <button :class="{ 'is-on': !listMode }" title="网格视图" aria-label="网格视图" @click="listMode = false">
                  <NIcon :component="GridOutline" :size="14" />
                </button>
                <button :class="{ 'is-on': listMode }" title="列表视图" aria-label="列表视图" @click="listMode = true">
                  <NIcon :component="ListOutline" :size="14" />
                </button>
              </div>
              <button class="btn btn-ghost btn-manage" @click="toggleBatch">
                <NIcon :component="CheckboxOutline" :size="14" />
                <span>{{ batch ? '完成' : '管理' }}</span>
              </button>
            </div>
          </div>

          <section class="grid" :class="{ 'is-list': listMode, 'is-batch': batch }" aria-label="藏书列表">
            <article v-for="r in visibleBooks" :key="r.book.id" class="b-card" @click="openBook(r.book)">
              <div class="b-poster">
                <img v-if="r.book.coverUrl" :src="r.book.coverUrl" :alt="`${r.book.title} 封面`" loading="lazy" decoding="async" />
                <div v-else class="b-poster-fallback"><NIcon :component="BookOutline" :size="22" /></div>
                <span class="b-tag" :class="`is-${r.status}`">{{ STATUS_LABEL[r.status] }}</span>
                <button
                  class="b-pick"
                  :class="{ 'is-on': picked.has(r.book.id) }"
                  type="button"
                  role="checkbox"
                  :aria-checked="picked.has(r.book.id)"
                  :aria-label="`选择 ${r.book.title}`"
                  @click.stop="togglePick(r)"
                >
                  <NIcon :component="CheckmarkOutline" :size="11" />
                </button>
                <button class="b-play" type="button" @click.stop="continueRead(r)">
                  <NIcon :component="PlayOutline" :size="11" />
                  <span>{{ r.hist ? '继续阅读' : '开始阅读' }}</span>
                </button>
                <span v-if="r.pct" class="b-prog"><span :style="{ width: `${r.pct}%` }"></span></span>
              </div>
              <div class="b-info">
                <h3 class="b-title" :title="r.book.title">{{ r.book.title }}</h3>
                <p class="b-author">{{ r.book.author || '未知作者' }}</p>
                <p class="b-chapter">{{ r.chapterText }}</p>
                <div class="b-foot">
                  <template v-if="r.hist">
                    <span>读到 {{ r.when }}</span>
                    <span v-if="r.pct !== null" class="pct num">{{ r.pct }}%</span>
                  </template>
                  <span v-else class="pct">未开始</span>
                  <span v-if="r.pct" class="b-prog-line"><span :style="{ width: `${r.pct}%` }"></span></span>
                </div>
              </div>
            </article>
            <button
              v-if="visibleBooks.length && !query.trim()"
              class="b-add"
              type="button"
              aria-label="添加书籍"
              @click="importLocalTxt"
            >
              <span class="b-add-ic"><NIcon :component="AddOutline" :size="20" /></span>
              <b>添加书籍</b>
              <small>导入本地 TXT 文件</small>
            </button>
          </section>
          <div v-if="!visibleBooks.length" class="empty-list">
            <div class="mark"><NIcon :component="SearchOutline" :size="20" /></div>
            <h3>没有匹配的藏书</h3>
            <p>试试其他书名或作者关键词。</p>
          </div>
        </template>
      </template>

      <!-- ============ 历史面板 ============ -->
      <template v-else>
        <div class="stats">
          <div class="stat"><span class="v num">{{ histStats.all }}</span><span class="k">全部记录</span></div>
          <div class="stat"><span class="v num is-accent">{{ histStatsWeek }}</span><span class="k">本周</span></div>
          <div class="stat"><span class="v num">{{ Math.max(0, histStats.all - histStatsWeek) }}</span><span class="k">更早</span></div>
          <div class="stat"><span class="v num">{{ MAX_HISTORY }}</span><span class="k">保留上限</span></div>
        </div>

        <div class="lib-head">
          <h2>阅读足迹</h2>
          <span class="lib-n num">{{ visibleRecords.length }} 条</span>
          <div class="tools">
            <div class="tool-search">
              <NIcon :component="SearchOutline" :size="14" class="tool-search-ic" />
              <input v-model="query" type="search" placeholder="筛选记录…" aria-label="筛选记录" autocomplete="off">
            </div>
            <span class="select-wrap">
              <select v-model="histSort" aria-label="排序方式">
                <option value="recent">最近阅读</option>
                <option value="title">按书名</option>
              </select>
              <NIcon :component="ChevronDownOutline" :size="13" class="sel-chev" />
            </span>
          </div>
        </div>

        <section v-if="histGroups.length" class="timeline" aria-label="阅读记录时间线">
          <section v-for="g in histGroups" :key="g.key" class="group">
            <div class="group-head">
              <span class="g-dot"></span>
              <h3>{{ g.label }}</h3>
              <span class="g-n num">{{ g.items.length }} 条</span>
              <span class="g-rule"></span>
            </div>
            <div class="group-body">
              <article v-for="row in g.items" :key="row.item.id" class="rec" @click="openDetail(row.item)">
                <div class="rec-cover">
                  <img v-if="row.item.coverUrl" :src="row.item.coverUrl" :alt="`${row.item.title} 封面`" loading="lazy" decoding="async" />
                  <div v-else class="rec-cover-fallback"><NIcon :component="BookOutline" :size="14" /></div>
                </div>
                <div class="rec-main">
                  <h3 class="rec-title" :title="row.item.title">{{ row.item.title }}</h3>
                  <p class="rec-author">{{ row.item.author || '未知作者' }}</p>
                  <div class="rec-meta">
                    <NIcon :component="TimeOutline" :size="11" class="meta-ic" />
                    <span class="chap">读到 {{ row.item.chapterTitle }}</span>
                    <span class="sep"></span>
                    <span class="when num">{{ row.when }}</span>
                  </div>
                </div>
                <div class="rec-prog" :aria-label="`阅读进度 ${row.pct !== null ? row.pct : '—'}`">
                  <span class="bar"><span :style="{ width: `${row.pct ?? 0}%` }"></span></span>
                  <span class="pct num">{{ row.pct !== null ? `${row.pct}%` : '—' }}</span>
                </div>
                <div class="rec-acts">
                  <button class="act-read" type="button" @click.stop="continueReadItem(row.item)">
                    <NIcon :component="PlayOutline" :size="11" />
                    <span>继续阅读</span>
                  </button>
                  <NPopconfirm @positive-click="removeHistoryRow(row.item)">
                    <template #trigger>
                      <button class="act-del" type="button" title="删除记录" @click.stop>
                        <NIcon :component="TrashOutline" :size="14" />
                      </button>
                    </template>
                    删除《{{ row.item.title }}》的这条记录？
                  </NPopconfirm>
                </div>
              </article>
            </div>
          </section>
        </section>
        <div v-else class="empty">
          <span class="mark"><NIcon :component="TimeOutline" :size="22" /></span>
          <h2>{{ historyStore.history.length ? '没有匹配的记录' : '还没有阅读记录' }}</h2>
          <p>{{ historyStore.history.length ? '试试其他书名、作者或章节关键词。' : '打开一本书开始阅读，读过的章节会按时间留在这里。' }}</p>
        </div>
      </template>
    </div>

    <!-- 批量管理条 -->
    <div class="batch-bar" :class="{ show: batch }">
      <span class="sel">已选 <b class="num">{{ picked.size }}</b> 本</span>
      <button class="btn btn-ghost" @click="pickAllVisible">全选</button>
      <button class="btn btn-danger" :disabled="!picked.size" @click="confirmBatchRemove">
        <NIcon :component="TrashOutline" :size="14" />
        移出书架
      </button>
      <button class="btn btn-ghost" @click="toggleBatch">退出管理</button>
    </div>

    <n-modal v-model:show="showImport">
      <div class="import-modal">
        <h3 class="import-title">导入规则书源（JSON）</h3>
        <p class="import-hint">支持 zplayer 规则与 so-novel 规则 JSON（自动识别转换）</p>
        <n-input
          v-model:value="importText"
          type="textarea"
          :rows="10"
          placeholder='[{"name":"示例","origin":"https://example.com",...}]'
        />
        <div class="import-actions">
          <n-button @click="showImport = false">取消</n-button>
          <n-button type="primary" @click="doImport">导入</n-button>
        </div>
      </div>
    </n-modal>

    <n-modal v-model:show="showExport">
      <div class="export-modal">
        <div class="export-modal-head">
          <h3 class="export-title">导出记录（{{ exportStore.count }}）</h3>
          <n-button v-if="exportStore.count" size="tiny" quaternary type="error" @click="clearExports">清空</n-button>
        </div>
        <div v-if="!exportStore.sortedRecords.length" class="export-empty">
          <n-empty description="还没有导出记录，去书籍详情页导出 TXT / EPUB / HTML" />
        </div>
        <div v-else class="export-list">
          <div v-for="record in exportStore.sortedRecords" :key="record.id" class="export-item">
            <div class="export-item-main">
              <div class="export-item-title-row">
                <span class="export-item-title">{{ record.title }}</span>
                <span class="export-kind">{{ NOVEL_EXPORT_FORMAT_LABELS[record.format || 'txt'] }}{{ record.encoding === 'gbk' ? '(GBK)' : '' }} · {{ NOVEL_EXPORT_KIND_LABELS[record.kind] }}</span>
              </div>
              <div class="export-item-meta">{{ record.sourceName }} · {{ novelFormatRecordTime(record.createdAt) }}</div>
              <div class="export-item-file">{{ record.fileName }}（{{ formatNovelExportBytes(record.bytes) }}）· 成功 {{ record.chapterExported }}/{{ record.chapterTotal }}{{ record.chapterFailed ? '，失败 ' + record.chapterFailed : '' }}</div>
              <div v-if="record.savedPath" class="export-item-path">{{ record.savedPath }}</div>
              <div v-if="record.note" class="export-item-note">{{ record.note }}</div>
            </div>
            <div class="export-item-actions">
              <n-button v-if="record.savedPath" size="tiny" @click="copyExportPath(record)">复制路径</n-button>
              <n-button size="tiny" type="error" quaternary @click="removeExport(record)">删除</n-button>
            </div>
          </div>
        </div>
      </div>
    </n-modal>
  </div>
</template>

<style scoped>
/* 设计稿 novel-library.html token → 主题变量映射（Library.vue 同约定）：
   field/menu=bg-elevated、wash=白 4%、text-3=secondary、hero 渐变=accent color-mix。
   全部颜色走 token，跟随主题（蓝紫主题下与设计稿一致）。 */
.shelf {
  height: 100%;
  overflow-y: auto;
  padding: 30px 28px 96px; /* 底部给批量条留位 */
}
.shelf-inner {
  max-width: 1120px;
  margin: 0 auto;
}
.num {
  font-family: ui-monospace, 'SF Mono', 'JetBrains Mono', Menlo, monospace;
  font-variant-numeric: tabular-nums;
}

/* ─── 页头 ─── */
.page-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 20px;
  flex-wrap: wrap;
}
.eyebrow {
  display: flex;
  align-items: center;
  gap: 9px;
  font-size: 11.5px;
  letter-spacing: 0.14em;
  color: var(--text-muted);
  margin: 0;
}
.eyebrow::before {
  content: '';
  width: 14px;
  height: 1px;
  background: var(--border-hover);
}
.page-head h1 {
  font-size: 30px;
  font-weight: 750;
  letter-spacing: -0.02em;
  line-height: 1.1;
  margin: 9px 0 0;
  display: flex;
  align-items: center;
  gap: 12px;
}
.count {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-secondary);
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 5px 9px;
}
.sub {
  font-size: 12.5px;
  color: var(--text-muted);
  margin: 6px 0 0;
}
.head-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding-top: 22px;
}
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  height: 38px;
  padding: 0 16px;
  border-radius: var(--radius-md);
  border: 1px solid transparent;
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.15s, border-color 0.15s, color 0.15s;
}
.btn-ghost {
  border-color: var(--border);
  color: var(--text-secondary);
}
.btn-ghost:hover {
  background: var(--bg-hover);
  border-color: var(--border-hover);
  color: var(--text-primary);
}
.btn-danger-ghost {
  border-color: color-mix(in oklab, var(--danger) 22%, transparent);
  color: var(--danger);
}
.btn-danger-ghost:hover {
  border-color: var(--danger);
  background: color-mix(in oklab, var(--danger) 12%, transparent);
}
.btn-primary {
  background: var(--accent-gradient, var(--accent));
  color: #fff;
}
.btn-primary:hover {
  filter: brightness(1.08);
}
.btn-primary:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* text-3 混色（Library.vue 同约定：secondary 80% 混 muted，≈设计稿 #8a93a3）。
   只在 .shelf 子树内可用——n-modal 内容 teleport 到 body，弹层里直接用标准 token。 */
.shelf {
  --text-3: color-mix(in oklab, var(--text-secondary) 80%, var(--text-muted));
}

/* ─── tabs（下划线双 tab + 计数 pill + 右侧说明） ─── */
.tabs {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  margin-top: 26px;
  border-bottom: 1px solid var(--border);
}
.tabs-main {
  display: flex;
  gap: 4px;
}
.tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 9px;
  height: 44px;
  padding: 0 14px;
  border: none;
  background: none;
  color: var(--text-secondary);
  font-size: 13.5px;
  font-weight: 550;
  cursor: pointer;
  transition: color 0.15s;
}
.tab:hover {
  color: var(--text-primary);
}
.tab.is-on {
  color: var(--text-primary);
  font-weight: 600;
}
.tab::after {
  content: '';
  position: absolute;
  left: 14px;
  right: 14px;
  bottom: -1px;
  height: 2px;
  border-radius: 2px;
  background: transparent;
  transition: background 0.15s;
}
.tab.is-on::after {
  background: var(--accent);
}
.tab .n {
  font-size: 11px;
  font-weight: 500;
  color: var(--text-muted);
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: 999px;
  min-width: 24px;
  padding: 2px 8px;
  text-align: center;
}
.tab.is-on .n {
  color: var(--accent-text);
  background: var(--accent-bg);
  border-color: color-mix(in oklab, var(--accent) 35%, transparent);
}
.tabs-note {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 11.5px;
  color: var(--text-muted);
  white-space: nowrap;
}
.tabs-note .dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent);
}

/* ─── stats 行（四格分栏计数） ─── */
.stats {
  display: flex;
  align-items: center;
  margin: 22px 0 20px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-elevated);
  overflow: hidden;
}
.stat {
  flex: 1;
  display: flex;
  align-items: baseline;
  gap: 9px;
  padding: 13px 18px;
  min-width: 0;
}
.stat + .stat {
  border-left: 1px solid var(--border);
}
.stat .v {
  font-size: 21px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--text-primary);
}
.stat .v.is-accent {
  color: var(--accent-text);
}
.stat .k {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-3);
  white-space: nowrap;
}
/* 活点变体（设计稿 is-live）：在读 stat 的 label 前挂 accent 点 */
.stat.is-live .k::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-bg);
  flex: none;
}

/* ─── 继续阅读 hero（accent 渐变卡 + SVG ring；hero 渐变 = accent color-mix） ─── */
.hero {
  --hero-line: color-mix(in oklab, var(--accent) 35%, transparent);
  --hero-glow: color-mix(in oklab, var(--accent) 16%, transparent);
  --hero-a: color-mix(in oklab, var(--accent) 12%, var(--bg-elevated));
  --hero-b: color-mix(in oklab, var(--accent) 45%, var(--bg-elevated));
  /* 渐变卡上的强调填充/浅色 tint（ind 描边、进度条、eyebrow），跟随主题 */
  --hero-tint: color-mix(in oklab, var(--accent) 35%, var(--text-primary));
  position: relative;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 20px;
  border: 1px solid var(--hero-line);
  border-radius: var(--radius-lg);
  padding: 18px 24px;
  min-height: 158px;
  overflow: hidden;
  background:
    radial-gradient(420px 220px at 88% 118%, var(--hero-glow), transparent),
    linear-gradient(112deg, var(--hero-a), var(--hero-b));
}
.hero::before {
  content: '';
  position: absolute;
  right: 56px;
  bottom: -128px;
  width: 210px;
  height: 210px;
  border: 1px solid color-mix(in oklab, var(--text-primary) 5%, transparent);
  border-radius: 50%;
  pointer-events: none;
}
.hero::after {
  content: '';
  position: absolute;
  right: -64px;
  top: -104px;
  width: 300px;
  height: 300px;
  border: 1px solid color-mix(in oklab, var(--text-primary) 7%, transparent);
  border-radius: 50%;
  pointer-events: none;
}
.hero.is-empty {
  grid-template-columns: 1fr;
  min-height: 0;
}
.hero-cover {
  position: relative;
  width: 104px;
  aspect-ratio: 3 / 4;
  border-radius: 10px;
  overflow: hidden;
  flex: none;
  background: var(--bg-elevated);
  box-shadow: 0 12px 30px rgba(0, 0, 0, 0.5),
    inset 0 0 0 1px color-mix(in oklab, var(--text-primary) 8%, transparent);
}
.hero-cover::after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(135deg, color-mix(in oklab, var(--text-primary) 12%, transparent), transparent 42%);
  pointer-events: none;
}
.hero-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  transition: transform 0.35s ease;
}
.hero:hover .hero-cover img {
  transform: scale(1.05);
}
.hero-cover-fallback {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  color: var(--text-muted);
}
.hero-body {
  min-width: 0;
  z-index: 1;
}
.hero-eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 11.5px;
  letter-spacing: 0.03em;
  color: var(--hero-tint);
  margin: 0;
}
.live-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--hero-tint);
  box-shadow: 0 0 0 3px color-mix(in oklab, var(--hero-tint) 20%, transparent);
}
.hero-body h2 {
  font-size: 22px;
  font-weight: 700;
  letter-spacing: -0.01em;
  line-height: 1.25;
  margin: 0;
  color: var(--text-primary);
}
.hero-sub {
  font-size: 12.5px;
  color: color-mix(in oklab, var(--text-primary) 62%, transparent);
  margin: 5px 0 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.hero-meta {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 12px;
  font-size: 12px;
  color: color-mix(in oklab, var(--text-primary) 72%, transparent);
}
.hero-meta .dot {
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: color-mix(in oklab, var(--text-primary) 40%, transparent);
  flex: none;
}
.hero-meta .chap {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.hero-meta .when {
  flex: none;
}
.hero-bar {
  width: 100%;
  height: 4px;
  border-radius: 3px;
  background: color-mix(in oklab, var(--text-primary) 16%, transparent);
  margin-top: 12px;
  overflow: hidden;
}
.hero-bar span {
  display: block;
  height: 100%;
  border-radius: 3px;
  background: var(--hero-tint);
}
.hero-right {
  display: flex;
  align-items: center;
  gap: 16px;
  z-index: 1;
}
.dial {
  position: relative;
  width: 54px;
  height: 54px;
  flex: none;
}
.dial svg {
  display: block;
  width: 100%;
  height: 100%;
  transform: rotate(-90deg);
}
.dial .track {
  fill: none;
  stroke: color-mix(in oklab, var(--text-primary) 15%, transparent);
  stroke-width: 4;
}
.dial .ind {
  fill: none;
  stroke: var(--hero-tint);
  stroke-width: 4;
  stroke-linecap: round;
  transition: stroke-dashoffset 0.4s;
}
.dial .pct {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}
/* 渐变卡上的反色按钮：深色主题=浅底深字（设计稿 #eef1ff/#161a2b），
   浅色主题自动翻成深底浅字，两侧对比度都成立 */
.hero-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 38px;
  padding: 0 18px;
  border: none;
  border-radius: 9px;
  background: var(--text-primary);
  color: var(--bg-base);
  font-size: 13.5px;
  font-weight: 650;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.15s, transform 0.06s;
}
.hero-btn:hover {
  background: color-mix(in oklab, var(--text-primary) 90%, #fff);
}
.hero-btn:active {
  transform: translateY(1px);
}
.hero-empty {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  gap: 16px;
  z-index: 1;
}
.hero-empty-ic {
  width: 52px;
  height: 52px;
  border-radius: 13px;
  background: color-mix(in oklab, var(--text-primary) 8%, transparent);
  border: 1px solid color-mix(in oklab, var(--text-primary) 10%, transparent);
  display: grid;
  place-items: center;
  color: var(--hero-tint);
  flex: none;
}
.hero-empty h2 {
  font-size: 20px;
  margin: 0;
  color: var(--text-primary);
}

/* ─── 工具条（筛选 / 排序 / 视图切换 / 管理，两面板共用） ─── */
.lib-head {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 26px 0 14px;
}
.lib-head h2 {
  font-size: 16px;
  font-weight: 650;
  letter-spacing: -0.01em;
  margin: 0;
}
.lib-n {
  font-size: 12px;
  color: var(--text-muted);
  white-space: nowrap;
}
.tools {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 8px;
}
.tool-search {
  position: relative;
  display: flex;
  align-items: center;
}
.tool-search-ic {
  position: absolute;
  left: 10px;
  color: var(--text-muted);
  pointer-events: none;
}
.tool-search input {
  width: 170px;
  height: 34px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 0 10px 0 31px;
  font-size: 12.5px;
  color: var(--text-primary);
  transition: border-color 0.15s, box-shadow 0.15s, width 0.2s;
}
.tool-search input::placeholder {
  color: var(--text-muted);
}
.tool-search input:focus {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-bg);
  width: 210px;
}
.select-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
}
.select-wrap select {
  appearance: none;
  -webkit-appearance: none;
  height: 34px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 0 30px 0 11px;
  font-size: 12.5px;
  color: var(--text-secondary);
  cursor: pointer;
  transition: border-color 0.15s, color 0.15s;
}
.select-wrap select:hover {
  border-color: var(--border-hover);
  color: var(--text-primary);
}
.sel-chev {
  position: absolute;
  right: 9px;
  color: var(--text-muted);
  pointer-events: none;
}
.seg {
  display: flex;
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 2px;
  background: var(--bg-elevated);
}
.seg button {
  width: 28px;
  height: 26px;
  border: none;
  border-radius: 6px;
  display: grid;
  place-items: center;
  background: none;
  color: var(--text-muted);
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}
.seg button:hover {
  color: var(--text-primary);
}
/* 设计稿 is-on=menu 与容器 field 是两档灰，映射后同值——用 bg-hover 拉开层次 */
.seg button.is-on {
  background: var(--bg-hover);
  color: var(--text-primary);
  box-shadow: var(--shadow-sm);
}

/* ─── 藏书卡墙（网格 / 列表双视图 + 批量选择） ─── */
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 240px));
  gap: 20px;
  justify-content: space-between;
}
.b-card {
  position: relative;
  min-width: 0;
  cursor: pointer;
  transition: transform 0.14s;
}
.b-card:hover {
  transform: translateY(-2px);
}
/* 添加书籍占位卡（设计稿 b-add）：虚线框次级入口，不与 hero/页头主 CTA 重复；列表模式隐藏 */
.b-add {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  aspect-ratio: 3 / 4;
  border: 1px dashed var(--border-hover);
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s, color 0.15s, transform 0.14s;
}
.b-add:hover {
  border-color: var(--accent);
  background: var(--accent-bg);
  color: var(--text-primary);
  transform: translateY(-2px);
}
.b-add-ic {
  width: 46px;
  height: 46px;
  border-radius: 13px;
  border: 1px solid var(--border-hover);
  display: grid;
  place-items: center;
  transition: border-color 0.15s, color 0.15s;
}
.b-add:hover .b-add-ic {
  border-color: var(--accent);
  color: var(--accent);
}
.b-add b {
  font-size: 13.5px;
  font-weight: 600;
}
.b-add small {
  font-size: 11.5px;
  color: var(--text-muted);
}
.b-poster {
  position: relative;
  aspect-ratio: 3 / 4;
  border-radius: var(--radius-md);
  overflow: hidden;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  box-shadow: var(--shadow-md),
    inset 0 0 0 1px color-mix(in oklab, var(--text-primary) 4%, transparent);
}
.b-poster img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  transition: transform 0.4s cubic-bezier(0.2, 0.7, 0.3, 1);
}
.b-card:hover .b-poster img {
  transform: scale(1.06);
}
.b-poster::after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(to top, color-mix(in oklab, var(--bg-base) 60%, transparent), transparent 45%);
  opacity: 0;
  transition: opacity 0.18s;
  pointer-events: none;
}
.b-card:hover .b-poster::after {
  opacity: 1;
}
.b-poster-fallback {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  color: var(--text-muted);
}
.b-tag {
  position: absolute;
  top: 8px;
  left: 8px;
  z-index: 2;
  padding: 3px 8px;
  border-radius: 6px;
  background: color-mix(in oklab, var(--bg-base) 72%, transparent);
  backdrop-filter: blur(6px);
  border: 1px solid color-mix(in oklab, var(--text-primary) 8%, transparent);
  font-size: 10.5px;
  color: var(--text-primary);
}
.b-tag.is-reading {
  background: color-mix(in oklab, var(--accent) 24%, transparent);
  border-color: color-mix(in oklab, var(--accent) 35%, transparent);
  color: var(--accent-text);
}
.b-tag.is-done {
  background: color-mix(in oklab, var(--rating) 14%, transparent);
  border-color: color-mix(in oklab, var(--rating) 30%, transparent);
  color: var(--rating);
}
.b-pick {
  position: absolute;
  top: 8px;
  right: 8px;
  z-index: 3;
  width: 24px;
  height: 24px;
  border-radius: 7px;
  display: grid;
  place-items: center;
  background: color-mix(in oklab, var(--bg-base) 72%, transparent);
  backdrop-filter: blur(6px);
  border: 1px solid color-mix(in oklab, var(--text-primary) 14%, transparent);
  color: var(--text-primary);
  cursor: pointer;
  opacity: 0;
  transform: scale(0.9);
  transition: opacity 0.15s, transform 0.15s, background 0.15s, border-color 0.15s;
}
.b-card:hover .b-pick,
.b-pick.is-on,
.grid.is-batch .b-pick {
  opacity: 1;
  transform: none;
}
.b-pick:hover {
  background: var(--accent);
  border-color: var(--accent);
}
.b-pick.is-on {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
}
.b-play {
  position: absolute;
  left: 50%;
  bottom: 14px;
  z-index: 2;
  transform: translate(-50%, 6px);
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 12px;
  border: none;
  border-radius: 8px;
  background: var(--text-primary);
  color: var(--bg-base);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.18s, transform 0.18s, background 0.15s;
}
.b-card:hover .b-play {
  opacity: 1;
  transform: translate(-50%, 0);
}
.b-play:hover {
  background: color-mix(in oklab, var(--text-primary) 90%, #fff);
}
.b-prog {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 3px;
  background: color-mix(in oklab, var(--text-primary) 14%, transparent);
  z-index: 2;
}
.b-prog span {
  display: block;
  height: 100%;
  background: var(--accent);
}
.b-title {
  font-size: 14.5px;
  font-weight: 600;
  margin: 10px 0 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.b-author {
  font-size: 12.5px;
  color: var(--text-3);
  margin: 3px 0 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.b-chapter {
  font-size: 12px;
  color: var(--text-muted);
  margin: 6px 0 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.b-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 7px;
  font-size: 12px;
  color: var(--text-muted);
}
.b-foot .pct {
  color: var(--text-3);
}
.b-prog-line {
  display: none;
}

/* 列表视图：行卡化，hover 浮层（play/gloss/底部进度）退场，进度走 b-prog-line */
.grid.is-list {
  grid-template-columns: 1fr;
  gap: 8px;
}
.grid.is-list .b-card {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-elevated);
  transition: background 0.15s, border-color 0.15s;
}
.grid.is-list .b-card:hover {
  background: var(--bg-hover);
  border-color: var(--border-hover);
  transform: none;
}
.grid.is-list .b-poster {
  width: 52px;
  border-radius: 7px;
  flex: none;
}
.grid.is-list .b-poster::after,
.grid.is-list .b-play,
.grid.is-list .b-prog,
.grid.is-list .b-add,
.grid.is-list .b-tag {
  display: none;
}
.grid.is-list .b-pick {
  opacity: 1;
  transform: none;
  top: 4px;
  right: 4px;
  width: 20px;
  height: 20px;
}
.grid.is-list .b-info {
  flex: 1;
  min-width: 0;
}
.grid.is-list .b-title {
  margin-top: 0;
}
.grid.is-list .b-foot {
  margin-top: 4px;
  justify-content: flex-start;
  gap: 14px;
}
.grid.is-list .b-prog-line {
  display: block;
  width: 120px;
  height: 3px;
  border-radius: 3px;
  background: var(--border);
  overflow: hidden;
}
.grid.is-list .b-prog-line span {
  display: block;
  height: 100%;
  background: var(--accent);
}

/* ─── 空态（筛选无命中 / 无记录） ─── */
.empty-list {
  padding: 44px 20px;
  text-align: center;
}
.empty {
  padding: 56px 20px 64px;
  text-align: center;
}
.empty .mark,
.empty-list .mark {
  width: 52px;
  height: 52px;
  margin: 0 auto 16px;
  border-radius: 14px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  display: grid;
  place-items: center;
  color: var(--text-muted);
}
.empty h2,
.empty-list h3 {
  font-size: 16px;
  font-weight: 650;
  margin: 0;
}
.empty p,
.empty-list p {
  margin: 8px auto 0;
  color: var(--text-3);
  font-size: 12.5px;
  max-width: 46ch;
}

/* ─── 历史时间线（分组头 + 竖线 + 行卡） ─── */
.group + .group {
  margin-top: 22px;
}
.group-head {
  position: relative;
  display: flex;
  align-items: center;
  gap: 11px;
  padding-left: 26px;
}
.g-dot {
  position: absolute;
  left: 4px;
  top: 50%;
  transform: translateY(-50%);
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 0 4px var(--accent-bg);
}
.group-head h3 {
  font-size: 13.5px;
  font-weight: 650;
  letter-spacing: -0.01em;
  margin: 0;
}
.group-head .g-n {
  font-size: 11.5px;
  color: var(--text-muted);
}
.group-head .g-rule {
  height: 1px;
  flex: 1;
  background: var(--border);
}
.group-body {
  position: relative;
  margin-top: 10px;
  padding-left: 26px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.group-body::before {
  content: '';
  position: absolute;
  left: 8px;
  top: -6px;
  bottom: 14px;
  width: 1px;
  background: linear-gradient(var(--border-hover), var(--border));
}
.rec {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 11px 13px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-elevated);
  cursor: pointer;
  transition: background 0.15s, border-color 0.15s;
}
.rec:hover {
  background: var(--bg-hover);
  border-color: var(--border-hover);
}
.rec-cover {
  position: relative;
  width: 46px;
  aspect-ratio: 3 / 4;
  border-radius: 7px;
  overflow: hidden;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--text-primary) 4%, transparent);
  flex: none;
}
.rec-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  transition: transform 0.35s ease;
}
.rec:hover .rec-cover img {
  transform: scale(1.08);
}
.rec-cover-fallback {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  color: var(--text-muted);
}
.rec-main {
  flex: 1;
  min-width: 0;
}
.rec-title {
  font-size: 14.5px;
  font-weight: 600;
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rec-author {
  font-size: 12.5px;
  color: var(--text-3);
  margin: 3px 0 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rec-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 7px;
  font-size: 12px;
  color: var(--text-muted);
  min-width: 0;
}
.meta-ic {
  flex: none;
}
.rec-meta .sep {
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: var(--text-muted);
  opacity: 0.6;
  flex: none;
}
.rec-meta .chap {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rec-meta .when {
  flex: none;
}
.rec-prog {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  width: 130px;
}
.rec-prog .bar {
  flex: 1;
  height: 3px;
  border-radius: 3px;
  background: var(--border-hover);
  overflow: hidden;
}
.rec-prog .bar span {
  display: block;
  height: 100%;
  border-radius: 3px;
  background: var(--accent);
}
.rec-prog .pct {
  font-size: 11px;
  font-weight: 500;
  color: var(--text-3);
  width: 30px;
  text-align: right;
}
.rec-acts {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}
.act-read {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 11px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: none;
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: background 0.15s, border-color 0.15s, color 0.15s;
}
.act-read:hover {
  background: var(--accent-bg);
  border-color: var(--accent);
  color: var(--text-primary);
}
.act-del {
  width: 30px;
  height: 30px;
  border: none;
  border-radius: 8px;
  display: grid;
  place-items: center;
  background: none;
  color: var(--text-muted);
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}
.act-del:hover {
  background: color-mix(in oklab, var(--danger) 12%, transparent);
  color: var(--danger);
}

/* ─── 批量管理条（固定悬浮，show 态弹入） ─── */
.batch-bar {
  position: fixed;
  left: 50%;
  bottom: 86px;
  transform: translateX(-50%) translateY(8px);
  display: flex;
  align-items: center;
  gap: 10px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-hover);
  border-radius: 12px;
  padding: 9px 12px 9px 16px;
  box-shadow: var(--shadow-lg);
  z-index: 60;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.18s, transform 0.18s;
}
.batch-bar.show {
  opacity: 1;
  transform: translateX(-50%) translateY(0);
  pointer-events: auto;
}
.batch-bar .sel {
  font-size: 12.5px;
  color: var(--text-secondary);
  white-space: nowrap;
}
.batch-bar .sel b {
  color: var(--text-primary);
}
.batch-bar .btn {
  height: 32px;
  padding: 0 12px;
  font-size: 12.5px;
}
.btn-danger {
  background: color-mix(in oklab, var(--danger) 12%, transparent);
  border-color: color-mix(in oklab, var(--danger) 30%, transparent);
  color: var(--danger);
}
.btn-danger:hover:not(:disabled) {
  background: color-mix(in oklab, var(--danger) 20%, transparent);
}
.btn-danger:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

/* ─── 导入 / 导出弹层（n-modal 内容；teleport 出 .shelf 子树，只用标准 token） ─── */
.import-modal {
  width: min(520px, 90vw);
  background: var(--bg-elevated);
  border: 1px solid var(--border-hover);
  border-radius: var(--radius-lg);
  padding: 24px;
  box-shadow: var(--shadow-lg);
}
.import-title {
  font-size: 16px;
  font-weight: 650;
  color: var(--text-primary);
  margin: 0 0 12px;
}
.import-hint {
  font-size: 12px;
  color: var(--text-muted);
  margin: -4px 0 12px;
}
.import-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 16px;
}
.export-modal {
  width: min(640px, 90vw);
  max-height: 70vh;
  display: flex;
  flex-direction: column;
  background: var(--bg-elevated);
  border: 1px solid var(--border-hover);
  border-radius: var(--radius-lg);
  padding: 24px;
  box-shadow: var(--shadow-lg);
}
.export-modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}
.export-title {
  font-size: 16px;
  font-weight: 650;
  color: var(--text-primary);
  margin: 0;
}
.export-empty {
  padding: 40px 0;
}
.export-list {
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.export-item {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}
.export-item-main {
  flex: 1;
  min-width: 0;
}
.export-item-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.export-item-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.export-kind {
  font-size: 11px;
  color: var(--accent-text);
  background: var(--accent-bg);
  border-radius: var(--radius-xs);
  padding: 1px 6px;
  flex-shrink: 0;
  white-space: nowrap;
}
.export-item-meta {
  font-size: 12px;
  color: var(--text-muted);
  margin-top: 4px;
}
.export-item-file {
  font-size: 12px;
  color: var(--text-secondary);
  margin-top: 4px;
}
.export-item-path {
  font-size: 11px;
  color: var(--text-muted);
  margin-top: 4px;
  word-break: break-all;
}
.export-item-note {
  font-size: 11px;
  color: var(--accent-text);
  margin-top: 4px;
}
.export-item-actions {
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex-shrink: 0;
}

/* ─── 窄窗适配（设计稿 820px 断言；hero 折两列、工具条换行、次要信息退场） ─── */
@media (max-width: 820px) {
  .page-head h1 {
    font-size: 24px;
  }
  .head-actions .btn:not(.btn-danger):not(.btn-primary) span {
    display: none;
  }
  .stat {
    padding: 11px 12px;
    gap: 6px;
  }
  .stat .v {
    font-size: 18px;
  }
  .hero {
    grid-template-columns: auto minmax(0, 1fr);
    gap: 14px;
  }
  .hero-right {
    grid-column: 1 / -1;
    justify-content: space-between;
  }
  .hero-cover {
    width: 88px;
  }
  .hero-bar {
    width: 100%;
  }
  .tools {
    flex-wrap: wrap;
    justify-content: flex-end;
  }
  .rec-prog {
    display: none;
  }
  .act-read span {
    display: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .hero-cover img,
  .b-poster img,
  .rec-cover img,
  .dial .ind,
  .b-card,
  .batch-bar {
    transition: none;
  }
  .b-card:hover {
    transform: none;
  }
}
</style>

