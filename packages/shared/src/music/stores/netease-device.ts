import { defineStore } from 'pinia'
import { ref } from 'vue'
import { ensureNeteaseDeviceId } from '../adapters/netease-device'

/**
 * 网易云 eapi 设备标识：首用生成 52 位大写 hex 并持久化，跨会话稳定复用。
 *
 * 参考 mygo-cloudmusic eapi.go device()：网易信任「见过的设备」，每次请求换
 * 随机 deviceId 会落风控池；固定 deviceId 是 eapi 长期稳定性的前提。
 * 它不是机密（mygo 也不进 keychain），与登录态 MUSIC_U（后续 Plan C）分开存。
 *
 * 数据逻辑已拆到 adapters/netease-device.ts（纯 Node 可调用）；本 store 保留
 * App 侧的 ref 视图与 persist 形状，ensure() 委托纯函数——App 行为不变。
 */
export const useNeteaseDeviceStore = defineStore('netease-device', () => {
  const deviceId = ref('')

  /** 取设备 ID：已有值（含 persist 恢复 / 调用方显式赋值）沿用；否则委托纯函数生成并持久化。 */
  function ensure(): string {
    if (!deviceId.value) deviceId.value = ensureNeteaseDeviceId()
    return deviceId.value
  }

  return { deviceId, ensure }
}, {
  persist: true,
})
