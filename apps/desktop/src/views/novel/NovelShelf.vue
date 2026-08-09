<script setup lang="ts">
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { NEmpty, NButton, NModal, NInput, useMessage } from 'naive-ui'
import { useNovelBookshelfStore, useNovelSourceStore, parseImportRules, syncCustomRuleAdapters } from '@zplayer/shared/novel'
import NovelCard from '../../components/novel/NovelCard.vue'
import { scheduleDataSync } from '@/utils/webdav'

const router = useRouter()
const message = useMessage()
const bookshelfStore = useNovelBookshelfStore()
const sourceStore = useNovelSourceStore()

const showImport = ref(false)
const importText = ref('')

function openBook(item: any) {
  router.push({ path: '/novel/detail', query: { site: item.site, bookId: item.bookId, title: item.title || '', author: item.author || '' } })
}

function removeBook(item: any) {
  bookshelfStore.removeBook(item.site, item.bookId)
  scheduleDataSync()
}

function exportRules() {
  const text = sourceStore.exportRules()
  navigator.clipboard.writeText(text).then(() => {
    message.success('规则已复制到剪贴板')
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
      <h1 class="page-title">书架</h1>
      <div class="page-actions">
        <n-button size="small" @click="exportRules">导出规则</n-button>
        <n-button size="small" @click="showImport = true">导入规则</n-button>
      </div>
    </header>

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
  </div>
</template>

<style scoped>
.page { padding: 24px 32px; }
.page-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 20px; }
.page-title { font-family: var(--font-display); font-size: 22px; font-weight: 800; color: var(--text-primary); }
.page-actions { display: flex; gap: 8px; }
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
</style>
