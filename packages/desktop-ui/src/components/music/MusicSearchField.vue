<script setup lang="ts">
// 音乐搜索顶栏字段（redesign 收编）：输入 + 清除 + Enter 键位提示 + 联想浮层。
// 状态经 useMusicSearchTrigger 总线与页面共享（keyword/hasSubmitted 单例；doSearch 委托页面实现）。
// 联想数据（netease suggest/web；防抖/gen 守卫在 shared useSearchSuggest）由字段自持。
import { onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NIcon } from 'naive-ui'
import { CloseOutline, SearchOutline } from '@vicons/ionicons5'
import { getMusicAdapter, useSearchSuggest } from '@zplayer/shared/music'
import type { MusicSuggestion } from '@zplayer/shared/music'
import { useMusicSearchTrigger } from '@/composables/useMusicSearchTrigger'

const router = useRouter()
const route = useRoute()
const { keyword, hasSubmitted, doSearch } = useMusicSearchTrigger()

// 联想（netease suggest/web；防抖/gen 守卫在 shared useSearchSuggest）
const neteaseAdapter = getMusicAdapter('netease')
const { suggestions, loading: suggestLoading, onInput: onSuggestInput, dismiss: dismissSuggest } = useSearchSuggest(
  kw => neteaseAdapter?.searchSuggest ? neteaseAdapter.searchSuggest(kw) : Promise.resolve([]),
)

const KIND_LABEL: Record<MusicSuggestion['kind'], string> = {
  song: '单曲',
  artist: '歌手',
  album: '专辑',
  playlist: '歌单',
}

/** 联想项点击：单曲→以歌名搜索；歌手→详情页；专辑/歌单→降级名称搜索 */
function onSuggestTap(s: MusicSuggestion) {
  dismissSuggest()
  if (s.kind === 'artist') {
    router.push({ path: '/music/artist', query: { source: 'netease', id: s.id, name: s.name } })
    return
  }
  doSearch(s.name)
}

let debounceTimer: ReturnType<typeof setTimeout> | null = null
onUnmounted(() => {
  if (debounceTimer) clearTimeout(debounceTimer)
})

function onInput() {
  // 再次输入即回到联想态（400ms 自动搜索命中后 hasSubmitted 置真、面板让位结果）
  if (keyword.value.trim()) hasSubmitted.value = false
  onSuggestInput(keyword.value)
  if (debounceTimer) clearTimeout(debounceTimer)
  // 400ms 自动搜索只在 /music/search 宿主页执行：库页等宿主页 searcher=goSearch（导航语义），
  // 逐键停顿自动跳页会打断输入（2026-11-15 真机回归）；宿主页靠 Enter/联想点击显式触发。
  if (route.path === '/music/search') {
    debounceTimer = setTimeout(() => doSearch(), 400)
  }
}

function onEnter() {
  if (debounceTimer) clearTimeout(debounceTimer)
  doSearch()
}

function clearKeyword() {
  keyword.value = ''
  doSearch()
}

</script>

<template>
  <div class="tb-field-wrap">
    <label class="tb-field">
      <n-icon :size="16" class="field-icon"><SearchOutline /></n-icon>
      <input
        v-model="keyword"
        type="text"
        placeholder="搜索歌曲、歌手、专辑"
        aria-label="搜索歌曲、歌手、专辑"
        @input="onInput"
        @keydown.enter="onEnter"
      >
      <button v-if="keyword" class="field-clear" aria-label="清空关键词" @click="clearKeyword">
        <n-icon :size="13"><CloseOutline /></n-icon>
      </button>
      <kbd>Enter</kbd>
    </label>

    <!-- 输入态联想浮层（对齐 mygo：第一项固定「搜索 'q'」，其后按网易权重序） -->
    <div v-if="keyword.trim() && !hasSubmitted" class="suggest-panel">
      <div class="suggest-item" @click="doSearch(keyword)">
        <span class="suggest-main">搜索“{{ keyword.trim() }}”</span>
      </div>
      <div v-if="suggestLoading" class="suggest-item suggest-muted">正在联想…</div>
      <div
        v-for="s in suggestions"
        :key="s.kind + s.id"
        class="suggest-item"
        @click="onSuggestTap(s)"
      >
        <span class="suggest-main">{{ s.name }}</span>
        <span v-if="s.detail" class="suggest-sub">{{ s.detail }}</span>
        <span class="suggest-kind">{{ KIND_LABEL[s.kind] }}</span>
      </div>
      <div v-if="!suggestLoading && !suggestions.length" class="suggest-item suggest-muted">暂无联想</div>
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

/* 联想浮层（自页内搜索条整体搬迁，锚定顶栏字段下缘） */
.suggest-panel {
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
.suggest-item { display: flex; align-items: center; gap: 12px; padding: 9px 16px; cursor: pointer; }
.suggest-item:hover { background: var(--bg-hover); }
.suggest-main { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; color: var(--text-primary); }
.suggest-sub { font-size: 11px; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 200px; }
.suggest-kind { flex-shrink: 0; padding: 2px 7px; border-radius: 5px; background: var(--bg-active); color: var(--text-muted); font-size: 10.5px; }
.suggest-muted { color: var(--text-muted); font-size: 12px; }
</style>
