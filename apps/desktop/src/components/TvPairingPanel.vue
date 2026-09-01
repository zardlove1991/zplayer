<script setup lang="ts">
import { computed } from 'vue'
import { NButton, NTag } from 'naive-ui'
import type { TvPairingStatus } from '../types/electron'

const props = defineProps<{
  status: TvPairingStatus | null
  starting: boolean
  remainingSeconds: number
  completedDevice: string
  errorMessage: string
  configured: boolean
}>()

const emit = defineEmits<{
  start: []
  stop: []
}>()

const addressText = computed(() => props.status?.addresses?.slice(0, 2).join(' / ') || '')
</script>

<template>
  <section class="setting-section">
    <h3 class="section-title">TV 一键配对</h3>

    <div class="set-row">
      <span class="set-text">配对状态</span>
      <span class="set-val">
        <NTag v-if="status?.running" type="success">等待 TV 输入 PIN</NTag>
        <NTag v-else-if="completedDevice" type="info">已完成</NTag>
        <NTag v-else type="default">未开启</NTag>
      </span>
    </div>

    <div v-if="status?.running" class="pairing-code">
      <div class="pairing-pin">{{ status.pin }}</div>
      <div class="pairing-meta">
        <span>剩余 {{ remainingSeconds }} 秒</span>
        <span v-if="addressText">{{ addressText }}</span>
        <span v-if="status.broadcastError">自动发现不可用，可在 TV 手动填 {{ addressText || '本机 IP' }}:{{ status.port }}</span>
      </div>
    </div>

    <div v-else-if="completedDevice" class="set-hint">{{ completedDevice }} 已导入配置并拉取聚合插件。</div>
    <div v-if="errorMessage" class="set-hint pairing-error">{{ errorMessage }}</div>

    <div class="sync-actions">
      <NButton
        type="primary"
        :loading="starting"
        :disabled="!configured || (!!status?.running)"
        @click="emit('start')"
      >
        {{ status?.running ? '配对中' : '开始配对' }}
      </NButton>
      <NButton v-if="status?.running" @click="emit('stop')">停止</NButton>
    </div>

    <div class="set-hint">TV 端打开「设置 → 初始配对」，自动发现本机后输入 PIN。</div>
    <div class="set-hint">仅传输 WebDAV 与聚合插件配置，不包含 AI、TMDB 和本地数据。</div>
  </section>
</template>

<style scoped>
.pairing-code {
  display: flex;
  align-items: center;
  gap: 20px;
  padding: 16px;
  margin: 12px 0;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-card);
}

.pairing-pin {
  font-size: 36px;
  font-weight: 700;
  letter-spacing: 0.12em;
  font-variant-numeric: tabular-nums;
}

.pairing-meta {
  display: flex;
  flex-direction: column;
  gap: 4px;
  color: var(--text-secondary);
  font-size: 13px;
}

.pairing-error {
  color: #f56c6c;
}
</style>
