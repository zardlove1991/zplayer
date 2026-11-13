<script setup lang="ts">
// 网盘搜索顶栏字段（redesign 收编）：HomeSearchBox 同族顶栏形态（图标 + 输入 + Enter 键位提示）。
// 经 pageNav.search 缝由页面注册进顶栏；状态与页面共享——usePanSearch 状态为模块级单例，
// 字段与 PanSearch.vue 各自调 usePanSearch() 拿同一份 keyword，输入/回车即触发共享的 search()。
import { onUnmounted } from 'vue'
import { usePanSearch } from '@zplayer/shared/pan'

const { keyword, search } = usePanSearch()

let debounceTimer: ReturnType<typeof setTimeout> | null = null
onUnmounted(() => {
  if (debounceTimer) clearTimeout(debounceTimer)
})

function onInput() {
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => search(), 400)
}

function onEnter() {
  if (debounceTimer) clearTimeout(debounceTimer)
  search()
}
</script>

<template>
  <label class="tb-field">
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <circle cx="11" cy="11" r="8" />
      <path d="m21 21-4.3-4.3" />
    </svg>
    <input
      v-model="keyword"
      type="search"
      placeholder="搜索网盘资源，回车开始聚合…"
      aria-label="网盘搜索"
      @input="onInput"
      @keydown.enter="onEnter"
    >
    <kbd>Enter</kbd>
  </label>
</template>

<style scoped>
/* 与 HomeSearchBox 同族：顶栏字段 36px 高、radius 10、focus accent 描边 */
.tb-field {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 0 1 430px;
  min-width: 200px;
  height: 36px;
  padding: 0 12px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg-elevated);
  color: var(--text-muted);
}
.tb-field:focus-within { border-color: var(--accent); box-shadow: 0 0 0 2px var(--accent-bg); }
.tb-field input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; color: var(--text-primary); font: inherit; }
.tb-field input::placeholder { color: var(--text-muted); }
.tb-field kbd { padding: 2px 6px; border-radius: 5px; background: var(--bg-hover); color: var(--text-muted); font-size: 10px; white-space: nowrap; }
</style>
