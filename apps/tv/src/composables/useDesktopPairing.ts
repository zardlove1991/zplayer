import { computed, onMounted, shallowRef } from 'vue'
import { decodeConfigTransferWithPin } from '@zplayer/shared/sync'
import { isWebDAVConfigured } from '@zplayer/shared/core'
import type { WebDAVConfig } from '@zplayer/shared/core'
import { useSettingStore } from '@zplayer/shared/video'
import {
  DEFAULT_AGGREGATE_FILENAME,
  loadAggregatePluginFromWebDAV,
} from '../utils/aggregate-plugin'
import type { AggregatePluginLoadResult } from '../utils/aggregate-plugin'
import { TvHttpClient } from '../api/http'
import { discoverDesktopPairingEndpoints } from '../native/tv-pairing'
import type { DesktopPairingEndpoint } from '../native/tv-pairing'

type PairingPhase = 'idle' | 'discovering' | 'pin' | 'pairing' | 'importing' | 'loading-plugin' | 'done'

const http = new TvHttpClient()

/** IPv4 或合法主机名（防止 `http://${host}:${port}` 拼接被注入路径） */
function isValidHost(host: string): boolean {
  const clean = host.replace(/^https?:\/\//i, '').replace(/\/+$/, '')
  if (!clean) return false
  const ipv4 = /^(?:\d{1,3}\.){3}\d{1,3}$/.test(clean)
    && clean.split('.').every(part => Number(part) <= 255)
  const hostname = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?)+$/.test(clean)
  return ipv4 || hostname
}

function isValidPort(port: string): boolean {
  const value = Number(port)
  return Number.isInteger(value) && value > 0 && value <= 65535
}

function cleanManualHost(host: string): string {
  return host.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '')
}

function normalizeWebdav(value: unknown): WebDAVConfig | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const url = typeof raw.url === 'string' ? raw.url.trim().replace(/\/+$/, '') : ''
  if (!/^https?:\/\//i.test(url)) return null

  let remotePath = typeof raw.remotePath === 'string' && raw.remotePath.trim()
    ? raw.remotePath.trim().replace(/\/+$/, '')
    : '/zplayer-sync'
  if (!remotePath.startsWith('/')) remotePath = `/${remotePath}`

  const config: WebDAVConfig = {
    url,
    username: typeof raw.username === 'string' ? raw.username : '',
    password: typeof raw.password === 'string' ? raw.password : '',
    remotePath,
    syncPassword: typeof raw.syncPassword === 'string' ? raw.syncPassword : '',
  }
  return isWebDAVConfigured(config) ? config : null
}

function formatPluginResult(result: AggregatePluginLoadResult): string {
  return `已导入 ${result.manifest.name || '聚合插件'}：视频 ${result.total.video} / 直播 ${result.total.live} / 小说 ${result.total.novel} / 漫画 ${result.total.comic} / 音乐 ${result.total.music} / 听书 ${result.total.audio}`
}

export function useDesktopPairing() {
  const settingStore = useSettingStore()
  const phase = shallowRef<PairingPhase>('idle')
  const endpoints = shallowRef<DesktopPairingEndpoint[]>([])
  const selectedEndpoint = shallowRef<DesktopPairingEndpoint | null>(null)
  const manualHost = shallowRef('')
  const manualPort = shallowRef('')
  const pin = shallowRef('')
  const errorMessage = shallowRef('')
  const pluginMessage = shallowRef('')
  const pluginWarning = shallowRef('')

  const manualValid = computed(() => isValidHost(manualHost.value.trim()) && isValidPort(manualPort.value))

  const statusText = computed(() => ({
    idle: '等待扫描',
    discovering: '正在寻找桌面端',
    pin: '请输入 PIN',
    pairing: '正在校验 PIN',
    importing: '正在导入配置',
    'loading-plugin': '正在拉取聚合插件',
    done: '配对完成',
  }[phase.value]))

  function fail(message: string, nextPhase: PairingPhase = 'idle') {
    errorMessage.value = message
    phase.value = nextPhase
  }

  async function discover(timeoutMs = 5000) {
    if (phase.value === 'discovering') return
    phase.value = 'discovering'
    errorMessage.value = ''
    try {
      const result = await discoverDesktopPairingEndpoints({ timeoutMs })
      // 结果只在该用户仍停留在「发现」阶段时才生效：手动连接/输 PIN 期间
      // 迟到的发现结果（浏览器 UDP 超时失败、真机慢网成功）不得覆盖用户已选的设备或已输入的 PIN
      if (phase.value !== 'discovering') return
      endpoints.value = result.endpoints
        .filter(endpoint => endpoint.expiresAt > Date.now())
        .sort((a, b) => a.host.localeCompare(b.host, undefined, { numeric: true }))
      if (endpoints.value.length) {
        selectedEndpoint.value = endpoints.value[0]
        phase.value = 'pin'
      }
      else {
        selectedEndpoint.value = null
        phase.value = 'idle'
      }
    }
    catch (error) {
      if (phase.value !== 'discovering') return
      fail(error instanceof Error ? error.message : '自动发现失败，请改用手动地址', 'idle')
    }
  }

  function selectEndpoint(endpoint: DesktopPairingEndpoint) {
    if (endpoint.expiresAt <= Date.now()) {
      fail('这个桌面端的配对窗口已过期，请重新扫描', 'idle')
      return
    }
    selectedEndpoint.value = endpoint
    pin.value = ''
    errorMessage.value = ''
    pluginMessage.value = ''
    pluginWarning.value = ''
    phase.value = 'pin'
  }

  function useManualEndpoint() {
    if (!manualValid.value) {
      fail('请填写桌面端显示的 IP 和端口')
      return
    }
    selectEndpoint({
      host: cleanManualHost(manualHost.value),
      port: Number(manualPort.value),
      instanceId: `manual:${cleanManualHost(manualHost.value)}:${manualPort.value}`,
      expiresAt: Number.MAX_SAFE_INTEGER,
    })
  }

  function inputDigit(digit: string) {
    if (phase.value !== 'pin' || pin.value.length >= 6) return
    errorMessage.value = ''
    pin.value += digit
    if (pin.value.length === 6) void pair()
  }

  function backspacePin() {
    if (phase.value !== 'pin') return
    errorMessage.value = ''
    pin.value = pin.value.slice(0, -1)
  }

  function clearPin() {
    if (phase.value !== 'pin') return
    errorMessage.value = ''
    pin.value = ''
  }

  function applyWebdav(config: WebDAVConfig) {
    settingStore.webdavConfig = config
  }

  function applyAggregateConfig(enabled: boolean, filename: string) {
    const safeFilename = filename.trim() || DEFAULT_AGGREGATE_FILENAME
    settingStore.updateAggregatePlugin({
      enabled,
      filename: safeFilename,
      lastLoadedAt: 0,
      lastStats: '',
    })
  }

  async function loadPluginAfterPairing() {
    phase.value = 'loading-plugin'
    try {
      const result = await loadAggregatePluginFromWebDAV()
      pluginMessage.value = formatPluginResult(result)
      pluginWarning.value = ''
      phase.value = 'done'
    }
    catch (error) {
      // WebDAV 配置已经导入；拉取失败时保留配对完成态，避免用户误以为需要重新配对。
      pluginWarning.value = `配置已保存，但聚合插件拉取失败：${error instanceof Error ? error.message : String(error)}`
      pluginMessage.value = ''
      phase.value = 'done'
    }
  }

  async function pair() {
    const endpoint = selectedEndpoint.value
    if (phase.value === 'pairing' || phase.value === 'importing' || phase.value === 'loading-plugin') return
    if (!endpoint || pin.value.length !== 6) return
    if (endpoint.expiresAt <= Date.now()) {
      fail('配对窗口已过期，请在桌面端重新发起', 'idle')
      return
    }

    phase.value = 'pairing'
    errorMessage.value = ''
    const enteredPin = pin.value
    try {
      const response = await http.request<{ payload?: string, error?: string }>({
        url: `http://${endpoint.host}:${endpoint.port}/zplayer-tv/pair`,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        data: { pin: enteredPin, deviceName: 'ZPlayer TV' },
        timeout: 10000,
      })

      if (response.statusCode === 401) {
        fail('PIN 不正确，请重新输入', 'pin')
        pin.value = ''
        return
      }
      if (response.statusCode === 429) {
        fail('PIN 错误次数过多，请在桌面端重新发起配对', 'idle')
        return
      }
      if (response.statusCode < 200 || response.statusCode >= 300) {
        fail(response.data?.error || `配对失败 HTTP ${response.statusCode}`, 'pin')
        return
      }
      if (typeof response.data?.payload !== 'string') {
        fail('桌面端返回的配置无效，请重新发起配对', 'idle')
        return
      }

      // 以下属于「导入」阶段：desktop 是一次性服务，校验成功即销毁，
      // 此后任何失败都不能当 PIN 错误处理，也不能重试同一端点
      phase.value = 'importing'
      let payload
      try {
        // 只接受 PIN 派生密钥加密的 zpcfg3，拒绝降级到明文/静态密钥格式
        payload = await decodeConfigTransferWithPin(response.data.payload, enteredPin)
      }
      catch {
        fail('配置校验失败（PIN 不匹配或链路被篡改），请在桌面端重新发起配对', 'idle')
        return
      }

      const webdav = normalizeWebdav(payload.webdav)
      if (!webdav) {
        fail('桌面端尚未配置有效的 WebDAV，请在桌面端配置后重新发起配对', 'idle')
        return
      }
      applyWebdav(webdav)
      applyAggregateConfig(
        payload.aggregatePlugin?.enabled !== false,
        payload.aggregatePlugin?.filename || DEFAULT_AGGREGATE_FILENAME,
      )
      await loadPluginAfterPairing()
    }
    catch (error) {
      fail(error instanceof Error ? error.message : '配对失败，请确认两台设备在同一局域网', 'pin')
    }
  }

  async function retryPlugin() {
    if (phase.value === 'pairing' || phase.value === 'importing' || phase.value === 'loading-plugin') return
    if (!isWebDAVConfigured(settingStore.webdavConfig)) {
      pluginWarning.value = 'WebDAV 配置缺失，请重新配对'
      return
    }
    await loadPluginAfterPairing()
  }

  onMounted(() => {
    void discover()
  })

  return {
    phase,
    endpoints,
    selectedEndpoint,
    manualHost,
    manualPort,
    manualValid,
    pin,
    errorMessage,
    pluginMessage,
    pluginWarning,
    statusText,
    discover,
    selectEndpoint,
    useManualEndpoint,
    inputDigit,
    backspacePin,
    clearPin,
    pair,
    retryPlugin,
  }
}
