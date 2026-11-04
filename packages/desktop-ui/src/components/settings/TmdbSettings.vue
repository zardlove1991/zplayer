<!-- TMDB 配置 section（原 Settings.vue 内联块，2026-10 桌面壳减重抽组件：纯搬运）。
     表单实时值经 tmdbChange 上报给 Settings.vue（config-qr 二维码序列化消费）。 -->
<script setup lang="ts">
import { ref, watch } from 'vue'
import { NButton, NInput, useMessage } from 'naive-ui'
import { useSettingStore, isTmdbApiKey } from '@zplayer/shared/video'

defineOptions({ name: 'TmdbSettings' })

const emit = defineEmits<{ tmdbChange: [key: string] }>()

const message = useMessage()
const settingStore = useSettingStore()

const tmdbKey = ref(settingStore.tmdbApiKey)

function saveTMDBConfig() {
  const key = tmdbKey.value.trim()
  if (key && !isTmdbApiKey(key)) {
    message.error('Key 格式不正确（应为 32 位十六进制）')
    return
  }
  settingStore.tmdbApiKey = key
  message.success('TMDB 配置已保存')
}

watch(tmdbKey, () => emit('tmdbChange', tmdbKey.value), { immediate: true })
</script>

<template>
  <div class="settings-panel">
    <h2 class="panel-title font-display">TMDB 配置</h2>

    <section class="setting-section">
      <h3 class="section-title">TMDB API Key</h3>
      <div class="webdav-form">
        <div class="form-row">
          <label class="form-label">API Key</label>
          <n-input v-model:value="tmdbKey" type="password" show-password-on="click" placeholder="请输入 TMDB API Key" />
        </div>
        <div class="form-actions">
          <n-button type="primary" @click="saveTMDBConfig">保存配置</n-button>
        </div>
      </div>
      <div class="set-hint">TMDB（The Movie Database）用于视频详情页的演员照片与简介增强。Key 留空则不启用该功能。</div>
      <div class="set-hint">获取方式：登录 https://www.themoviedb.org/ → 设置 → API → 创建 API Key。</div>
    </section>
  </div>
</template>

<style scoped>
.settings-panel { padding: 4px 8px; max-width: 680px; }
.panel-title { font-size: 24px; font-weight: 800; color: var(--text-primary); margin: 0 0 28px; letter-spacing: -0.02em; }

.setting-section { margin-bottom: 32px; }
.section-title { font-size: 14px; font-weight: 600; color: var(--text-secondary); margin: 0 0 14px; }
.set-hint { font-size: 12px; color: var(--text-muted); margin-top: 10px; }

.webdav-form { display: flex; flex-direction: column; gap: 14px; }
.form-row { display: flex; flex-direction: column; gap: 6px; }
.form-label { font-size: 12px; color: var(--text-secondary); font-weight: 500; }
.form-actions { display: flex; gap: 12px; margin-top: 4px; }
</style>
