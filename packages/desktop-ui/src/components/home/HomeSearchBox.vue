<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'

const keyword = ref('')
const inputRef = ref<HTMLInputElement | null>(null)
const router = useRouter()
const route = useRoute()

function submit() {
  const q = keyword.value.trim()
  if (q) router.push({ path: '/search', query: { q } })
}

// 全局快捷键：非首页先回首页，导航落定后再聚焦（组件常驻 v-show，跨路由可用）
async function onShortcut(event: KeyboardEvent) {
  if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k') return
  event.preventDefault()
  if (route.name !== 'Home') await router.push('/')
  await nextTick()
  inputRef.value?.focus()
}
onMounted(() => document.addEventListener('keydown', onShortcut))
onBeforeUnmount(() => document.removeEventListener('keydown', onShortcut))
</script>

<template>
  <label class="home-search">
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" /></svg>
    <input ref="inputRef" v-model="keyword" type="search" placeholder="搜索影片、音乐、漫画、小说…" aria-label="全站搜索" @keydown.enter="submit">
    <kbd>Ctrl K</kbd>
  </label>
</template>

<style scoped>
.home-search { display: flex; align-items: center; gap: 8px; flex: 0 1 300px; min-width: 160px; height: 36px; padding: 0 12px; border: 1px solid var(--border); border-radius: 10px; background: var(--bg-elevated); color: var(--text-muted); }
.home-search:focus-within { border-color: var(--accent); box-shadow: 0 0 0 2px var(--accent-bg); }
.home-search input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; color: var(--text-primary); font: inherit; }
.home-search kbd { padding: 2px 6px; border-radius: 5px; background: var(--bg-hover); color: var(--text-muted); font-size: 10px; white-space: nowrap; }
</style>
