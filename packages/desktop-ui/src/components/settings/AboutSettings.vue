<!-- 关于 section（原 Settings.vue 内联块，2026-10 桌面壳减重抽组件：纯搬运） -->
<script setup lang="ts">
import { computed } from 'vue'
import { NButton, NProgress, NSwitch } from 'naive-ui'
import { storeToRefs } from 'pinia'
import { useSettingStore } from '@zplayer/shared/video'
import { useAppUpdateStore } from '../../stores/app-update'
import { formatBytes } from '../../utils/format-bytes'
import { getDesktopPlatform } from '@/platform/current'

defineOptions({ name: 'AboutSettings' })

// 极简构建可传 showUpdater=false 隐藏更新卡片，并覆盖名称/版本显示
withDefaults(defineProps<{ showUpdater?: boolean, version?: string, appName?: string }>(), {
  showUpdater: true,
  version: undefined,
  appName: 'ZPlayer Desktop',
})

const settingStore = useSettingStore()
const updater = useAppUpdateStore()
const { state, currentVersion, latestVersion, releaseNotes, progress, downloadedBytes, totalBytes, error, failureStage, checking } = storeToRefs(updater)
const updaterAvailable = computed(() => getDesktopPlatform().capabilities.updater)
const bytesLabel = computed(() =>
  totalBytes.value && totalBytes.value > 0
    ? `${formatBytes(downloadedBytes.value)} / ${formatBytes(totalBytes.value)}`
    : '正在下载…',
)
</script>

<template>
  <div class="settings-panel">
    <h2 class="panel-title font-display">关于</h2>

    <section class="setting-section">
      <div class="about-card">
        <div class="about-logo">Z</div>
        <div class="about-name font-display">{{ appName }}</div>
        <div class="about-ver">v{{ version || currentVersion || '未知版本' }} · Vue 3</div>
      </div>

      <div v-if="showUpdater" class="update-card">
        <div class="update-head">
          <div>
            <div class="update-title">应用更新</div>
            <div class="update-sub" v-if="latestVersion">最新 v{{ latestVersion }}</div>
          </div>
          <n-button size="small" type="primary" :loading="checking" :disabled="state === 'downloading' || state === 'downloaded' || !updaterAvailable" :title="updaterAvailable ? '' : '当前版本不支持自动更新'" @click="updater.check()">检查更新</n-button>
        </div>

        <div class="set-row">
          <span class="set-text">启动时自动检查更新</span>
          <n-switch v-model:value="settingStore.autoCheckUpdates" />
        </div>
        <div class="set-hint">发现新版本时仅在关于页提醒，不会自动下载或重启安装。</div>

        <div v-if="state === 'downloading'" class="update-progress">
          <div class="update-bytes">{{ bytesLabel }}</div>
          <div class="progress-wrap" :class="{ indeterminate: !totalBytes }">
            <n-progress type="line" :percentage="Math.round(progress)" :show-indicator="true" />
          </div>
          <div class="update-actions">
            <n-button size="tiny" secondary @click="updater.cancel()">取消下载</n-button>
          </div>
        </div>

        <div v-else-if="state === 'downloaded'" class="update-downloaded-wrap">
          <div class="update-downloaded">
            <div class="update-downloaded-text">新版本已下载完成</div>
            <n-button size="small" type="primary" @click="updater.install()">{{ failureStage === 'install' ? '重试安装' : '立即重启安装' }}</n-button>
          </div>
          <div v-if="failureStage === 'install'" class="update-hint update-hint--error">{{ error }}</div>
        </div>

        <div v-else-if="state === 'available'" class="update-notes">
          <div class="update-notes-title">发现新版本 v{{ latestVersion }}</div>
          <pre class="update-notes-text">{{ releaseNotes || '暂无更新说明' }}</pre>
          <div v-if="failureStage === 'download'" class="update-hint update-hint--error">{{ error }}</div>
          <div class="update-actions">
            <n-button size="small" type="primary" @click="updater.download()">{{ failureStage === 'download' ? '重试下载' : '下载更新' }}</n-button>
          </div>
        </div>

        <div v-else-if="state === 'not-available'" class="update-hint">当前已是最新版本</div>
        <div v-else-if="state === 'error'" class="update-hint update-hint--error">{{ error || '检查更新失败' }}</div>
        <div v-else class="update-hint">发布到 GitHub Releases 后，可在这里检查并下载新版本。</div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.settings-panel { padding: 4px 8px; max-width: 680px; }
.panel-title { font-size: 24px; font-weight: 800; color: var(--text-primary); margin: 0 0 28px; letter-spacing: -0.02em; }

.setting-section { margin-bottom: 32px; }

.set-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 0;
  border-bottom: 1px solid var(--border);
}
.set-text { font-size: 13px; color: var(--text-primary); }
.set-hint { font-size: 12px; color: var(--text-muted); margin-top: 10px; }

.about-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 40px 20px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
}
.about-logo {
  width: 56px; height: 56px;
  border-radius: 16px;
  background: var(--accent);
  color: #fff;
  font-family: var(--font-display);
  font-size: 28px;
  font-weight: 800;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: inset 0 1px 0 color-mix(in oklab, #fff 30%, transparent),
    0 4px 14px color-mix(in oklab, var(--accent) 28%, transparent);
}
.about-name { font-size: 16px; font-weight: 700; color: var(--text-primary); }
.about-ver { font-size: 12px; color: var(--text-muted); }
.update-card { margin-top: 18px; padding: 16px; background: var(--bg-surface); border: 1px solid var(--border); border-radius: var(--radius-md); }
.update-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 10px; }
.update-title { font-size: 14px; font-weight: 600; color: var(--text-primary); }
.update-sub { margin-top: 2px; font-size: 11px; color: var(--text-muted); }
.update-progress { display: flex; flex-direction: column; gap: 10px; }
.update-actions { display: flex; justify-content: flex-end; }
.update-downloaded { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.update-downloaded-text { font-size: 13px; color: var(--success); }
.update-notes { display: flex; flex-direction: column; gap: 10px; }
.update-notes-title { font-size: 13px; font-weight: 600; color: var(--text-primary); }
.update-notes-text { margin: 0; padding: 10px 12px; max-height: 220px; overflow: auto; font-family: var(--font-display); font-size: 12px; line-height: 1.6; color: var(--text-secondary); background: var(--bg-elevated); border: 1px solid var(--border); border-radius: var(--radius-sm); white-space: pre-wrap; word-break: break-word; }
.update-hint { padding: 10px 0; font-size: 12px; color: var(--text-muted); }
.update-hint--error { color: var(--danger); }

.update-bytes { font-size: 12px; color: var(--text-secondary); font-variant-numeric: tabular-nums; }
.update-downloaded-wrap { display: flex; flex-direction: column; gap: 8px; }
.progress-wrap.indeterminate { position: relative; overflow: hidden; }
.progress-wrap.indeterminate::after {
  content: ''; position: absolute; inset: 0; width: 34%;
  background: color-mix(in oklab, var(--accent) 35%, transparent);
  animation: update-download 1.2s ease-in-out infinite;
}
@keyframes update-download { from { transform: translateX(-110%); } to { transform: translateX(310%); } }
</style>
