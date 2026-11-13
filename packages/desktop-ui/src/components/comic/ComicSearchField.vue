<script setup lang="ts">
// 漫画搜索顶栏字段（redesign 收编）：HomeSearchBox 同族形态（图标 + 输入 + Enter 键位提示）。
// 状态经 useComicSearchTrigger 总线与页面共享（keyword/searched 单例；doSearch 委托页面实现）。
import { useComicSearchTrigger } from '@/composables/useComicSearchTrigger'

const { keyword, doSearch } = useComicSearchTrigger()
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
      placeholder="漫画名 / 作者…"
      aria-label="漫画搜索"
      @keydown.enter="doSearch()"
    >
    <kbd>Enter</kbd>
  </label>
</template>

<style scoped>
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
