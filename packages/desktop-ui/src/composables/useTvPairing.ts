import { computed, onUnmounted, shallowRef } from 'vue'
import { encodeConfigTransferWithPin } from '@zplayer/shared/sync'
import type { ConfigTransferPayload } from '@zplayer/shared/sync'
import { getDesktopPlatform } from '@/platform/current'

/**
 * TV 配对载荷/事件形态（机械搬迁期就地内联，形状复制自
 * apps/desktop/src/types/electron.d.ts 的同名导出；原跨包 type import 已删除）
 */
export interface TvPairingStatus {
  running: boolean
  pin?: string
  port?: number
  instanceId?: string
  expiresAt?: number
  addresses?: string[]
  broadcastError?: string
  stopReason?: string
  error?: string
}

export interface TvPairingEvent {
  type: 'started' | 'completed' | 'stopped' | 'error'
  status: TvPairingStatus
  deviceName?: string
  address?: string
  reason?: string
}

/** 均匀生成 6 位 PIN（拒绝采样避免模偏差），渲染层生成后经 IPC 交给主进程校验 */
function generatePairingPin(): string {
  const buf = new Uint32Array(1)
  const limit = Math.floor(0x100000000 / 1000000) * 1000000
  let value = 0
  do {
    crypto.getRandomValues(buf)
    value = buf[0]!
  } while (value >= limit)
  return String(value % 1000000).padStart(6, '0')
}

export function useTvPairing(buildPayload: () => ConfigTransferPayload) {
  const status = shallowRef<TvPairingStatus | null>(null)
  const starting = shallowRef(false)
  const completedDevice = shallowRef('')
  const errorMessage = shallowRef('')
  const now = shallowRef(Date.now())
  let countdownTimer: number | null = null

  const remainingSeconds = computed(() => {
    const expiresAt = status.value?.expiresAt
    if (!expiresAt) return 0
    return Math.max(0, Math.ceil((expiresAt - now.value) / 1000))
  })

  function clearCountdown() {
    if (countdownTimer != null) {
      window.clearInterval(countdownTimer)
      countdownTimer = null
    }
  }

  function finishStatus(message = '') {
    status.value = null
    clearCountdown()
    now.value = Date.now()
    if (message) errorMessage.value = message
  }

  async function start() {
    const caps = getDesktopPlatform().capabilities
    if ((!caps.legacyServices && !caps.tvPairing) || starting.value) return

    starting.value = true
    errorMessage.value = ''
    completedDevice.value = ''
    try {
      // PIN 本地生成 + payload 用 PIN 派生密钥加密（zpcfg3）：
      // 主进程与网络链路都不接触明文 payload，PIN 只经人工跨屏输入抵达 TV
      const pin = generatePairingPin()
      const encoded = await encodeConfigTransferWithPin(buildPayload(), pin)
      const nextStatus = await getDesktopPlatform().legacy.invoke<TvPairingStatus>('tv-pairing:start', { payload: encoded, pin })
      if (!nextStatus.running) {
        errorMessage.value = nextStatus.error || '配对服务启动失败'
        status.value = null
        return
      }

      status.value = nextStatus
      now.value = Date.now()
      clearCountdown()
      countdownTimer = window.setInterval(() => {
        now.value = Date.now()
      }, 1000)
    }
    catch (error) {
      errorMessage.value = error instanceof Error ? error.message : '配对服务启动失败'
      status.value = null
    }
    finally {
      starting.value = false
    }
  }

  async function stop() {
    finishStatus()
    const platform = getDesktopPlatform()
    if (platform.capabilities.legacyServices) await platform.legacy.invoke('tv-pairing:stop')
  }

  function onPairingEvent(event: TvPairingEvent) {
    if (event.type === 'completed') {
      completedDevice.value = event.deviceName || 'ZPlayer TV'
      errorMessage.value = ''
      finishStatus()
      return
    }
    if (event.type === 'stopped' && event.reason === 'expired') {
      finishStatus('配对超时，请重新发起')
      return
    }
    if (event.type === 'stopped' && event.reason === 'too-many-attempts') {
      finishStatus('PIN 错误次数过多，请重新发起')
    }
  }

  const pairingPlatform = getDesktopPlatform()
  const removeListener = pairingPlatform.capabilities.legacyServices || pairingPlatform.capabilities.tvPairing
    ? pairingPlatform.legacy.on<TvPairingEvent>('tv-pairing:event', onPairingEvent)
    : undefined

  onUnmounted(() => {
    clearCountdown()
    removeListener?.()
    const platform = getDesktopPlatform()
    if (platform.capabilities.legacyServices || platform.capabilities.tvPairing) void platform.legacy.invoke('tv-pairing:stop')
  })

  return {
    status,
    starting,
    remainingSeconds,
    completedDevice,
    errorMessage,
    start,
    stop,
  }
}
