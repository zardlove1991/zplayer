<script setup lang="ts">
// 影视搜索顶栏字段（redesign 收编）：HomeSearchBox 同族形态（图标 + 输入 + Enter 键位提示）+ 联想浮层。
// 状态经 useVideoSearchTrigger 总线与页面共享（keyword 单例；handleSearch 委托页面实现）。
// 联想数据（豆瓣/爱奇艺 association，300ms 防抖 + seq 守卫）由字段自持。
import { onUnmounted, ref } from 'vue'
import { NIcon } from 'naive-ui'
import { CloseOutline, SearchOutline } from '@vicons/ionicons5'
import { fetchAssociations } from '@zplayer/shared/video'
import type { AssociationItem } from '@zplayer/shared/video'
import { useVideoSearchTrigger } from '@/composables/useVideoSearchTrigger'

const { keyword, handleSearch } = useVideoSearchTrigger()

// ── 搜索联想（AssociationItem 的展示字段是 keyword，豆瓣 title/爱奇艺 name 都映射到它）──
const suggestions = ref<AssociationItem[]>([])
const showSuggestions = ref(false)
let suggestionTimer: ReturnType<typeof setTimeout> | null = null
let suggestionSeq = 0

async function onKeywordInput() {
  const q = keyword.value.trim()
  if (suggestionTimer) clearTimeout(suggestionTimer)
  if (!q) { suggestions.value = []; showSuggestions.value = false; return }
  suggestionTimer = setTimeout(async () => {
    const seq = ++suggestionSeq
    try {
      const list = await fetchAssociations(q)
      if (seq !== suggestionSeq) return
      suggestions.value = list
      showSuggestions.value = list.length > 0
      return
    }
    catch {
      // 联想失败静默（不阻塞输入）
      suggestions.value = []
      showSuggestions.value = false
    }
  }, 300)
}

function closeSuggestions() {
  showSuggestions.value = false
  if (suggestionTimer) { clearTimeout(suggestionTimer); suggestionTimer = null }
}

// 阻止 mousedown 默认行为：否则先触发 input blur → 浮层卸载 → click 落空
function onSuggestionMousedown(e: MouseEvent) {
  e.preventDefault()
}

function selectSuggestion(kw: string) {
  keyword.value = kw
  closeSuggestions()
  handleSearch()
}

function onEnter() {
  closeSuggestions()
  handleSearch()
}

function clearKeyword() {
  keyword.value = ''
  closeSuggestions()
}
</script>

<template>
  <div class="tb-field-wrap">
    <label class="tb-field">
      <n-icon :size="15" class="field-icon"><SearchOutline /></n-icon>
      <input
        v-model="keyword"
        type="text"
        placeholder="搜索影片名、演员…"
        aria-label="影视搜索"
        @input="onKeywordInput"
        @keydown.enter="onEnter"
      >
      <button v-if="keyword" class="field-clear" aria-label="清空关键词" @click="clearKeyword">
        <n-icon :size="13"><CloseOutline /></n-icon>
      </button>
      <kbd>Enter</kbd>
    </label>

    <!-- 联想浮层（豆瓣/爱奇艺 association） -->
    <div v-if="showSuggestions && suggestions.length" class="suggestion-dropdown">
      <div
        v-for="s in suggestions"
        :key="s.keyword"
        class="suggestion-item"
        @mousedown.prevent="onSuggestionMousedown"
        @click="selectSuggestion(s.keyword)"
      >
        <span class="suggestion-text">{{ s.keyword }}</span>
        <span v-if="s.remarks" class="suggestion-remarks">{{ s.remarks }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tb-field-wrap { position: relative; display: flex; flex: 0 1 430px; min-width: 200px; }
.tb-field {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 36px;
  padding: 0 12px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg-elevated);
  color: var(--text-muted);
}
.tb-field:focus-within { border-color: var(--accent); box-shadow: 0 0 0 2px var(--accent-bg); }
.field-icon { color: var(--accent-text); flex-shrink: 0; }
.tb-field input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; color: var(--text-primary); font: inherit; }
.tb-field input::placeholder { color: var(--text-muted); }
.field-clear {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: 0;
  border-radius: 50%;
  background: var(--bg-active);
  color: var(--text-muted);
  cursor: pointer;
}
.field-clear:hover { color: var(--text-primary); }
.tb-field kbd { padding: 2px 6px; border-radius: 5px; background: var(--bg-hover); color: var(--text-muted); font-size: 10px; white-space: nowrap; }

/* 联想浮层（锚定顶栏字段下缘；z-index 盖过内容区） */
.suggestion-dropdown {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  right: 0;
  z-index: 40;
  max-height: 320px;
  overflow-y: auto;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.35);
  padding: 6px 0;
}
.suggestion-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 9px 16px;
  cursor: pointer;
}
.suggestion-item:hover { background: var(--bg-hover); }
.suggestion-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; color: var(--text-primary); }
.suggestion-remarks { flex-shrink: 0; font-size: 11px; color: var(--text-muted); }
</style>
