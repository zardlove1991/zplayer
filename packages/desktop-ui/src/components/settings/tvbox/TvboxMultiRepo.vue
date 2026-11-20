<script setup lang="ts">
// 多仓配置子项勾选面板（OD tvbox-import.html #multi-repo-panel）：
// parseTvboxConfig 判定 kind=multi 后展开，勾选的条目作为独立订阅分别添加。
import { ref } from 'vue'
import { NIcon } from 'naive-ui'
import { CheckmarkOutline } from '@vicons/ionicons5'
import type { TvboxMultiRepoEntry } from '@zplayer/shared/tvbox'

defineOptions({ name: 'TvboxMultiRepo' })

defineProps<{
  entries: TvboxMultiRepoEntry[]
}>()

const emit = defineEmits<{
  add: [urls: string[]]
  cancel: []
}>()

const selected = ref<string[]>([])

function toggle(url: string) {
  selected.value = selected.value.includes(url)
    ? selected.value.filter(u => u !== url)
    : [...selected.value, url]
}
</script>

<template>
  <div class="multi">
    <div class="multi-head">
      <h3>检测到多仓配置</h3>
      <span class="multi-count">{{ entries.length }} 个子配置</span>
      <p>勾选要加入的项，它们会作为独立订阅分别同步；共享爬虫引擎的源无需重复处理。</p>
    </div>
    <div class="multi-list">
      <button
        v-for="e in entries"
        :key="e.url"
        class="multi-item"
        type="button"
        :aria-pressed="selected.includes(e.url)"
        @click="toggle(e.url)"
      >
        <span class="multi-check"><n-icon :size="12"><CheckmarkOutline /></n-icon></span>
        <span class="multi-text">
          <strong :title="e.name ?? e.url">{{ e.name ?? e.url }}</strong>
          <span :title="e.url">{{ e.url }}</span>
        </span>
      </button>
    </div>
    <div class="multi-actions">
      <button class="rz-cta multi-add" type="button" :disabled="!selected.length" @click="emit('add', selected)">
        添加所选 · {{ selected.length }}
      </button>
      <button class="rz-ghost" type="button" @click="emit('cancel')">取消</button>
    </div>
  </div>
</template>

<style scoped>
.multi { margin-top: 20px; padding-top: 16px; border-top: 1px solid var(--border); }
.multi-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.multi-head h3 { margin: 0; font-size: 13px; font-weight: 600; }
.multi-count {
  height: 20px;
  padding: 0 8px;
  display: inline-flex;
  align-items: center;
  border-radius: 999px;
  background: var(--accent-bg);
  border: 1px solid color-mix(in oklab, var(--accent) 36%, transparent);
  color: var(--accent-text);
  font-family: var(--font-mono, monospace);
  font-size: 10px;
}
.multi-head p { flex-basis: 100%; margin: 2px 0 0; font-size: 11.5px; line-height: 1.65; color: var(--text-muted); }

.multi-list { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 12px; }
.multi-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-base);
  text-align: left;
  cursor: pointer;
  transition: border-color var(--duration-fast) var(--ease-out), background var(--duration-fast) var(--ease-out);
}
.multi-item:hover { border-color: var(--border-hover); }
.multi-item[aria-pressed="true"] {
  border-color: color-mix(in oklab, var(--accent) 36%, transparent);
  background: var(--accent-bg);
}
.multi-check {
  width: 16px;
  height: 16px;
  border: 1px solid var(--border-hover);
  border-radius: var(--radius-xs);
  display: grid;
  place-items: center;
  color: transparent;
  flex: none;
  margin-top: 1px;
}
.multi-item[aria-pressed="true"] .multi-check {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--on-primary, #fff);
}
.multi-text { min-width: 0; }
.multi-text strong {
  display: block;
  font-size: 11.5px;
  font-weight: 550;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.multi-item[aria-pressed="true"] .multi-text strong { color: var(--text-primary); }
.multi-text span {
  display: block;
  font-family: var(--font-mono, monospace);
  font-size: 9.5px;
  color: var(--text-muted);
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.multi-actions { display: flex; align-items: center; gap: 12px; margin-top: 16px; }
.multi-add { height: 38px; min-width: 132px; font-size: 12px; }

@media (max-width: 720px) {
  .multi-list { grid-template-columns: 1fr; }
}
</style>