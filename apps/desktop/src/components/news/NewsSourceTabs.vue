<script setup lang="ts">
import type { NewsSourceStatus } from '@zplayer/shared/news'

// 源导航栏：分组（热榜 / 订阅）+ 运行状态点。纯展示组件：props 进、events 出。
defineProps<{
  groups: { label: string, tabs: { key: string, label: string, status?: NewsSourceStatus }[] }[]
  activeKey: string
}>()

const emit = defineEmits<{
  (e: 'select', key: string): void
}>()
</script>

<template>
  <nav class="news-rail" aria-label="新闻源导航">
    <div v-for="group in groups" :key="group.label" class="news-rail__group">
      <div class="news-rail__group-label">{{ group.label }}</div>
      <button
        v-for="tab in group.tabs"
        :key="tab.key"
        type="button"
        class="news-rail__item"
        :class="{ 'news-rail__item--active': tab.key === activeKey }"
        :aria-current="tab.key === activeKey ? 'page' : undefined"
        @click="emit('select', tab.key)"
      >
        <span class="news-rail__dot" :class="`news-rail__dot--${tab.status ?? 'idle'}`" aria-hidden="true" />
        <span class="news-rail__label">{{ tab.label }}</span>
      </button>
    </div>
  </nav>
</template>

<style scoped>
.news-rail {
  width: 188px;
  flex-shrink: 0;
  overflow-y: auto;
  padding: 4px 12px 16px 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.news-rail__group {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.news-rail__group-label {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.08em;
  color: var(--text-muted);
  padding: 0 10px 6px;
  user-select: none;
}

.news-rail__item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 10px;
  border: none;
  border-radius: var(--radius-sm);
  background: none;
  cursor: pointer;
  font-size: 13px;
  color: var(--text-secondary);
  text-align: left;
  font-family: inherit;
  transition: background 0.15s ease, color 0.15s ease;
}

.news-rail__item:hover { background: var(--bg-hover); color: var(--text-primary); }
.news-rail__item:focus-visible { outline: 2px solid var(--accent); outline-offset: -1px; }
.news-rail__item--active {
  background: var(--accent-bg);
  color: var(--accent);
  font-weight: 600;
}

.news-rail__dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
  background: color-mix(in oklab, var(--text-muted) 40%, transparent);
}
.news-rail__dot--loading {
  background: var(--accent);
  animation: news-dot-pulse 1.1s ease-in-out infinite;
}
.news-rail__dot--error { background: var(--danger); }
.news-rail__dot--ready { background: color-mix(in oklab, var(--success) 55%, transparent); }

@keyframes news-dot-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.3; }
}

@media (prefers-reduced-motion: reduce) {
  .news-rail__item, .news-rail__dot--loading { transition: none; animation: none; }
}
</style>
