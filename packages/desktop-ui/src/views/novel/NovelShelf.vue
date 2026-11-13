<script setup lang="ts">
import { ref, computed } from 'vue'
import { useRouter } from 'vue-router'
import { NEmpty, NButton, NModal, NInput, useMessage, useDialog } from 'naive-ui'
import { useNovelBookshelfStore, useNovelSourceStore, useNovelExportStore, useNovelHistoryStore, parseImportRules, syncCustomRuleAdapters, novelFormatRecordTime, NOVEL_EXPORT_KIND_LABELS, NOVEL_EXPORT_FORMAT_LABELS, formatNovelExportBytes, importLocalNovelFromPicker, deleteLocalNovelBook, LOCAL_NOVEL_SITE } from '@zplayer/shared/novel'
import type { NovelExportRecord } from '@zplayer/shared/novel'
import NovelCard from '../../components/novel/NovelCard.vue'
import { scheduleDataSync } from '@/utils/webdav'

const router = useRouter()
const message = useMessage()
const dialog = useDialog()
const bookshelfStore = useNovelBookshelfStore()
const sourceStore = useNovelSourceStore()
const exportStore = useNovelExportStore()
const historyStore = useNovelHistoryStore()

/* redesign：继续阅读 hero = 最近一条阅读历史（无历史时整块隐藏） */
const continueHero = computed(() => historyStore.history[0] || null)
function heroContinue() {
  const h = continueHero.value
  if (!h) return
  router.push({ path: '/novel/reader', query: { site: h.site, bookId: h.bookId, chapterId: h.chapterId, title: h.title || '', author: h.author || '' } })
}

const showImport = ref(false)
const showExport = ref(false)
const importText = ref('')
const importingLocal = ref(false)

function openBook(item: any) {
  router.push({ path: '/novel/detail', query: { site: item.site, bookId: item.bookId, title: item.title || '', author: item.author || '' } })
}

function removeBook(item: any) {
  // 本地书删除 = 文本 + 索引 + 书架项一起删且不可恢复，补确认弹窗（在线书只动书架记录，不弹）
  if (item.site === LOCAL_NOVEL_SITE) {
    dialog.warning({
      title: '删除本地书',
      content: `确定删除《${item.title}》的本地文件与书架记录吗？文本不可恢复`,
      positiveText: '删除',
      negativeText: '取消',
      onPositiveClick: () => {
        deleteLocalNovelBook(item.site, item.bookId)
        bookshelfStore.removeBook(item.site, item.bookId)
        scheduleDataSync()
      },
    })
    return
  }
  bookshelfStore.removeBook(item.site, item.bookId)
  scheduleDataSync()
}

/** 导入本地 TXT：选文件 → 切分章节 → 存全文 → 上书架（site=local 伪书源，阅读/导出全链路可用） */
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
    content: '确定删除全部 ' + exportStore.count + ' 条导出记录吗？（不会删除已导出的文件）',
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
    else message.warning('无新规则（已存在或格式不符）')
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
  <div class="page">
    <header class="page-header">
      <div class="header-main">
        <h1 class="page-title">书架</h1>
        <span v-if="bookshelfStore.books.length" class="page-hint">共 {{ bookshelfStore.books.length }} 部</span>
      </div>
      <div class="page-actions">
        <n-button size="small" :loading="importingLocal" @click="importLocalTxt">导入 TXT</n-button>
        <n-button size="small" @click="exportRules">导出规则</n-button>
        <n-button size="small" @click="showImport = true">导入规则</n-button>
        <n-button size="small" @click="showExport = true">导出记录</n-button>
      </div>
    </header>

    <div v-if="continueHero" class="rz-hero shelf-hero">
      <img :src="continueHero.coverUrl" class="hero-cover" />
      <div class="hero-info">
        <div class="hero-eyebrow">继续阅读</div>
        <div class="hero-title">{{ continueHero.title }}</div>
        <div class="hero-progress">读到 {{ continueHero.chapterTitle }} · {{ novelFormatRecordTime(continueHero.updatedAt) }}</div>
      </div>
      <button class="rz-cta" @click="heroContinue">继续阅读</button>
    </div>

    <n-empty v-if="!bookshelfStore.books.length" description="书架空空如也，去小说库发现好书" class="empty" />
    <div v-else class="shelf-grid">
      <div
        v-for="b in bookshelfStore.books"
        :key="b.id"
        class="shelf-item"
        @click="openBook(b)"
      >
        <NovelCard :cover-url="b.coverUrl" :title="b.title" :author="b.author" :latest-chapter="b.latestChapter" />
        <button class="shelf-remove" @click.stop="removeBook(b)">✕</button>
      </div>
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
.page { padding: 24px 32px; display: flex; flex-direction: column; gap: 16px; height: 100%; overflow-y: auto; }
.page-header { display: flex; align-items: center; justify-content: space-between; }
.header-main { display: flex; align-items: baseline; gap: 10px; }
.page-title { font-family: var(--font-display); font-size: 21px; font-weight: 700; letter-spacing: var(--tracking-tighter); color: var(--text-primary); margin: 0; }
.page-hint { font-size: 11.5px; color: var(--text-muted); }
.page-actions { display: flex; gap: 8px; }
.shelf-hero { margin-bottom: 8px; }
.hero-cover { width: 54px; height: 74px; object-fit: cover; border-radius: 8px; border: 1px solid var(--border); flex-shrink: 0; }
.hero-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
.hero-eyebrow { font-size: 10.5px; letter-spacing: 1.5px; color: var(--accent-text); }
.hero-title { font-size: 15.5px; font-weight: 700; color: var(--text-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hero-progress { font-size: 11.5px; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.empty { padding: 80px 0; }
.shelf-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 18px; }
.shelf-item { position: relative; }
.shelf-remove {
  position: absolute; top: -6px; right: -6px; z-index: 1;
  width: 22px; height: 22px; border-radius: 50%;
  background: var(--danger, #e5484d); color: #fff; font-size: 12px;
  display: flex; align-items: center; justify-content: center; cursor: pointer;
  border: none;
}
.import-modal { background: var(--bg-surface); border: 1px solid var(--border); border-radius: var(--radius-lg); padding: 24px; max-width: 520px; width: 100%; }
.import-title { font-size: 16px; font-weight: 700; color: var(--text-primary); margin-bottom: 12px; }
.import-hint { font-size: 12px; color: var(--text-secondary); margin: -4px 0 12px; }
.import-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
.export-modal { background: var(--bg-surface); border: 1px solid var(--border); border-radius: var(--radius-lg); padding: 24px; max-width: 640px; width: 100%; max-height: 70vh; display: flex; flex-direction: column; }
.export-modal-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; }
.export-title { font-size: 16px; font-weight: 700; color: var(--text-primary); }
.export-empty { padding: 40px 0; }
.export-list { overflow-y: auto; display: flex; flex-direction: column; gap: 8px; }
.export-item { display: flex; align-items: flex-start; gap: 12px; padding: 12px 14px; border: 1px solid var(--border); border-radius: var(--radius-md); }
.export-item-main { flex: 1; min-width: 0; }
.export-item-title-row { display: flex; align-items: center; gap: 8px; }
.export-item-title { font-size: 14px; font-weight: 600; color: var(--text-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.export-kind { font-size: 11px; color: var(--accent); background: var(--accent-bg); border-radius: var(--radius-xs); padding: 1px 6px; flex-shrink: 0; }
.export-item-meta { font-size: 12px; color: var(--text-muted); margin-top: 4px; }
.export-item-file { font-size: 12px; color: var(--text-secondary); margin-top: 4px; }
.export-item-path { font-size: 11px; color: var(--text-muted); margin-top: 4px; word-break: break-all; }
.export-item-note { font-size: 11px; color: var(--accent); margin-top: 4px; }
.export-item-actions { display: flex; flex-direction: column; gap: 6px; flex-shrink: 0; }
</style>
