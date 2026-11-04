<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(defineProps<{
  page: number
  pageCount: number
  loading?: boolean
}>(), {
  loading: false,
})

const emit = defineEmits<{ change: [page: number] }>()

const pages = computed(() => {
  const count = Math.max(1, props.pageCount)
  const current = Math.min(Math.max(1, props.page), count)
  const set = new Set<number>()
  for (let i = current - 2; i <= current + 2; i++) {
    if (i >= 1 && i <= count) set.add(i)
  }
  set.add(1)
  set.add(count)
  return Array.from(set).sort((a, b) => a - b)
})

const visible = computed<Array<number | '...'>>(() => {
  const out: Array<number | '...'> = []
  let prev = 0
  for (const p of pages.value) {
    if (p - prev > 1) out.push('...')
    out.push(p)
    prev = p
  }
  return out
})
</script>

<template>
  <nav class="music-pagination" aria-label="分页">
    <button
      type="button"
      class="pager-btn"
      :disabled="page <= 1 || loading"
      @click="emit('change', page - 1)"
    >
      上一页
    </button>
    <template v-for="(item, index) in visible" :key="index">
      <span v-if="item === '...'" class="pager-ellipsis">…</span>
      <button
        v-else
        type="button"
        class="pager-btn pager-num"
        :class="{ active: item === page }"
        :disabled="item === page || loading"
        @click="emit('change', item)"
      >
        {{ item }}
      </button>
    </template>
    <button
      type="button"
      class="pager-btn"
      :disabled="page >= pageCount || loading"
      @click="emit('change', page + 1)"
    >
      下一页
    </button>
    <span class="pager-info">共 {{ pageCount }} 页</span>
  </nav>
</template>

<style scoped>
.music-pagination {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 5px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}

.pager-btn {
  min-width: 34px;
  height: 30px;
  padding: 0 9px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background 0.14s, color 0.14s;
}
.pager-btn:hover:not(:disabled) {
  color: var(--text-primary);
  background: var(--bg-hover);
}
.pager-btn:disabled {
  color: var(--text-disabled);
  cursor: not-allowed;
}
.pager-btn.active {
  color: var(--text-primary);
  background: var(--accent-bg);
  box-shadow: inset 0 0 0 1px var(--accent);
}
.pager-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.pager-ellipsis {
  padding: 0 2px;
  color: var(--text-muted);
  font-size: 12px;
}

.pager-info {
  margin-left: 6px;
  padding-left: 10px;
  border-left: 1px solid var(--border);
  color: var(--text-muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
</style>
