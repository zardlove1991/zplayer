<script setup lang="ts">
import { computed, ref } from 'vue'
import { NButton, NIcon, NInputNumber, NSwitch, useMessage } from 'naive-ui'
import { SparklesOutline } from '@vicons/ionicons5'
import { maintainReadingCaches } from '@/utils/cache-maintenance'
import { useCachePolicyStore } from '@/stores/cache-policy'

const message = useMessage()
const policyStore = useCachePolicyStore()
const cleaning = ref(false)
const emit = defineEmits<{ cleaned: [] }>()

const maxGB = computed({
  get: () => (policyStore.maxBytes ? policyStore.maxBytes / 1024 ** 3 : null),
  set: (value: number | null) => {
    policyStore.maxBytes = value && value > 0 ? Math.round(value * 1024 ** 3) : 0
  },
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
  <section class="cache-policy">
    <div class="policy-main">
      <div class="policy-title">
        <n-icon :component="SparklesOutline" />
        <span>阅读缓存策略</span>
      </div>
      <p class="policy-hint">仅自动清理小说与漫画；视频和音乐保持用户显式下载结果。</p>
    </div>

    <label class="policy-field">
      <span>TTL（天）</span>
      <n-input-number
        v-model:value="policyStore.ttlDays"
        :min="0"
        :max="365"
        size="small"
      />
    </label>
    <label class="policy-field">
      <span>上限（GB）</span>
      <n-input-number
        v-model:value="maxGB"
        :min="0"
        :step="0.5"
        size="small"
        placeholder="不限"
      />
    </label>
    <label class="policy-switch">
      <span>启动自动清理</span>
      <n-switch v-model:value="policyStore.autoClean" size="small" />
    </label>
    <n-button size="small" :loading="cleaning" @click="cleanNow">立即清理</n-button>
  </section>
</template>

<style scoped>
.cache-policy {
  display: flex;
  align-items: center;
  gap: 18px;
  flex-wrap: wrap;
  padding: 14px 20px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
}
.policy-main { min-width: 220px; }
.policy-title {
  display: flex;
  align-items: center;
  gap: 7px;
  color: var(--text-primary);
  font-size: 14px;
  font-weight: 700;
}
.policy-hint {
  margin: 4px 0 0;
  color: var(--text-muted);
  font-size: 12px;
}
.policy-field {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--text-secondary);
  font-size: 12px;
}
.policy-field :deep(.n-input-number) { width: 104px; }
.policy-switch {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--text-secondary);
  font-size: 12px;
}
</style>
