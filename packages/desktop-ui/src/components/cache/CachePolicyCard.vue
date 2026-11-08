<script setup lang="ts">
import { computed } from 'vue'
import { NSwitch } from 'naive-ui'
import { useCachePolicyStore } from '@/stores/cache-policy'

/**
 * 全局缓存·缓存策略卡（对齐设计稿 Cache Policy 侧栏卡形态）。
 * 纵向布局：头部说明 + 策略行（标签+副文案 | 控件）。
 * 仅保留真实能力：启动时自动清理开关、阅读缓存 TTL、容量上限；
 * 设计稿的 Wi-Fi 下载/完成通知两项是移动端语义，桌面无此能力，不做假开关。
 */
const props = withDefaults(defineProps<{
  /** 步进步长（天） */
  ttlStep?: number
}>(), {
  ttlStep: 5,
})

const policyStore = useCachePolicyStore()

const ttlDisplay = computed(() => policyStore.ttlDays > 0 ? `${policyStore.ttlDays} 天` : '不限')

function stepTtl(delta: number) {
  const next = policyStore.ttlDays + delta * props.ttlStep
  policyStore.ttlDays = Math.max(0, Math.min(365, next))
}

const maxGB = computed({
  get: () => policyStore.maxBytes ? policyStore.maxBytes / 1024 ** 3 : 0,
  set: (value: number) => {
    policyStore.maxBytes = value > 0 ? Math.round(value * 1024 ** 3) : 0
  },
})

const maxDisplay = computed(() => maxGB.value > 0 ? `${Math.round(maxGB.value * 10) / 10} GB` : '不限')

function stepMax(delta: number) {
  const next = maxGB.value + delta * 1
  maxGB.value = Math.max(0, next)
}
</script>

<template>
  <section class="cache-policy">
    <div class="policy-head">
      <span class="policy-title">缓存策略</span>
      <p class="policy-desc">自动清理仅作用于小说与漫画；视频和音乐需手动管理。</p>
    </div>

    <div class="policy-row">
      <div class="policy-text">
        <span class="policy-label">启动时自动清理</span>
        <span class="policy-hint">启动时清理过期阅读缓存</span>
      </div>
      <n-switch v-model:value="policyStore.autoClean" size="small" />
    </div>

    <div class="policy-row">
      <div class="policy-text">
        <span class="policy-label">阅读缓存保留</span>
        <span class="policy-hint">超过期限的章节将被清理</span>
      </div>
      <div class="policy-stepper">
        <button class="step-btn" aria-label="减少保留天数" :disabled="policyStore.ttlDays <= 0" @click="stepTtl(-1)">−</button>
        <span class="step-value">{{ ttlDisplay }}</span>
        <button class="step-btn" aria-label="增加保留天数" :disabled="policyStore.ttlDays >= 365" @click="stepTtl(1)">+</button>
      </div>
    </div>

    <div class="policy-row">
      <div class="policy-text">
        <span class="policy-label">容量上限</span>
        <span class="policy-hint">小说+漫画合计上限，不限时不清理</span>
      </div>
      <div class="policy-stepper">
        <button class="step-btn" aria-label="减少容量上限" :disabled="maxGB <= 0" @click="stepMax(-1)">−</button>
        <span class="step-value">{{ maxDisplay }}</span>
        <button class="step-btn" aria-label="增加容量上限" @click="stepMax(1)">+</button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.cache-policy {
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.policy-head {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.policy-title {
  font-size: 15px;
  font-weight: 700;
  color: var(--text-primary);
}

.policy-desc {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
  line-height: 1.45;
}

.policy-row {
  display: flex;
  align-items: center;
  gap: 12px;
}

.policy-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.policy-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
}

.policy-hint {
  font-size: 11px;
  color: var(--text-muted);
}

.policy-stepper {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 4px;
  height: 32px;
  padding: 0 6px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: 8px;
}

.step-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: 6px;
  background: none;
  color: var(--text-secondary);
  font-size: 14px;
  cursor: pointer;
  transition: all var(--duration-fast, 150ms);
}

.step-btn:hover:not(:disabled) {
  color: var(--text-primary);
  background: var(--bg-hover);
}

.step-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

.step-value {
  min-width: 56px;
  text-align: center;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
</style>
