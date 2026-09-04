import { reactive } from 'vue'
import { isWebDAVConfigured } from '@zplayer/shared/core'
import { useSettingStore } from '@zplayer/shared/video'

// 配对健康度（TV 单例状态）：数据链路是否可用，由聚合插件刷新结果埋点驱动。
// - unpaired：WebDAV 未配置（没配过对）
// - ok：最近一次拉取成功
// - stale：WebDAV 凭据被拒（401/403）——桌面端改密码/换号后 TV 不会自动恢复，
//   必须重新配对。这是「静默失效」最伤用户的一类，设置页要把它顶到眼前。
// - error：临时故障（网络断、超时、插件文件暂时拉不到），重试可恢复
// 注意：聚合插件被禁用时刷新器不会跑，health 停留在旧值，展示层需结合
// aggregatePlugin.enabled 自行判断（见 Settings 数据链路卡片）。

export type PairingHealth = 'unpaired' | 'ok' | 'stale' | 'error'

const state = reactive({
  health: 'unpaired' as PairingHealth,
  message: '',
  lastOkAt: 0,
})

export function markPairingPullOk() {
  state.health = 'ok'
  state.message = ''
  state.lastOkAt = Date.now()
}

export function markPairingPullFail(error: unknown) {
  const settingStore = useSettingStore()
  if (!isWebDAVConfigured(settingStore.webdavConfig)) {
    state.health = 'unpaired'
    state.message = ''
    return
  }
  const message = error instanceof Error ? error.message : String(error)
  state.health = /账号或密码|权限|401|403/.test(message) ? 'stale' : 'error'
  state.message = message
}

export function usePairingHealth() {
  return state
}
