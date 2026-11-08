<script setup lang="ts">
import { computed, ref } from 'vue'
import { NIcon, useMessage } from 'naive-ui'
import { TimeOutline, ArrowForward } from '@vicons/ionicons5'
import { maintainReadingCaches } from '@/utils/cache-maintenance'
import { useCachePolicyStore } from '@/stores/cache-policy'
import { useNovelCacheStore } from '@/stores/novel-cache'
import { useComicCacheStore } from '@/stores/comic-cache'

/**
 * 全局缓存·清理建议卡（对齐设计稿 Cleanup Advice）：
 * 按当前 TTL 策略估算「立即清理」可回收的过期阅读缓存（书级近似）。
 * 立即清理按钮（原 CachePolicyCard 的动作迁到这里，策略卡只留设置）。
 */
const message = useMessage()
const policyStore = useCachePolicyStore()
const novelStore = useNovelCacheStore()
const comicStore = useComicCacheStore()
const cleaning = ref(false)
const emit = defineEmits<{ cleaned: [] }>()

/** 按 TTL 估算过期书（lastAccessedAt 缺省时退回 updatedAt；0=关闭 TTL 不估算） */
const advice = computed(() => {
  const ttl = policyStore.ttlDays
  if (!ttl) return { count: 0, bytes: 0 }
  const cutoff = Date.now() - ttl * 24 * 60 * 60 * 1000
  let count = 0
  let bytes = 0
  for (const b of [...novelStore.cachedBooks, ...comicStore.cachedBooks]) {
    const at = b.lastAccessedAt || b.updatedAt
    if (at && at < cutoff) {
      count++
      bytes += b.totalBytes
    }
  }
  return { count, bytes }
})

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unitIndex = 0
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024
    unitIndex++
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unitIndex]}`
}

async function cleanNow() {
  if (cleaning.value) return
  cleaning.value = true
  try {
    const result = await maintainReadingCaches({
      ttlDays: policyStore.ttlDays,
      maxBytes: policyStore.maxBytes,
    })
    const summary = `清理 ${result.removedCount} 章 / ${formatBytes(result.removedBytes)}`
      + (result.removedOrphanDirs ? `，孤儿目录 ${result.removedOrphanDirs} 个` : '')
    policyStore.recordRun(summary)
    message.success(summary || '缓存已是最新')
    emit('cleaned')
  }
  catch (error: unknown) {
    message.error(error instanceof Error ? error.message : '缓存清理失败')
  }
  finally {
    cleaning.value = false
  }
}
</script>

<template>
  <section class="advice-card">
    <div class="advice-head">
      <span class="advice-title">清理建议</span>
      <span class="advice-potential" :class="{ 'advice-potential--empty': !advice.bytes }">
        {{ advice.bytes ? `可释放 ${formatBytes(advice.bytes)}` : '暂无可释放' }}
      </span>
    </div>

    <div class="advice-row">
      <n-icon :size="14" class="advice-icon"><TimeOutline /></n-icon>
      <span class="advice-label">过期阅读缓存</span>
      <span class="advice-spacer"></span>
      <span class="advice-meta">{{ advice.count }} 项 · {{ formatBytes(advice.bytes) }}</span>
    </div>

    <p class="advice-hint">按当前 TTL（{{ policyStore.ttlDays || '不限' }} 天）估算，仅统计小说与漫画。</p>

    <button
      class="advice-clean"
      :disabled="!advice.bytes || cleaning"
      @click="cleanNow"
    >
      {{ cleaning ? '清理中…' : '立即清理' }}
      <n-icon :size="12"><ArrowForward /></n-icon>
    </button>
  </section>
</template>

<style scoped>
.advice-card {
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.advice-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.advice-title {
  font-size: 15px;
  font-weight: 700;
  color: var(--text-primary);
}

.advice-potential { font-size: 12px; font-weight: 600; color: #34D399; white-space: nowrap; }
.advice-potential--empty { color: var(--text-muted); font-weight: 400; }

.advice-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.advice-icon { color: var(--text-muted); flex-shrink: 0; }

.advice-label {
  font-size: 12.5px;
  color: var(--text-secondary);
  white-space: nowrap;
}

.advice-spacer { flex: 1; min-width: 8px; }

.advice-meta {
  font-size: 11.5px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.advice-hint {
  margin: 0;
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.5;
}

.advice-clean {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 34px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12.5px;
  font-weight: 600;
  font-family: var(--font-body);
  cursor: pointer;
  transition: all var(--duration-fast, 150ms);
}

.advice-clean:hover:not(:disabled) {
  color: var(--text-primary);
  border-color: var(--border-hover);
}

.advice-clean:disabled { opacity: 0.4; cursor: not-allowed; }
</style>
