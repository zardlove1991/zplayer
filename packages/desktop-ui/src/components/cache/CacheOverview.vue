<script setup lang="ts">
import { computed } from 'vue'

/**
 * 全局缓存·存储概览卡（对齐设计稿 Storage Overview）：
 * 左 = 大数值 + 容量行；中 = 四类分段条 + 图例；右 = 任务统计列（左描边）。
 * 数据由父组件注入（真实 store 汇总），本组件纯渲染。
 */
const props = defineProps<{
  totalBytes: number
  diskTotalBytes: number
  diskFreeBytes: number
  segments: { key: string, label: string, bytes: number, color: string }[]
  stats: { label: string, value: number, tone: 'busy' | 'idle' | 'ok' }[]
}>()

function formatBytes(n: number): string {
  if (!n) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let i = 0
  let v = n
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`
}

/** 大数值 + 单位拆分（0 B 时值 '0' 单位 'B'） */
const bigValue = computed(() => {
  if (!props.totalBytes) return { value: '0', unit: 'B' }
  const units = ['B', 'KB', 'MB', 'GB']
  let i = 0
  let v = props.totalBytes
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return { value: v >= 100 ? Math.round(v).toString() : v.toFixed(1), unit: units[i] }
})

/** 分类分段：字节占比（总占用为 0 时整条空轨） */
const segs = computed(() => {
  const list = props.segments
  const total = list.reduce((sum, s) => sum + s.bytes, 0)
  if (!total) return []
  return list
    .filter(s => s.bytes > 0)
    .map(s => ({ ...s, pct: (s.bytes / total) * 100 }))
})
</script>

<template>
  <section class="cache-overview">
    <div class="storage-main">
      <span class="storage-eyebrow">ZPLAYER 缓存占用</span>
      <div class="storage-value-row">
        <span class="storage-value">{{ bigValue.value }}</span>
        <span class="storage-unit">{{ bigValue.unit }}</span>
      </div>
      <span class="storage-capacity">
        磁盘总容量 {{ diskTotalBytes ? formatBytes(diskTotalBytes) : '--' }} · 剩余 {{ diskFreeBytes ? formatBytes(diskFreeBytes) : '--' }}
      </span>
    </div>

    <div class="storage-usage">
      <div class="usage-bar">
        <div
          v-for="s in segs"
          :key="s.key"
          class="usage-seg"
          :style="{ width: `${s.pct}%`, background: s.color }"
        ></div>
      </div>
      <div class="usage-legend">
        <span v-for="s in props.segments" :key="s.key" class="legend-item">
          <span class="legend-dot" :style="{ background: s.color }"></span>
          {{ s.label }} <span class="legend-value">{{ s.bytes ? formatBytes(s.bytes) : '0 B' }}</span>
        </span>
      </div>
    </div>

    <div class="task-stats">
      <div v-for="s in props.stats" :key="s.label" class="task-stat">
        <span class="stat-label">{{ s.label }}</span>
        <span class="stat-value" :class="`stat-value--${s.tone}`">{{ s.value }} 项</span>
      </div>
    </div>
  </section>
</template>

<style scoped>
.cache-overview {
  display: flex;
  align-items: center;
  gap: 26px;
  padding: 20px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: 14px;
}

.storage-main {
  width: 250px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.storage-eyebrow {
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.08em;
  color: var(--text-muted);
}

.storage-value-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.storage-value {
  font-size: 28px;
  font-weight: 700;
  line-height: 1.1;
  color: var(--text-primary);
  font-variant-numeric: tabular-nums;
}

.storage-unit {
  font-size: 13px;
  color: var(--text-secondary);
}

.storage-capacity {
  font-size: 11.5px;
  color: var(--text-muted);
  white-space: nowrap;
}

.storage-usage {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.usage-bar {
  display: flex;
  gap: 3px;
  height: 10px;
  border-radius: 5px;
  background: var(--bg-elevated);
  overflow: hidden;
}

.usage-seg {
  height: 100%;
  transition: width 0.3s ease;
}

.usage-legend {
  display: flex;
  align-items: center;
  gap: 18px;
  flex-wrap: wrap;
}

.legend-item {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
}

.legend-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
}

.legend-value {
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.task-stats {
  flex-shrink: 0;
  width: 190px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  border-left: 1px solid var(--border);
  padding-left: 24px;
}

.task-stat {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.stat-label {
  font-size: 12.5px;
  color: var(--text-muted);
  white-space: nowrap;
}

.stat-value {
  font-size: 12.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.stat-value--busy { color: var(--accent); }
.stat-value--idle { color: var(--text-secondary); }
.stat-value--ok { color: #34D399; }

@media (max-width: 1240px) {
  .cache-overview { flex-wrap: wrap; }
  .storage-usage { flex-basis: 100%; order: 3; }
  .task-stats {
    border-left: 0;
    padding-left: 0;
    width: auto;
    flex-direction: row;
    gap: 24px;
    margin-left: auto;
  }
}
</style>
