<script setup lang="ts">
// 磁力搜索顶栏字段（redesign 收编）：HomeSearchBox 同族顶栏形态（magnet 图标 + 输入 + Enter 键位提示）。
// 经 pageNav.search 缝由页面注册进顶栏；状态与页面共享——useTorrentSearch 状态为模块级单例，
// 字段与 MagnetSearch.vue 各自调 useTorrentSearch() 拿同一份 keyword，输入/回车即触发共享的 search()。
import { onUnmounted } from 'vue'
import { useTorrentSearch } from '@zplayer/shared/torrent-search'

const { keyword, search } = useTorrentSearch()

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
      <path d="m6 15-4-4 6.75-6.77a7.79 7.79 0 0 1 11 11L13 22l-4-4 6.39-6.36a2.14 2.14 0 0 0-3-3L6 15" />
      <path d="m5 8 4 4" />
      <path d="m12 15 4 4" />
    </svg>
    <input
      v-model="keyword"
      type="search"
      placeholder="搜索磁力资源名称，如 Some.Movie.2026…"
      aria-label="磁力搜索"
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
}
.tb-field:focus-within { border-color: var(--accent); box-shadow: 0 0 0 2px var(--accent-bg); }
.tb-field input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; color: var(--text-primary); font: inherit; }
.tb-field input::placeholder { color: var(--text-muted); }
.tb-field kbd { padding: 2px 6px; border-radius: 5px; background: var(--bg-hover); color: var(--text-muted); font-size: 10px; white-space: nowrap; }
</style>
