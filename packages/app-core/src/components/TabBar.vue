<script setup lang="ts">
// 通用 tab 条（desktop MusicTabs 与 tv TvTabs 的统一版，两端 79 行几乎相同）。
// TV 化要点：button 加 data-tv-focus 属性（焦点引擎按 [data-tv-focus] 选取，
// desktop 端该属性无副作用，无需注册 no-op 指令）；hover 态保留 + .tv-focused 态
// （desktop 无元素会获得该 class，选择器为空匹配，零副作用）。
// 尺寸取 TV 版（8px 16px / 13.5px）：对桌面端视觉影响极小，遥控器目标更大。
defineProps<{
  tabs: { key: string; label: string; count?: number }[]
  modelValue: string
}>()

const emit = defineEmits<{ 'update:modelValue': [key: string] }>()
</script>

<template>
  <div class="tab-bar" role="tablist">
    <button
      v-for="tab in tabs"
      :key="tab.key"
      type="button"
      role="tab"
      data-tv-focus
      :aria-selected="modelValue === tab.key"
      :class="{ active: modelValue === tab.key }"
      @click="emit('update:modelValue', tab.key)"
    >
      <span>{{ tab.label }}</span>
      <span v-if="tab.count != null && tab.count > 0" class="tab-count">{{ tab.count }}</span>
    </button>
  </div>
</template>

<style scoped>
.tab-bar {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 3px;
  max-width: 100%;
  overflow-x: auto;
  scrollbar-width: none;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}
.tab-bar::-webkit-scrollbar {
  display: none;
}
.tab-bar button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  padding: 8px 16px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  font-size: 13.5px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}
.tab-bar button:hover,
.tab-bar button.tv-focused {
  color: var(--text-primary);
  background: var(--bg-hover);
}
.tab-bar button.active {
  color: var(--text-primary);
  background: var(--bg-elevated);
  box-shadow: 0 1px 6px rgba(0, 0, 0, 0.25);
}
.tab-bar button.active .tab-count { color: var(--accent); }
.tab-bar button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
.tab-count {
  font-size: 11px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}
</style>
