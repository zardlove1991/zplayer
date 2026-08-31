<script setup lang="ts">
// 从 desktop music/MusicTabs.vue 复制改名的通用 tab 条（Home 分类 / Favorites 收藏历史复用）。
// TV 化：button 加 v-tv-focus；hover 态保留 + .tv-focused 态。
defineProps<{
  tabs: { key: string; label: string; count?: number }[]
  modelValue: string
}>()

const emit = defineEmits<{ 'update:modelValue': [key: string] }>()
</script>

<template>
  <div class="tv-tabs" role="tablist">
    <button
      v-for="tab in tabs"
      :key="tab.key"
      type="button"
      role="tab"
      v-tv-focus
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
.tv-tabs {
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
.tv-tabs::-webkit-scrollbar {
  display: none;
}
.tv-tabs button {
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
.tv-tabs button.active {
  color: var(--text-primary);
  background: var(--bg-elevated);
  box-shadow: 0 1px 6px rgba(0, 0, 0, 0.25);
}
.tv-tabs button:hover,
.tv-tabs button.tv-focused {
  color: var(--text-primary);
  background: var(--bg-hover);
}
.tv-tabs button.active .tab-count { color: var(--accent); }
.tab-count {
  font-size: 11px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}
</style>
