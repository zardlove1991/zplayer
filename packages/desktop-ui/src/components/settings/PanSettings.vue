<!-- 网盘搜索（pansou）section（原 Settings.vue 内联块，2026-10 桌面壳减重抽组件：纯搬运） -->
<script setup lang="ts">
import { ref } from 'vue'
import { NButton, NInput, NSelect, useMessage } from 'naive-ui'
import {
  usePanStore, invalidatePanHealthCache, normalizePanBaseUrl, panHealth, panLogin,
  PAN_ALL_CLOUD_TYPES, PAN_CLOUD_TYPE_LABELS, PanError,
} from '@zplayer/shared/pan'
import { getDesktopPlatform } from '@/platform/current'

defineOptions({ name: 'PanSettings' })

const message = useMessage()
const panStore = usePanStore()

// === 网盘搜索（pansou）：服务地址 / token / 盘类型过滤 ===
const panBaseURL = ref(panStore.baseURL)
const panToken = ref(panStore.token)
const panCloudTypes = ref<string[]>([...panStore.cloudTypes])
const panTesting = ref(false)
const panSvcStarting = ref(false)
const panSvcHint = ref('')

/** 拉起/重启内置 pansou 服务，返回 { ok, url?, error? }（仅桌面端可用；restart 内部含 ensure 全流程） */
async function ensureBuiltinPanService(restart: boolean) {
  if (panSvcStarting.value) return undefined
  panSvcStarting.value = true
  try {
    const res = await getDesktopPlatform().legacy.invoke<{ ok?: boolean, url?: string, error?: string }>(restart ? 'zplayer:pan:restart' : 'zplayer:pan:ensure')
    if (res?.ok && res.url) {
      panSvcHint.value = `内置服务运行中：${res.url}`
      return res
    }
    panSvcHint.value = res?.error || '内置服务不可用'
    return res
  }
  catch {
    panSvcHint.value = '内置服务不可用（仅桌面端提供）'
    return undefined
  }
  finally {
    panSvcStarting.value = false
  }
}

/** 一键切换到内置服务地址并保存（不动 token / 盘类型过滤） */
async function useBuiltinPanService() {
  const res = await ensureBuiltinPanService(false)
  if (res?.ok && res.url) {
    panBaseURL.value = res.url
    panStore.setConfig({ baseURL: res.url })
    invalidatePanHealthCache()
    message.success('已切换为内置服务地址')
  }
}

function savePanConfig() {
  let baseURL = panBaseURL.value
  try {
    baseURL = normalizePanBaseUrl(baseURL)
  }
  catch (err) {
    message.error(err instanceof PanError ? err.message : '服务地址无效')
    return
  }
  panBaseURL.value = baseURL
  panStore.setConfig({ baseURL, token: panToken.value, cloudTypes: panCloudTypes.value })
  // 配置变更后健康缓存必须失效，否则搜索页拿到旧鉴权状态
  invalidatePanHealthCache()
  message.success('网盘搜索配置已保存')
}

async function testPanConnection() {
  if (panTesting.value) return
  let baseURL: string
  try {
    baseURL = normalizePanBaseUrl(panBaseURL.value)
  }
  catch (err) {
    message.error(err instanceof PanError ? err.message : '服务地址无效')
    return
  }
  panTesting.value = true
  try {
    const health = await panHealth({ baseURL, token: panToken.value })
    if (health.authEnabled && !panToken.value.trim()) {
      message.warning('服务连接正常，但已开启鉴权，请填写 Token 后保存')
    }
    else {
      message.success('服务连接正常')
    }
  }
  catch (err) {
    message.error(err instanceof PanError ? err.message : '连接失败，请检查服务地址')
  }
  finally {
    panTesting.value = false
  }
}

const panTypeOptions = PAN_ALL_CLOUD_TYPES.map(t => ({ label: PAN_CLOUD_TYPE_LABELS[t] ?? t, value: t }))

// 账号密码换 Token（服务端 AUTH_ENABLED=true 时用；凭据本身不落盘，换到的 token 随 store 持久化）
const panUsername = ref('')
const panPassword = ref('')
const panLoggingIn = ref(false)

async function loginPanToken() {
  if (panLoggingIn.value) return
  let baseURL: string
  try {
    baseURL = normalizePanBaseUrl(panBaseURL.value)
  }
  catch (err) {
    message.error(err instanceof PanError ? err.message : '服务地址无效')
    return
  }
  panLoggingIn.value = true
  try {
    const result = await panLogin({ baseURL, token: panToken.value }, panUsername.value, panPassword.value)
    panToken.value = result.token
    panStore.setConfig({ baseURL, token: result.token, cloudTypes: panCloudTypes.value })
    invalidatePanHealthCache()
    message.success(result.username ? `Token 已获取并保存（${result.username}）` : 'Token 已获取并保存')
    panPassword.value = ''
  }
  catch (err) {
    message.error(err instanceof PanError ? err.message : '获取 Token 失败')
  }
  finally {
    panLoggingIn.value = false
  }
}

function clearPanHistory() {
  panStore.clearHistory()
  message.success('网盘搜索历史已清空')
}
</script>

<template>
  <div class="settings-panel">
    <h2 class="panel-title font-display">网盘搜索</h2>

    <section class="setting-section">
      <h3 class="section-title">内置服务</h3>
      <div class="set-row">
        <span class="set-text">桌面端内置 pansou 本地服务（推荐，开箱即用）</span>
        <n-button size="small" :loading="panSvcStarting" @click="ensureBuiltinPanService(true)">重启服务</n-button>
      </div>
      <div class="set-hint">{{ panSvcHint || '打开网盘搜索页时会自动拉起，无需手动配置；重启可排除异常。' }}</div>
      <div class="form-actions">
        <n-button size="small" :loading="panSvcStarting" @click="useBuiltinPanService">将搜索地址切换为内置服务</n-button>
      </div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">自定义服务（自建 / 远端实例）</h3>
      <div class="webdav-form">
        <div class="form-row">
          <label class="form-label">服务地址</label>
          <n-input v-model:value="panBaseURL" placeholder="http://192.168.1.10:8888" @blur="panBaseURL = panBaseURL.trim()" />
        </div>
        <div class="form-row">
          <label class="form-label">Token（服务端开启鉴权 AUTH_ENABLED 时必填）</label>
          <n-input v-model:value="panToken" type="password" show-password-on="click" placeholder="留空 = 未开启鉴权" />
        </div>
        <div class="form-row">
          <label class="form-label">
            获取 Token（填服务端 AUTH_USERS 里配置的账号密码）
            <n-button size="tiny" quaternary :loading="panLoggingIn" title="调用服务端 /api/auth/login 换取 Token 并保存" @click.prevent="loginPanToken">登录获取</n-button>
          </label>
          <div class="pan-login-row">
            <n-input v-model:value="panUsername" placeholder="账号" :disabled="panLoggingIn" />
            <n-input
              v-model:value="panPassword" type="password" show-password-on="click"
              placeholder="密码" :disabled="panLoggingIn" @keyup.enter="loginPanToken"
            />
          </div>
        </div>
        <div class="form-row">
          <label class="form-label">盘类型过滤（搜索结果只保留勾选类型，留空 = 全部）</label>
          <n-select v-model:value="panCloudTypes" :options="panTypeOptions" multiple clearable placeholder="全部类型" />
        </div>
        <div class="form-actions">
          <n-button type="primary" @click="savePanConfig">保存配置</n-button>
          <n-button :loading="panTesting" @click="testPanConnection">测试连接</n-button>
        </div>
      </div>
      <div class="set-hint">不想自建就用上面的内置服务；自建部署：docker run -d -p 8888:8888 ghcr.io/fish2018/pansou。</div>
      <div class="set-hint">公网部署建议套 HTTPS 反代，Token 走明文 HTTP 有泄露风险。</div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">数据管理</h3>
      <div class="set-row">
        <span class="set-text">网盘搜索历史</span>
        <n-button size="small" :disabled="!panStore.searchHistory.length" @click="clearPanHistory">清空历史</n-button>
      </div>
      <div class="set-hint">当前保留 {{ panStore.searchHistory.length }} 条搜索记录，仅存本机。</div>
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
.form-label { font-size: 12px; color: var(--text-secondary); font-weight: 500; }
.form-actions { display: flex; gap: 12px; margin-top: 4px; }

/* 网盘搜索：账号/密码并排取 Token */
.pan-login-row { display: flex; gap: 8px; }
.pan-login-row .n-input { flex: 1; }
</style>
