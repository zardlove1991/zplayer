<!-- 全局快捷键 section（原 Settings.vue 内联块，2026-10 桌面壳减重抽组件：纯搬运） -->
<script setup lang="ts">
import { NButton, NInput, NSwitch, NTag, useMessage } from 'naive-ui'
import { GLOBAL_SHORTCUT_FIELDS, useGlobalShortcutsStore } from '@/stores/global-shortcuts'

defineOptions({ name: 'ShortcutsSettings' })

const message = useMessage()
const shortcutsStore = useGlobalShortcutsStore()
void shortcutsStore.load()

const SHORTCUT_STATUS_META: Record<string, { label: string, type: 'success' | 'error' | 'default' }> = {
  registered: { label: '可用', type: 'success' },
  failed: { label: '被占用或无效', type: 'error' },
  disabled: { label: '未启用', type: 'default' },
}

async function saveShortcutConfig() {
  try {
    if (await shortcutsStore.save()) message.success('全局快捷键已保存')
  }
  catch (error: unknown) {
    message.error(error instanceof Error ? error.message : '全局快捷键保存失败')
  }
}

async function resetShortcutConfig() {
  try {
    if (await shortcutsStore.reset()) message.success('全局快捷键已恢复默认')
  }
  catch (error: unknown) {
    message.error(error instanceof Error ? error.message : '全局快捷键重置失败')
  }
}
</script>

<template>
  <div class="settings-panel">
    <h2 class="panel-title font-display">全局快捷键</h2>

    <section class="setting-section">
      <h3 class="section-title">媒体控制</h3>
      <div class="set-row">
        <span class="set-text">启用全局媒体快捷键</span>
        <n-switch v-model:value="shortcutsStore.config.enabled" />
      </div>
      <div class="set-hint">应用在后台或最小化时也可控制音乐播放；Boss Key 保持独立配置。</div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">按键配置</h3>
      <div class="webdav-form">
        <div v-for="field in GLOBAL_SHORTCUT_FIELDS" :key="field.action" class="form-row">
          <div class="form-row-head">
            <label class="form-label">{{ field.label }}</label>
            <n-tag
              size="small"
              :type="SHORTCUT_STATUS_META[shortcutsStore.registrationStatus[field.action]]?.type || 'default'"
            >
              {{ SHORTCUT_STATUS_META[shortcutsStore.registrationStatus[field.action]]?.label || '未知' }}
            </n-tag>
          </div>
          <n-input
            v-model:value="shortcutsStore.config[field.action]"
            :disabled="!shortcutsStore.config.enabled"
            placeholder="MediaPlayPause"
          />
        </div>
        <div class="form-actions">
          <n-button type="primary" :loading="shortcutsStore.saving" @click="saveShortcutConfig">
            保存快捷键
          </n-button>
          <n-button :disabled="shortcutsStore.saving" @click="resetShortcutConfig">
            恢复默认
          </n-button>
        </div>
      </div>
      <div class="set-hint">
        使用 Electron Accelerator 写法，例如 MediaPlayPause、CmdOrCtrl+Alt+P、Alt+ArrowUp。
        保存时会立即注册，冲突或被系统占用会回滚为原配置。
      </div>
    </section>
  </div>
</template>

<style scoped>
.settings-panel { padding: 4px 8px; max-width: 680px; }
.panel-title { font-size: 24px; font-weight: 800; color: var(--text-primary); margin: 0 0 28px; letter-spacing: -0.02em; }

.setting-section { margin-bottom: 32px; }
.section-title { font-size: 14px; font-weight: 600; color: var(--text-secondary); margin: 0 0 14px; }

.set-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 0;
  border-bottom: 1px solid var(--border);
}
.set-text { font-size: 13px; color: var(--text-primary); }
.set-hint { font-size: 12px; color: var(--text-muted); margin-top: 10px; }

.webdav-form { display: flex; flex-direction: column; gap: 14px; }
.form-row { display: flex; flex-direction: column; gap: 6px; }
.form-row-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.form-label { font-size: 12px; color: var(--text-secondary); font-weight: 500; }
.form-actions { display: flex; gap: 12px; margin-top: 4px; }
</style>
