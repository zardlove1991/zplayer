<!-- 网络设置 section（2026-10-28）：DoH 解析开关。
     配置存 userData/doh-config.json（主进程 doh-service.js），只在应用启动时读取生效——
     Chromium DNS 开关 ready 后 append 无效、undici dispatcher 也是启动期装配，所以保存后
     必须重启。主进程 IPC：zplayer:doh:get / zplayer:doh:set（preload zplayer: 白名单已覆盖）。 -->
<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { NButton, NInput, NSwitch, useMessage } from 'naive-ui'
import { getDesktopPlatform } from '@/platform/current'

defineOptions({ name: 'NetworkSettings' })

const message = useMessage()

const enabled = ref(true)
const endpoint = ref('')
const loading = ref(true)
const saving = ref(false)

onMounted(async () => {
  try {
    const cfg = await getDesktopPlatform().legacy.invoke('zplayer:doh:get') as { enabled: boolean, endpoint: string } | undefined
    if (cfg) {
      enabled.value = cfg.enabled
      endpoint.value = cfg.endpoint
    }
  }
  catch {
    // DoH 桥不可用（Tauri P2 等壳）→ 保持缺省态
  }
  finally {
    loading.value = false
  }
})

async function saveDohConfig() {
  const ep = endpoint.value.trim()
  if (ep) {
    try {
      const u = new URL(ep)
      if (u.protocol !== 'https:') {
        message.error('DoH 端点必须是 https URL（明文 DNS 可被同网络篡改）')
        return
      }
    }
    catch {
      message.error('DoH 端点格式不正确')
      return
    }
  }
  saving.value = true
  try {
    const res = await getDesktopPlatform().legacy.invoke('zplayer:doh:set', { enabled: enabled.value, endpoint: ep }) as { ok: boolean } | undefined
    if (res?.ok) message.success('已保存，重启应用后生效')
    else message.error('保存失败')
  }
  catch {
    message.error('保存失败')
  }
  finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="settings-panel">
    <h2 class="panel-title font-display">网络</h2>

    <section class="setting-section">
      <h3 class="section-title">DNS over HTTPS（绕过 DNS 污染）</h3>
      <div class="set-row">
        <span class="set-text">启用 DoH 解析</span>
        <n-switch :value="enabled" :disabled="loading" @update:value="v => enabled = v" />
      </div>
      <div class="set-hint">
        部分采集站域名在污染网络下会被系统 DNS 换成拦截 IP（表现为：浏览器能打开、应用内打不开）。
        启用后应用改用 DoH 解析（渲染层与主进程请求全部生效），拿不到结果自动回退系统解析。
      </div>
      <div class="webdav-form">
        <div class="form-row">
          <label class="form-label">DoH 端点（留空 = 默认 https://doh.pub/dns-query）</label>
          <n-input v-model:value="endpoint" :disabled="loading || !enabled" placeholder="https://doh.pub/dns-query" />
        </div>
        <div class="form-actions">
          <n-button type="primary" :loading="saving" :disabled="loading" @click="saveDohConfig">保存配置</n-button>
        </div>
      </div>
      <div class="set-hint">修改后需重启应用生效。默认端点选 doh.pub：实测部分国外 DoH（含 dns.alidns.com）对采集站域名同样返回污染结果。</div>
    </section>
  </div>
</template>

<style scoped>
.settings-panel { padding: 4px 8px; max-width: 680px; }
.panel-title { font-size: 24px; font-weight: 800; color: var(--text-primary); margin: 0 0 28px; letter-spacing: -0.02em; }

.setting-section { margin-bottom: 32px; }
.section-title { font-size: 14px; font-weight: 600; color: var(--text-secondary); margin: 0 0 14px; }
.set-hint { font-size: 12px; color: var(--text-muted); margin-top: 10px; }

.set-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.set-text { font-size: 14px; color: var(--text-primary); }

.webdav-form { display: flex; flex-direction: column; gap: 14px; margin-top: 16px; }
.form-row { display: flex; flex-direction: column; gap: 6px; }
.form-label { font-size: 12px; color: var(--text-secondary); font-weight: 500; }
.form-actions { display: flex; gap: 12px; margin-top: 4px; }
</style>
