<script setup lang="ts">
// 漫画书架顶栏动作组件（pageNav.actions 缝，ComicShelf.vue 注册进顶栏）：
// 书架 tab = 清空书架；历史 tab = 清空（dialog 确认，逻辑自页面 confirmClear* 原样迁移）。
// 状态经 comic-shelf-ui.ts 模块级单例与页面共享（同 NovelShelfTopActions 模式）。
import { NIcon, useDialog, useMessage } from 'naive-ui'
import { TrashOutline } from '@vicons/ionicons5'
import { useComicBookshelfStore, useComicHistoryStore } from '@zplayer/shared/comic'
import { scheduleDataSync } from '@/utils/webdav'
import { useComicShelfUi } from './comic-shelf-ui'

const message = useMessage()
const dialog = useDialog()
const bookshelfStore = useComicBookshelfStore()
const historyStore = useComicHistoryStore()
const { activeTab } = useComicShelfUi()

function confirmClearShelf() {
  const n = bookshelfStore.books.length
  if (!n) return
  dialog.warning({
    title: '清空书架',
    content: `确定清空全部 ${n} 部漫画吗？（不影响漫画详情与阅读历史）`,
    positiveText: '清空',
    negativeText: '取消',
    onPositiveClick: () => {
      bookshelfStore.clearAll()
      scheduleDataSync()
      message.success('已清空书架')
    },
  })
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
</script>

<template>
  <button
    v-if="activeTab === 'shelf' && bookshelfStore.books.length"
    class="ta-btn ta-danger"
    @click="confirmClearShelf"
  >
    <n-icon :component="TrashOutline" :size="13" />
    <span>清空书架</span>
  </button>
  <button
    v-else-if="activeTab === 'history' && historyStore.history.length"
    class="ta-btn ta-danger"
    @click="confirmClearHistory"
  >
    <n-icon :component="TrashOutline" :size="13" />
    <span>清空</span>
  </button>
</template>

<style scoped>
/* 顶栏动作按钮：与 tb-controls 图标同高（32px），ghost 形态（NovelShelfTopActions 同族） */
.ta-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border-radius: 9px;
  border: 1px solid color-mix(in oklab, var(--danger) 22%, transparent);
  background: transparent;
  color: var(--danger);
  font-size: 12.5px;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.15s, border-color 0.15s, color 0.15s;
}
.ta-btn:hover {
  border-color: var(--danger);
  background: color-mix(in oklab, var(--danger) 12%, transparent);
}
</style>
