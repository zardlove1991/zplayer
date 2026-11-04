<!-- 配置二维码 section（原 Settings.vue 内联块，2026-10 桌面壳减重抽组件）。
     序列化逻辑在 config-transfer.ts（字节级等价搬运）；webdav/聚合/gist、ai、tmdb 表单的
     实时值由 Settings.vue 经 props 下发（各 section 以 transferChange/aiChange/tmdbChange 上报）。 -->
<script setup lang="ts">
import { ref } from 'vue'
import { NButton, useMessage } from 'naive-ui'
import { useSettingStore } from '@zplayer/shared/video'
import { encodeConfigTransfer } from '@zplayer/shared/sync'
import { toDataURL } from 'qrcode'
import { buildConfigTransferPayload } from './config-transfer'
import type { AiTransferInput, SyncTransferSnapshot } from './config-transfer'

defineOptions({ name: 'ConfigQrSettings' })

const props = defineProps<{
  sync: SyncTransferSnapshot
  ai: AiTransferInput
  tmdbKey: string
}>()

const message = useMessage()
const settingStore = useSettingStore()

const qrDataUrl = ref('')
const qrPayloadText = ref('')
const qrGenerating = ref(false)

async function generateConfigQR() {
  qrGenerating.value = true
  try {
    const payload = buildConfigTransferPayload({
      webdav: props.sync.webdav,
      aggregatePlugin: props.sync.aggregatePlugin,
      ai: props.ai,
      tmdbApiKey: props.tmdbKey,
      github: props.sync.github,
      syncBackend: settingStore.syncBackend,
    })
    qrPayloadText.value = await encodeConfigTransfer(payload)
    qrDataUrl.value = await toDataURL(qrPayloadText.value, {
      // 完整配置密文 ~450 字符 → ECC L 下 QR v14（73×73 模块）。屏幕显示无破损风险，
      // 用 L 控制密度；margin 按规范留 4 模块静区；width 出高清位图供 CSS 缩放。
      errorCorrectionLevel: 'L',
      margin: 4,
      width: 720,
    })
  }
  catch (err) {
    message.error(`生成二维码失败：${(err as Error).message}`)
  }
  finally {
    qrGenerating.value = false
  }
}

async function copyConfigQR() {
  if (!qrPayloadText.value) return
  try {
    await navigator.clipboard.writeText(qrPayloadText.value)
    message.success('配置内容已复制，可在手机端粘贴导入')
  }
  catch {
    message.error('复制失败，请手动复制配置内容')
  }
}
</script>

<template>
  <div class="settings-panel">
    <h2 class="panel-title font-display">配置二维码</h2>

    <section class="setting-section">
      <h3 class="section-title">移动端一键导入</h3>
      <div class="set-row">
        <span class="set-text">包含内容</span>
        <span class="set-val">WebDAV · 聚合插件 · TMDB · AI</span>
      </div>
      <div class="set-row">
        <span class="set-text">使用方式</span>
        <span class="set-val">手机端「我的 → 扫码导入配置」</span>
      </div>
      <div class="set-hint">二维码会带上当前表单里的全部配置，生成前请先确认 WebDAV / 聚合插件 / TMDB / AI 各项已填写并保存。内容会加密，手机端扫码或粘贴后自动解密导入。此二维码密度高：扫码时手机请靠近屏幕、让二维码尽量占满取景框并正对屏幕避免反光；若屡扫不中，可将本页二维码截图传到手机，用扫码页的「相册」识别截图。</div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">生成</h3>
      <div class="form-actions">
        <n-button type="primary" :loading="qrGenerating" @click="generateConfigQR">生成二维码</n-button>
        <n-button v-if="qrDataUrl" @click="copyConfigQR">复制加密配置内容</n-button>
        <n-button v-if="qrDataUrl" @click="qrDataUrl = ''">清除</n-button>
      </div>
      <div v-if="qrDataUrl" class="qr-preview">
        <img :src="qrDataUrl" alt="ZPlayer 配置二维码" class="qr-image" />
        <div class="set-hint">二维码包含密码与 API Key，请勿随意公开。</div>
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
.set-val { font-size: 13px; color: var(--text-secondary); font-weight: 500; font-variant-numeric: tabular-nums; }
.set-hint { font-size: 12px; color: var(--text-muted); margin-top: 10px; }

.form-actions { display: flex; gap: 12px; margin-top: 4px; }
.qr-preview { display: flex; flex-direction: column; align-items: flex-start; gap: 12px; margin-top: 18px; }
.qr-image {
  /* 高密度配置二维码（~73×73 模块）：显示 <400px 时模块 <5px，手机摄像头识别率骤降。
     460px 下每模块 ~5.4px，靠近屏幕可稳定识别。 */
  width: 460px;
  height: 460px;
  max-width: 100%;
  padding: 10px;
  background: #fff;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}
</style>
