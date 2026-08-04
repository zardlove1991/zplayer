<script setup lang="ts">
defineProps<{
  tabs: { key: string; label: string; count?: number }[]
  modelValue: string
}>()

const emit = defineEmits<{ 'update:modelValue': [key: string] }>()
</script>

<template>
  <div class="music-tabs" role="tablist">
    <button
      v-for="tab in tabs"
      :key="tab.key"
      type="button"
      role="tab"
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
.music-tabs {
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
.music-tabs::-webkit-scrollbar {
  display: none;
}
.music-tabs button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  padding: 7px 14px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}
.music-tabs button:hover {
  color: var(--text-primary);
  background: var(--bg-hover);
}
.music-tabs button.active {
  color: var(--text-primary);
  background: var(--bg-elevated);
  box-shadow: 0 1px 6px rgba(0, 0, 0, 0.25);
}
.music-tabs button.active .tab-count { color: var(--accent); }
.music-tabs button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
.tab-count {
  font-size: 11px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}
</style>
