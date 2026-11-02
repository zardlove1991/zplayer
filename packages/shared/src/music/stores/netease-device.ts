import { defineStore } from 'pinia'
import { ref } from 'vue'

/**
 * 网易云 eapi 设备标识：首用生成 52 位大写 hex 并持久化，跨会话稳定复用。
 *
 * 参考 mygo-cloudmusic eapi.go device()：网易信任「见过的设备」，每次请求换
 * 随机 deviceId 会落风控池；固定 deviceId 是 eapi 长期稳定性的前提。
 * 它不是机密（mygo 也不进 keychain），与登录态 MUSIC_U（后续 Plan C）分开存。
 */
const HEX_CHARS = '0123456789ABCDEF'

function randomDeviceId(): string {
  let id = ''
  for (let i = 0; i < 52; i++)
    id += HEX_CHARS[Math.floor(Math.random() * 16)]
  return id
}

export const useNeteaseDeviceStore = defineStore('netease-device', () => {
  const deviceId = ref('')

  /** 取设备 ID：persist 恢复为空（首装/清数据）时生成一次；赋值即触发 persist 落盘 */
  function ensure(): string {
    if (!deviceId.value)
      deviceId.value = randomDeviceId()
    return deviceId.value
  }

  return { deviceId, ensure }
}, {
  persist: true,
})
