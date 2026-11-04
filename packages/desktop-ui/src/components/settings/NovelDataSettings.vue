<!-- 小说数据管理 section（原 Settings.vue 内联块，2026-10 桌面壳减重抽组件：纯搬运） -->
<script setup lang="ts">
import { NButton, useMessage } from 'naive-ui'
import {
  useNovelBookshelfStore, useNovelHistoryStore, useNovelSourceStore,
} from '@zplayer/shared/novel'
import { scheduleDataSync } from '../../utils/webdav'

defineOptions({ name: 'NovelDataSettings' })

const message = useMessage()
const novelBookshelf = useNovelBookshelfStore()
const novelHistory = useNovelHistoryStore()
const novelSource = useNovelSourceStore()

// === 小说书源规则管理 ===
function clearNovelCustomRules() {
  novelSource.clearCustomRules()
  scheduleDataSync()
  message.success('已清除全部自定义书源')
}

// === 小说数据清理 ===
function clearNovelBookshelf() {
  novelBookshelf.clearAll()
  scheduleDataSync()
  message.success('已清空书架')
}
function clearNovelHistory() {
  novelHistory.clearHistory()
  scheduleDataSync()
  message.success('已清除小说历史')
}
</script>

<template>
  <div class="settings-panel">
    <h2 class="panel-title font-display">小说数据管理</h2>

    <section class="setting-section">
      <h3 class="section-title">自定义书源</h3>
      <div class="set-row">
        <span class="set-text">{{ novelSource.customRules.length }} 个自定义规则</span>
        <n-button size="small" type="error" ghost :disabled="!novelSource.customRules.length" @click="clearNovelCustomRules">全部清除</n-button>
      </div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">书架</h3>
      <div class="set-row">
        <span class="set-text">{{ novelBookshelf.books.length }} 本书</span>
        <n-button size="small" type="error" ghost :disabled="!novelBookshelf.books.length" @click="clearNovelBookshelf">清空</n-button>
      </div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">阅读历史</h3>
      <div class="set-row">
        <span class="set-text">{{ novelHistory.history.length }} 条记录</span>
        <n-button size="small" type="error" ghost :disabled="!novelHistory.history.length" @click="clearNovelHistory">清除</n-button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.settings-panel { padding: 4px 8px; max-width: 680px; }
.panel-title { font-size: 24px; font-weight: 800; color: var(--text-primary); margin: 0 0 28px; letter-spacing: -0.02em; }

.setting-section { margin-bottom: 32px; }
.section-title { font-size: 14px; font-weight: 600; color: var(--text-secondary); margin: 0 0 14px; }

.set-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 0;
  border-bottom: 1px solid var(--border);
}
.set-text { font-size: 13px; color: var(--text-primary); }
</style>
