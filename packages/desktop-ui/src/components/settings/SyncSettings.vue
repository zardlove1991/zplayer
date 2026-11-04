<!-- 数据同步 section（原 Settings.vue 内联块，2026-10 桌面壳减重抽组件：纯搬运）。
     表单实时快照经 transferChange 上报给 Settings.vue，再传给 ConfigQrSettings 序列化二维码
     （原单文件实现是直接读兄弟作用域的 ref，拆分后经快照链保持等价）。 -->
<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { NAlert, NButton, NInput, NRadio, NRadioGroup, NSwitch, useMessage } from 'naive-ui'
import { useSettingStore } from '@zplayer/shared/video'
import { isWebDAVConfigured, isGitHubConfigured } from '@zplayer/shared/core'
import type { GitHubConfig, SyncBackendId } from '@zplayer/shared/core'
import { useNovelSourceHealth } from '@zplayer/shared/novel'
import { useComicSourceHealth } from '@zplayer/shared/comic'
import {
  useSync, useSyncStore,
  requestDeviceCode, pollDeviceToken, isDeviceFlowConfigured,
  GITHUB_OAUTH_CLIENT_ID,
  testGistConnection,
} from '@zplayer/shared/sync'
import { DEFAULT_AGGREGATE_FILENAME, loadAggregatePlugin } from '@/utils/aggregate-plugin'
import { createSyncTransport, testWebDAV as rawTestWebDAV, persistWebDAVConfig, persistGitHubConfig } from '@/utils/webdav'
import { getDesktopPlatform } from '@/platform/current'
import { useTvPairing as useDesktopTvPairing } from '../../composables/useTvPairing'
import TvPairingPanel from '../TvPairingPanel.vue'
import { buildTvPairingPayload } from './config-transfer'
import type { SyncTransferSnapshot } from './config-transfer'

defineOptions({ name: 'SyncSettings' })

const emit = defineEmits<{ transferChange: [snapshot: SyncTransferSnapshot] }>()

const message = useMessage()
const settingStore = useSettingStore()

// === 聚合插件（小说/漫画/视频/音乐一体化，从 WebDAV 拉取 zplayer-aggregate.js） ===
const aggregateEnabled = ref(settingStore.aggregatePlugin.enabled)
const aggregateFilename = ref(settingStore.aggregatePlugin.filename || DEFAULT_AGGREGATE_FILENAME)
const aggregateLoading = ref(false)
const aggregateMessage = ref('')

const aggregateLastText = computed(() => {
  const t = settingStore.aggregatePlugin.lastLoadedAt
  if (!t) return '从未加载'
  const diff = Date.now() - t
  if (diff < 60000) return '刚刚'
  if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`
  return `${Math.floor(diff / 86400000)} 天前`
})

function onAggregateToggle(value: boolean) {
  aggregateEnabled.value = value
  settingStore.updateAggregatePlugin({ enabled: value })
  if (value && isWebDAVConfigured(settingStore.webdavConfig)) loadAggregate()
}

async function saveAggregateConfig() {
  settingStore.updateAggregatePlugin({
    enabled: aggregateEnabled.value,
    filename: aggregateFilename.value.trim() || DEFAULT_AGGREGATE_FILENAME,
  })
  if (settingStore.aggregatePlugin.enabled && isWebDAVConfigured(settingStore.webdavConfig)) {
    await loadAggregate()
    return
  }
  message.success('聚合插件设置已保存')
}

async function loadAggregate() {
  if (!isWebDAVConfigured(settingStore.webdavConfig)) {
    message.error('请先配置 WebDAV 数据同步')
    return
  }
  aggregateLoading.value = true
  aggregateMessage.value = ''
  try {
    const result = await loadAggregatePlugin(settingStore.webdavConfig, aggregateFilename.value.trim() || DEFAULT_AGGREGATE_FILENAME)
    const a = result.added
    const t = result.total
    const text = `小说 +${a.novel}/${t.novel} · 漫画 +${a.comic}/${t.comic} · 视频 +${a.video}/${t.video} · 直播 +${a.live}/${t.live} · 音乐 +${a.music}/${t.music}`
    aggregateMessage.value = `导入成功：${text}（跳过 ${result.skipped.novel + result.skipped.comic + result.skipped.video + result.skipped.live + result.skipped.music} 个已存在）`
    message.success(`导入成功：${text}`)
    // 手动导入后补检新源健康（对齐 App.vue 自动刷新路径；fillStaleOnly 只测缺失/过期，老源不重测）
    if (a.novel > 0) {
      useNovelSourceHealth().checkAllInBackground()
        .catch(e => console.warn('[novel-health] post-import check failed:', e))
    }
    if (a.comic > 0) {
      useComicSourceHealth().checkAllInBackground()
        .catch(e => console.warn('[comic-health] post-import check failed:', e))
    }
  }
  catch (e: any) {
    aggregateMessage.value = e?.message || '导入失败'
    message.error(`导入失败：${e?.message || '未知错误'}`)
  }
  finally {
    aggregateLoading.value = false
  }
}

// === 数据同步（后端：WebDAV / GitHub Gist，按 settingStore.syncBackend 分发） ===
// `sync` 只用于模板读状态（syncing/lastSyncedAt 等都代理自共享 syncStore，实例无关）；
// 执行动作时必须按当前后端重新解析 transport（见 doSync 内的 useSync(createSyncTransport())），
// 否则本会话内切换后端会拿旧 transport 配新后端 config。
const sync = useSync(createSyncTransport())
const syncStore = useSyncStore()

const webdavUrl = ref(settingStore.webdavConfig.url)
const webdavUsername = ref(settingStore.webdavConfig.username)
const webdavPassword = ref(settingStore.webdavConfig.password)
const webdavSyncPassword = ref(settingStore.webdavConfig.syncPassword || '')
const webdavRemotePath = ref(settingStore.webdavConfig.remotePath || '/zplayer-sync')
const testingConnection = ref(false)
const webdavFormConfigured = computed(() => isWebDAVConfigured({
  url: webdavUrl.value.trim(),
  username: webdavUsername.value,
  password: webdavPassword.value,
}))

// === GitHub Gist 后端 ===
const syncBackendChoice = ref<SyncBackendId>(settingStore.syncBackend)
const gistToken = ref(settingStore.githubConfig.token)
const gistGistId = ref(settingStore.githubConfig.gistId)
const gistSyncPassword = ref(settingStore.githubConfig.syncPassword)
const testingGist = ref(false)

/** gist 表单可保存条件：token + 同步密码都非空（gistId 允许空，首推自动创建）。 */
const gistFormFilled = computed(() => isGitHubConfigured({
  token: gistToken.value.trim(),
  syncPassword: gistSyncPassword.value,
}))
/** 同步操作按钮守卫：看当前后端的 store 态（已保存配置），表单没保存不放行。 */
const syncActiveConfigured = computed(() => sync.isConfigured.value)

function onBackendSwitch(id: SyncBackendId) {
  syncBackendChoice.value = id
  settingStore.syncBackend = id
  // 停用标志跨后端无意义：A 后端的配额满/限流不能卡死 B 后端的自动同步
  if (syncStore.quotaExceeded) syncStore.clearQuotaExceeded()
  if (syncStore.rateLimited) syncStore.clearRateLimited()
  syncStore.error = null
}

async function saveGistConfig() {
  const token = gistToken.value.trim()
  if (!token) {
    message.error('请先连接 GitHub 或填写 token')
    return
  }
  // 双闸之一：gist 是「未列出」不是私有，明文观影历史不落 gist，密码必填
  if (!gistSyncPassword.value.trim()) {
    message.error('Gist 后端必须设置同步密码：快照会强制加密后再上传')
    return
  }
  const config: GitHubConfig = {
    token,
    gistId: gistGistId.value.trim(),
    syncPassword: gistSyncPassword.value,
  }
  settingStore.githubConfig = config
  try {
    await persistGitHubConfig(config)
  } catch (err) {
    console.warn('[sync] github config persist failed:', err)
  }
  if (syncStore.quotaExceeded) syncStore.clearQuotaExceeded()
  if (syncStore.rateLimited) syncStore.clearRateLimited()
  message.success('GitHub Gist 配置已保存')
}

async function testGist() {
  testingGist.value = true
  try {
    await testGistConnection({
      token: gistToken.value.trim(),
      gistId: gistGistId.value.trim(),
      syncPassword: gistSyncPassword.value,
    })
    message.success('连接成功')
  } catch (err) {
    message.error(`连接失败：${(err as Error).message}`)
  } finally {
    testingGist.value = false
  }
}

// --- OAuth Device Flow（点一下授权） ---
// GITHUB_OAUTH_CLIENT_ID 未注册时 isDeviceFlowConfigured=false，入口隐藏，只留手动贴 token。
const deviceFlowAvailable = isDeviceFlowConfigured()
const deviceFlowActive = ref(false)
const deviceFlowUserCode = ref('')
const deviceFlowVerifyUrl = ref('')
const deviceFlowDone = ref(false)
const deviceFlowError = ref('')
let deviceFlowCancelled = false

async function startDeviceFlow() {
  deviceFlowCancelled = false
  deviceFlowActive.value = true
  deviceFlowDone.value = false
  deviceFlowError.value = ''
  try {
    const code = await requestDeviceCode(GITHUB_OAUTH_CLIENT_ID)
    deviceFlowUserCode.value = code.userCode
    deviceFlowVerifyUrl.value = code.verifyUrlComplete
    const token = await pollDeviceToken(GITHUB_OAUTH_CLIENT_ID, code.deviceCode, {
      intervalSec: code.intervalSec,
      expiresSec: code.expiresSec,
      isCancelled: () => deviceFlowCancelled,
    })
    if (deviceFlowCancelled) return
    gistToken.value = token
    deviceFlowDone.value = true
  } catch (err) {
    if (deviceFlowCancelled) return
    deviceFlowError.value = (err as Error).message
  }
}

function cancelDeviceFlow() {
  deviceFlowCancelled = true
  deviceFlowActive.value = false
}

async function openExternalUrl(url: string) {
  try {
    const handled = await getDesktopPlatform().legacy.invoke('zplayer:open-external', url)
    if (!handled) window.open(url, '_blank', 'noopener')
  } catch {
    window.open(url, '_blank', 'noopener')
  }
}

async function saveWebDAVConfig() {
  const config = {
    url: webdavUrl.value.trim().replace(/\/+$/, ''),
    username: webdavUsername.value,
    password: webdavPassword.value,
    syncPassword: webdavSyncPassword.value,
    remotePath: (webdavRemotePath.value || '/zplayer-sync').replace(/\/+$/, ''),
  }
  settingStore.webdavConfig = config
  try {
    await persistWebDAVConfig(config)
  } catch (err) {
    console.warn('[sync] webdav config persist failed:', err)
  }
  // 换账号/换目录后从干净状态开始：旧配置的配额满标志不再适用于新目标
  if (syncStore.quotaExceeded) syncStore.clearQuotaExceeded()
  message.success('WebDAV 配置已保存')
  if (settingStore.aggregatePlugin.enabled) await loadAggregate()
}

async function testWebDAV() {
  testingConnection.value = true
  try {
    await rawTestWebDAV({
      url: webdavUrl.value.trim().replace(/\/+$/, ''),
      username: webdavUsername.value,
      password: webdavPassword.value,
      syncPassword: webdavSyncPassword.value,
      remotePath: (webdavRemotePath.value || '/zplayer-sync').replace(/\/+$/, ''),
    })
    message.success('连接成功')
  } catch (err) {
    message.error(`连接失败：${(err as Error).message}`)
  } finally {
    testingConnection.value = false
  }
}

async function doSync() {
  try {
    const result = await useSync(createSyncTransport()).sync()
    message.success(result.message)
  } catch (err) {
    message.error(`同步失败：${(err as Error).message}`)
  }
}

async function doForcePush() {
  try {
    await useSync(createSyncTransport()).forcePush()
    message.success('上传成功')
  } catch (err) {
    message.error(`上传失败：${(err as Error).message}`)
  }
}

async function doForcePull() {
  try {
    await useSync(createSyncTransport()).forcePull()
    message.success('下载成功')
  } catch (err) {
    message.error(`下载失败：${(err as Error).message}`)
  }
}

const lastSyncText = computed(() => {
  if (!sync.lastSyncedAt.value) return '从未同步'
  const diff = Date.now() - sync.lastSyncedAt.value
  if (diff < 60000) return '刚刚'
  if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`
  return `${Math.floor(diff / 86400000)} 天前`
})

async function openNutstoreWeb() {
  // 跳到坚果云 Web 端看流量规则 / 升级套餐。WebDAV 协议层拿不到账号级流量，
  // 必须走 Web UI。Electron 里 window.open 只会开无地址栏的子窗，走系统浏览器。
  const url = 'https://www.jianguoyun.com/#/fileManager'
  try {
    const handled = await getDesktopPlatform().legacy.invoke('zplayer:open-external', url)
    if (!handled) window.open(url, '_blank', 'noopener')
  } catch {
    window.open(url, '_blank', 'noopener')
  }
}

/** 本月 zplayer 同步流量估算文案。 */
const trafficText = computed(() => {
  if (!syncStore.trafficMonth) return '暂无统计'
  return `上传 ${formatBytes(syncStore.trafficUploadedBytes)} / 下载 ${formatBytes(syncStore.trafficDownloadedBytes)}`
})

function formatBytes(n: number): string {
  if (!n) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let i = 0
  let v = n
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++ }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`
}

// === TV 配对（WebDAV 表单 + 聚合文件名序列化成配对载荷） ===
const tvPairing = useDesktopTvPairing(() => buildTvPairingPayload({
  webdav: {
    url: webdavUrl.value,
    username: webdavUsername.value,
    password: webdavPassword.value,
    syncPassword: webdavSyncPassword.value,
    remotePath: webdavRemotePath.value,
  },
  aggregateFilename: aggregateFilename.value,
}))

// 表单实时快照上报：config-qr 的二维码序列化读取同一份表单值（原单文件为直接引用，
// 拆分后经 emit → Settings.vue → props 保持「生成时读当前表单」的等价语义）。
watch(
  [webdavUrl, webdavUsername, webdavPassword, webdavSyncPassword, webdavRemotePath,
    aggregateEnabled, aggregateFilename, gistToken, gistGistId, gistSyncPassword],
  () => {
    emit('transferChange', {
      webdav: {
        url: webdavUrl.value,
        username: webdavUsername.value,
        password: webdavPassword.value,
        syncPassword: webdavSyncPassword.value,
        remotePath: webdavRemotePath.value,
      },
      aggregatePlugin: { enabled: aggregateEnabled.value, filename: aggregateFilename.value },
      github: { token: gistToken.value, gistId: gistGistId.value, syncPassword: gistSyncPassword.value },
    })
  },
  { immediate: true },
)
</script>

<template>
  <div class="settings-panel">
    <h2 class="panel-title font-display">数据同步</h2>

    <!-- 同步后端选择：切换即清停用标志（A 后端的配额满/限流不卡死 B 后端） -->
    <section class="setting-section">
      <h3 class="section-title">同步后端</h3>
      <n-radio-group :value="syncBackendChoice" @update:value="onBackendSwitch">
        <n-radio value="webdav">WebDAV · 坚果云 / 自建 NAS</n-radio>
        <n-radio value="gist">GitHub Gist · 数据存在自己的 GitHub（强制端到端加密）</n-radio>
      </n-radio-group>
    </section>

    <!-- 配额已满 banner（红，仅 WebDAV 后端）：自动同步已停用 -->
    <div v-if="syncStore.quotaExceeded && settingStore.syncBackend === 'webdav'" class="quota-banner">
      <n-alert type="error" :show-icon="true" title="坚果云上传流量已用完，自动同步已停用">
        本月上传流量已耗尽（免费版 1GB / 月）。清理文件不会恢复流量——等流量按月重置，或升级套餐后，
        点下方「立即同步试试」验证：上传成功会自动恢复正常同步。zplayer 本月自身已上传 {{ formatBytes(syncStore.trafficUploadedBytes) }}。
      </n-alert>
      <div class="quota-banner-actions">
        <n-button size="small" type="error" ghost @click="openNutstoreWeb">
          打开坚果云（看流量 / 升级）
        </n-button>
        <n-button
          size="small"
          type="primary"
          :loading="sync.syncing.value"
          :disabled="!syncActiveConfigured"
          @click="doSync"
        >
          立即同步试试
        </n-button>
      </div>
    </div>

    <!-- GitHub 限流 banner（红，仅 gist 后端）：自动同步已停用 -->
    <div v-else-if="syncStore.rateLimited && settingStore.syncBackend === 'gist'" class="quota-banner">
      <n-alert type="error" :show-icon="true" title="GitHub API 限流，自动同步已暂停">
        GitHub 接口每小时限 5000 次请求，一般约 1 小时后自动恢复。点「立即同步试试」验证：成功会自动重新启用。
      </n-alert>
      <div class="quota-banner-actions">
        <n-button
          size="small"
          type="primary"
          :loading="sync.syncing.value"
          :disabled="!syncActiveConfigured"
          @click="doSync"
        >
          立即同步试试
        </n-button>
      </div>
    </div>

    <!-- 普通同步失败 banner（黄）：非配额/限流问题，但用户应该知道 -->
    <div v-else-if="syncStore.error" class="quota-banner">
      <n-alert type="warning" :show-icon="true" :title="`上次同步失败：${syncStore.error}`">
        自动同步会按下次变更重试。如果持续失败，检查同步配置或网络。
      </n-alert>
      <div class="quota-banner-actions">
        <n-button size="small" @click="syncStore.error = null">知道了</n-button>
      </div>
    </div>

    <section v-if="syncBackendChoice === 'webdav'" class="setting-section">
      <h3 class="section-title">WebDAV 配置</h3>
      <div class="webdav-form">
        <div class="form-row">
          <label class="form-label">WebDAV 地址</label>
          <n-input v-model:value="webdavUrl" placeholder="http://192.168.x.x:5212" />
        </div>
        <div class="form-row">
          <label class="form-label">账号</label>
          <n-input v-model:value="webdavUsername" placeholder="WebDAV 账号" />
        </div>
        <div class="form-row">
          <label class="form-label">密码</label>
          <n-input v-model:value="webdavPassword" type="password" show-password-on="click" placeholder="WebDAV 密码" />
        </div>
        <div class="form-row">
          <label class="form-label">同步密码（可选）</label>
          <n-input v-model:value="webdavSyncPassword" type="password" show-password-on="click" placeholder="用于加密同步快照" />
        </div>
        <div class="form-row">
          <label class="form-label">远程目录</label>
          <n-input v-model:value="webdavRemotePath" placeholder="/zplayer-sync" />
        </div>
        <div class="form-actions">
          <n-button :loading="testingConnection" @click="testWebDAV">测试连接</n-button>
          <n-button type="primary" @click="saveWebDAVConfig">保存配置</n-button>
        </div>
      </div>
      <div class="set-hint">坚果云填 https://dav.jianguoyun.com/dav + 目录 /zplayer-sync；极空间地址如 http://内网IP:端口 + 目录 /dav/zplayer-sync</div>
      <div class="set-hint">同步密码会用 AES-256 加密上传的快照，服务商只能看到密文；忘记后远程数据无法找回。留空则按明文同步。</div>
    </section>

    <section v-else class="setting-section">
      <h3 class="section-title">GitHub Gist 配置</h3>

      <!-- Device Flow：点一下授权。成功后面板保留（label 变「重新连接」），
           Settings 在 KeepAlive 里 setup 只跑一次，藏掉会导致本会话内无法重新授权 -->
      <div v-if="deviceFlowAvailable" class="webdav-form">
        <div v-if="!deviceFlowActive" class="form-actions">
          <n-button type="primary" @click="startDeviceFlow">
            {{ deviceFlowDone ? '重新连接 GitHub（点一下授权）' : '连接 GitHub（点一下授权）' }}
          </n-button>
        </div>
        <template v-else>
          <div class="form-row">
            <label class="form-label">在浏览器打开 GitHub 授权页，输入以下代码并点 Authorize：</label>
            <div class="form-actions">
              <span class="device-code">{{ deviceFlowUserCode }}</span>
              <n-button size="small" @click="openExternalUrl(deviceFlowVerifyUrl || 'https://github.com/login/device')">打开授权页</n-button>
              <n-button size="small" quaternary @click="cancelDeviceFlow">取消</n-button>
            </div>
          </div>
          <div class="set-hint">等待授权中，完成后自动填入 token…（授权页打不开多半是网络问题，可改用下方手动填 token）</div>
        </template>
        <div v-if="deviceFlowError" class="set-hint" style="color: var(--n-error-color, #e88080);">授权失败：{{ deviceFlowError }}</div>
      </div>

      <div class="webdav-form">
        <div class="form-row">
          <label class="form-label">GitHub Token</label>
          <n-input v-model:value="gistToken" type="password" show-password-on="click" placeholder="Personal Access Token（勾选 gist 权限）" />
        </div>
        <div class="form-row">
          <label class="form-label">Gist ID</label>
          <n-input v-model:value="gistGistId" placeholder="留空 = 首次上传自动创建" />
        </div>
        <div class="form-row">
          <label class="form-label">同步密码（必填）</label>
          <n-input v-model:value="gistSyncPassword" type="password" show-password-on="click" placeholder="快照强制加密；忘记后远程数据无法找回" />
        </div>
        <div class="form-actions">
          <n-button :loading="testingGist" :disabled="!gistToken.trim()" @click="testGist">测试连接</n-button>
          <n-button type="primary" :disabled="!gistFormFilled" @click="saveGistConfig">保存配置</n-button>
        </div>
      </div>
      <div class="set-hint">数据以密文存在你自己的 Secret Gist 里（仅访问 https://api.github.com；快照 gzip 压缩 + AES-256-GCM 加密，GitHub 也只能看到密文）。Gist 是「未列出」而非私有，同步密码必填。</div>
      <div class="set-hint">Gist ID 留空即可：首次上传自动创建秘密 Gist 并回填。token 只用于授权头，不会出现在任何日志里。</div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">同步操作</h3>
      <div class="set-row">
        <span class="set-text">上次同步</span>
        <span class="set-val">{{ sync.syncing.value ? '同步中…' : lastSyncText }}</span>
      </div>
      <div class="set-row">
        <span class="set-text">本月同步流量（zplayer 自身估算）</span>
        <span class="set-val">{{ trafficText }}</span>
      </div>
      <div v-if="settingStore.syncBackend === 'webdav'" class="set-hint">只统计 zplayer 的同步请求；坚果云账号总流量（含其他文件和设备）以上方「打开坚果云」官网显示为准。免费版每月上传 1GB / 下载 3GB。</div>
      <div v-else class="set-hint">GitHub 认证 API 限额 5000 请求/小时，无月流量上限；已启用 gzip 压缩，正常使用远低于限额。</div>
      <div class="sync-actions">
        <n-button type="primary" :loading="sync.syncing.value" :disabled="!syncActiveConfigured" @click="doSync">
          双向同步
        </n-button>
        <n-button :loading="sync.syncing.value" :disabled="!syncActiveConfigured" @click="doForcePush">
          仅上传
        </n-button>
        <n-button :loading="sync.syncing.value" :disabled="!syncActiveConfigured" @click="doForcePull">
          仅下载
        </n-button>
      </div>
      <div class="set-hint">双向同步先合并远程数据到本地，再上传合并后的结果。首次使用建议先在一端「仅上传」，另一端「仅下载」。</div>
    </section>

    <section class="setting-section">
      <h3 class="section-title">聚合插件</h3>
      <div class="set-row">
        <span class="set-text">自动加载</span>
        <n-switch :value="aggregateEnabled" @update:value="onAggregateToggle" />
      </div>
      <div class="set-row">
        <span class="set-text">上次加载</span>
        <span class="set-val">{{ aggregateLastText }}</span>
      </div>
      <div class="webdav-form">
        <div class="form-row">
          <label class="form-label">文件名（放在 WebDAV remotePath 目录下）</label>
          <n-input v-model:value="aggregateFilename" placeholder="zplayer-aggregate.js" />
        </div>
        <div class="form-actions">
          <n-button @click="saveAggregateConfig">保存设置</n-button>
          <n-button type="primary" :loading="aggregateLoading" @click="loadAggregate">重新拉取</n-button>
        </div>
      </div>
      <div v-if="aggregateMessage" class="set-hint" style="margin-top: 12px;">{{ aggregateMessage }}</div>
      <div class="set-hint">插件会在启动、回到前台、保存相关配置时自动拉取，并每 5 分钟主动检查一次（内容未变化时近零流量）；修改文件名后保存会立即重新拉取。</div>
      <div class="set-hint">构建产物来自私有仓库 zplayer-plugin：pnpm build 后上传 dist/zplayer-aggregate.js。</div>
    </section>

    <TvPairingPanel
      :status="tvPairing.status.value"
      :starting="tvPairing.starting.value"
      :remaining-seconds="tvPairing.remainingSeconds.value"
      :completed-device="tvPairing.completedDevice.value"
      :error-message="tvPairing.errorMessage.value"
      :configured="webdavFormConfigured"
      @start="tvPairing.start"
      @stop="tvPairing.stop"
    />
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

.webdav-form { display: flex; flex-direction: column; gap: 14px; }
.form-row { display: flex; flex-direction: column; gap: 6px; }
.form-label { font-size: 12px; color: var(--text-secondary); font-weight: 500; }
.form-actions { display: flex; gap: 12px; margin-top: 4px; }
.sync-actions { display: flex; gap: 12px; margin-top: 12px; }

/* 同步异常 banner：alert + 按钮组上下排版，按钮组与 alert 间距一致 */
.quota-banner { margin-bottom: 24px; }
/* Device Flow 授权码大字展示：等宽 + 字距，方便跨屏抄写 */
.device-code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 22px;
  font-weight: 700;
  letter-spacing: 3px;
  user-select: all;
}
.quota-banner-actions {
  display: flex;
  gap: 8px;
  margin-top: 10px;
  justify-content: flex-end;
}
</style>
