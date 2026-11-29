<script setup lang="ts">
// 片库顶栏动作组件（pageNav.actions 缝，Library.vue 注册进顶栏）：
// 排序下拉（收藏 tab）+ 清空收藏/清空历史（随 activeTab 变标签）+ 确认弹窗。
// 状态经 library-ui.ts 模块级单例与页面共享——组件渲染在顶栏（App.vue），
// 与页面是兄弟组件，模块级 ref 是唯一互通通道（PanSearchField 同模式）。
import { ref, computed } from 'vue'
import { NIcon, NModal } from 'naive-ui'
import { TrashOutline, ChevronDownOutline } from '@vicons/ionicons5'
import { useFavoriteStore, useHistoryStore } from '@zplayer/shared/video'
import { scheduleDataSync } from '@/utils/webdav'
import { useLibraryUi } from './library-ui'

const favoriteStore = useFavoriteStore()
const historyStore = useHistoryStore()
const { activeTab, sortMode } = useLibraryUi()

const showClearModal = ref(false)

const headerTitle = computed(() => (activeTab.value === 'favorites' ? '收藏' : '观看历史'))
const activeCount = computed(() =>
  activeTab.value === 'favorites' ? favoriteStore.favorites.length : historyStore.history.length,
)

function confirmClear() {
  if (activeTab.value === 'favorites') favoriteStore.clearFavorites()
  else historyStore.clearHistory()
  scheduleDataSync()
  showClearModal.value = false
}

/** 排序下拉仅收藏 tab 且有收藏时出现（与旧页头一致） */
const showSort = computed(() => activeTab.value === 'favorites' && favoriteStore.favorites.length > 0)
</script>

<template>
  <span v-if="showSort" class="select-wrap">
    <select v-model="sortMode" aria-label="排序方式">
      <option value="recent">最近收藏</option>
      <option value="title">按名称</option>
    </select>
    <n-icon :size="14" class="sel-chev"><ChevronDownOutline /></n-icon>
  </span>
  <button v-if="activeCount" class="btn-danger-ghost" @click="showClearModal = true">
    <n-icon :size="14"><TrashOutline /></n-icon>
    <span>清空{{ activeTab === 'favorites' ? '收藏' : '历史' }}</span>
  </button>

  <n-modal v-model:show="showClearModal" preset="dialog" :title="`清空${headerTitle}`" positive-text="确认清空" negative-text="取消" @positive-click="confirmClear" @negative-click="showClearModal = false">
    <p style="color: var(--text-secondary); margin: 0;">确定要清空所有{{ headerTitle }}记录吗？此操作不可恢复。</p>
  </n-modal>
</template>

<style scoped>
/* 顶栏动作组件：与 tb-controls 图标同高（32px），ghost 形态 */
.select-wrap {
  position: relative;
  display: flex;
  align-items: center;
}
.select-wrap select {
  appearance: none;
  -webkit-appearance: none;
  height: 32px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: 9px;
  font-size: 12.5px;
  padding: 0 30px 0 12px;
  color: var(--text-secondary);
  cursor: pointer;
}
.select-wrap select:hover {
  border-color: var(--border-hover);
  color: var(--text-primary);
}
.sel-chev {
  position: absolute;
  right: 9px;
  pointer-events: none;
  color: var(--text-muted);
}
.btn-danger-ghost {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 32px;
  padding: 0 12px;
  border-radius: 9px;
  border: 1px solid color-mix(in oklab, var(--danger) 22%, transparent);
  color: var(--danger);
  font-size: 12.5px;
  background: transparent;
  cursor: pointer;
  transition: background 0.15s, border-color 0.15s, color 0.15s;
}
.btn-danger-ghost:hover {
  border-color: var(--danger);
  background: color-mix(in oklab, var(--danger) 12%, transparent);
}
</style>
