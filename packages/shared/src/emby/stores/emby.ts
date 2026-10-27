// packages/shared/src/emby/stores/emby.ts
// Emby 服务器凭据 store。**仅存本机 persist，不注册进 useSync**（凭据不同步是
// 隐私红线，同 torrent-search 先例，__tests__ 有防回归断言）。
import { defineStore } from 'pinia'
import { ref } from 'vue'
import { bindEmbyServerLookup } from '../server-lookup'
import { bindEmbyServerResolver } from '../progress'
import type { EmbyServer } from '../types'

export function generateEmbyId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `emby_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
}

/** 稳定设备 id（X-Emby-Authorization 必需）：每台设备持久化一次 */
let cachedDeviceId = ''
export function getEmbyDeviceId(): string {
  if (cachedDeviceId) return cachedDeviceId
  const KEY = '__emby_device_id__'
  try {
    const saved = localStorage.getItem(KEY)
    if (saved) {
      cachedDeviceId = saved
      return saved
    }
  } catch { /* 无 localStorage（APP 逻辑层），退化为会话级 */ }
  const id = `zplayer-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`
  cachedDeviceId = id
  try {
    localStorage.setItem(KEY, id)
  } catch { /* 忽略 */ }
  return id
}

export const useEmbyStore = defineStore('emby', () => {
  const servers = ref<EmbyServer[]>([])

  // 进度回报会话经 resolver 从本 store 重查凭据（store 首次使用即绑定——
  // adapter getPlayUrl 起 会话后，Player 的上报点无需关心 Pinia 上下文）
  bindEmbyServerResolver((serverId: string) => servers.value.find(s => s.id === serverId))

  function addServer(input: Pick<EmbyServer, 'name' | 'baseUrl' | 'username'> & Partial<Pick<EmbyServer, 'serverType'>>): EmbyServer {
    const server: EmbyServer = {
      id: generateEmbyId(),
      name: input.name.trim() || input.baseUrl.replace(/^https?:\/\//i, '').replace(/\/+$/, ''),
      baseUrl: input.baseUrl.trim().replace(/\/+$/, ''),
      username: input.username.trim(),
      deviceId: getEmbyDeviceId(),
      serverType: input.serverType ?? 'auto',
    }
    servers.value.push(server)
    return server
  }

  function removeServer(id: string) {
    const idx = servers.value.findIndex(s => s.id === id)
    if (idx !== -1) servers.value.splice(idx, 1)
  }

  function updateServer(id: string, data: Partial<Omit<EmbyServer, 'id' | 'deviceId'>>) {
    const server = servers.value.find(s => s.id === id)
    if (server) Object.assign(server, data)
  }

  /** 登录成功回填凭据 */
  function markAuthed(id: string, accessToken: string, userId: string, username?: string) {
    const server = servers.value.find(s => s.id === id)
    if (!server) return
    server.accessToken = accessToken
    server.userId = userId
    if (username) server.username = username
    server.lastSyncAt = Date.now()
  }

  /** 401 时清凭据（提示重登） */
  function clearAuth(id: string) {
    const server = servers.value.find(s => s.id === id)
    if (server) {
      server.accessToken = undefined
      server.userId = undefined
    }
  }

  return { servers, addServer, removeServer, updateServer, markAuthed, clearAuth }
}, {
  persist: true,
})

// server-lookup 缝的模块加载期自绑定（deferred 闭包，首调 useEmbyStore() 才触 pinia）。
// adapter 已与 pinia 解耦（video/adapters/emby.ts 经 lookupEmbyServer 取凭据），
// app 入口 import 本模块即注册绑定；CLI 无 pinia 环境不加载本模块 → 绑定缺席 →
// adapter 抛「服务器不存在」由调用方按凭据不可得处理。
bindEmbyServerLookup((serverId: string) => useEmbyStore().servers.find(s => s.id === serverId))
