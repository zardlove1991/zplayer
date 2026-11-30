<script setup lang="ts">
// 小说书架顶栏动作组件（pageNav.actions 缝，NovelShelf.vue 注册进顶栏）：
// 书架 tab = 导出记录/导出规则/导入规则/导入 TXT；历史 tab = 清空（dialog 确认）。
// 状态经 novel-shelf-ui.ts 模块级单例与页面共享（同 ComicShelfTopActions 模式）；
// 弹窗本体（导出记录列表/导入规则文本框）留在页面，组件只置 showExport/showImport。
import { NIcon, useDialog, useMessage } from 'naive-ui'
import { AddOutline, TrashOutline } from '@vicons/ionicons5'
import {
  useNovelSourceStore,
  useNovelHistoryStore,
} from '@zplayer/shared/novel'
import { scheduleDataSync } from '@/utils/webdav'
import { useNovelShelfUi, triggerImportLocalTxt } from './novel-shelf-ui'

const message = useMessage()
const dialog = useDialog()
const sourceStore = useNovelSourceStore()
const historyStore = useNovelHistoryStore()
const { activeTab, showExport, showImport, importingLocal } = useNovelShelfUi()

function exportRules() {
  const text = sourceStore.exportRules()
  navigator.clipboard.writeText(text).then(() => {
    message.success('规则已复制到剪贴板')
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
  <template v-if="activeTab === 'shelf'">
    <button class="ta-btn" @click="showExport = true">导出记录</button>
    <button class="ta-btn" @click="exportRules">导出规则</button>
    <button class="ta-btn" @click="showImport = true">导入规则</button>
    <button class="ta-btn ta-primary" :disabled="importingLocal" @click="triggerImportLocalTxt">
      <n-icon :component="AddOutline" :size="13" />
      <span>{{ importingLocal ? '导入中…' : '导入 TXT' }}</span>
    </button>
  </template>
  <button
    v-else-if="historyStore.history.length"
    class="ta-btn ta-danger"
    @click="confirmClearHistory"
  >
    <n-icon :component="TrashOutline" :size="13" />
    <span>清空</span>
  </button>
</template>

<style scoped>
/* 顶栏动作按钮：与 tb-controls 图标同高（32px），ghost 形态（ComicShelfTopActions 同族） */
.ta-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border-radius: 9px;
  border: 1px solid var(--border);
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-size: 12.5px;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.15s, border-color 0.15s, color 0.15s;
}
.ta-btn:hover {
  color: var(--text-primary);
  border-color: var(--border-hover);
}
.ta-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.ta-primary {
  background: var(--accent-gradient, var(--accent));
  border-color: transparent;
  color: #fff;
  font-weight: 600;
}
.ta-primary:hover {
  filter: brightness(1.08);
  color: #fff;
}
.ta-danger {
  border-color: color-mix(in oklab, var(--danger) 22%, transparent);
  color: var(--danger);
}
.ta-danger:hover {
  border-color: var(--danger);
  background: color-mix(in oklab, var(--danger) 12%, transparent);
  color: var(--danger);
}
</style>
