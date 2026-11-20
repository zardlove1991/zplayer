<script setup lang="ts">
// 聚合插件 tab（内容源 hub）：UI 搬运自旧 SyncSettings 聚合块，状态/逻辑在
// useAggregatePlugin 模块单例（SyncSettings 保存 WebDAV 后跨 hub 触发重拉）。
// 实时快照经 aggregateChange 上报 → Settings.vue 合并进 config-qr 载荷。
import { watch } from 'vue'
import { NButton, NInput, NSwitch } from 'naive-ui'
import { useAggregatePlugin } from '@/composables/useAggregatePlugin'
import type { AggregateTransferInput } from './config-transfer'

defineOptions({ name: 'AggregatePluginSettings' })

const emit = defineEmits<{ aggregateChange: [snapshot: AggregateTransferInput] }>()

const { enabled, filename, loading, message, lastText, toggle, save, load } = useAggregatePlugin()

watch([enabled, filename], () => {
  emit('aggregateChange', { enabled: enabled.value, filename: filename.value })
}, { immediate: true })
</script>

<template>
  <div class="settings-panel">
    <h2 class="panel-title font-display">聚合插件</h2>
    <section class="setting-section">
      <div class="set-row">
        <span class="set-text">自动加载</span>
        <n-switch :value="enabled" @update:value="toggle" />
      </div>
      <div class="set-row">
        <span class="set-text">上次加载</span>
        <span class="set-val">{{ lastText }}</span>
      </div>
      <div class="webdav-form">
        <div class="form-row">
          <label class="form-label">文件名（放在 WebDAV remotePath 目录下）</label>
          <n-input v-model:value="filename" placeholder="zplayer-aggregate.js" />
        </div>
        <div class="form-actions">
          <n-button @click="save">保存设置</n-button>
          <n-button type="primary" :loading="loading" @click="load">重新拉取</n-button>
        </div>
      </div>
      <div v-if="message" class="set-hint" style="margin-top: 12px;">{{ message }}</div>
      <div class="set-hint">插件会在启动、回到前台、保存相关配置时自动拉取，并每 5 分钟主动检查一次（内容未变化时近零流量）；修改文件名后保存会立即重新拉取。</div>
      <div class="set-hint">构建产物来自私有仓库 zplayer-plugin：pnpm build 后上传 dist/zplayer-aggregate.js。</div>
    </section>
  </div>
</template>

<style scoped>
.settings-panel { padding: 4px 8px; max-width: 680px; }
.panel-title { font-size: 24px; font-weight: 800; color: var(--text-primary); margin: 0 0 28px; letter-spacing: -0.02em; }
.setting-section { margin-bottom: 32px; }
.set-row { display: flex; align-items: center; justify-content: space-between; padding: 10px 0; border-bottom: 1px solid var(--border); }
.set-text { font-size: 13px; color: var(--text-primary); }
.set-val { font-size: 13px; color: var(--text-secondary); font-weight: 500; font-variant-numeric: tabular-nums; }
.set-hint { font-size: 12px; color: var(--text-muted); margin-top: 10px; }
.webdav-form { display: flex; flex-direction: column; gap: 14px; }
.form-row { display: flex; flex-direction: column; gap: 6px; }
.form-label { font-size: 12px; color: var(--text-secondary); font-weight: 500; }
.form-actions { display: flex; gap: 12px; margin-top: 4px; }
</style>
