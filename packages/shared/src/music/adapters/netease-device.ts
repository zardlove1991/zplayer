// packages/shared/src/music/adapters/netease-device.ts
// 网易 eapi deviceId 的纯实现（从 stores/netease-device.ts 的数据逻辑搬出）。
// 不再 import pinia：CLI 纯 Node 无 Pinia，原 store 直接抛。
// 用 core/storage 的平台注入点持久化，App 与 CLI 各自注入实现，行为等价。
//
// 兼容旧数据：pinia persist 旧 key `netease-device` 存的是 { deviceId } 对象，
// 首次读取时沿用其中的 id 并迁到新 key `netease-device-id`，老用户不会重置。

import { tryGetStorageSync, trySetStorageSync } from '../../core/storage'

const HEX_CHARS = '0123456789ABCDEF'
const KEY = 'netease-device-id'
const LEGACY_KEY = 'netease-device'
const VALID_ID = /^[0-9A-F]{52}$/

function randomDeviceId(): string {
  let id = ''
  for (let i = 0; i < 52; i++)
    id += HEX_CHARS[Math.floor(Math.random() * 16)]
  return id
}

/** 跨会话稳定的 52 位大写 hex；无平台存储时进程内稳定。 */
export function ensureNeteaseDeviceId(): string {
  let stored = tryGetStorageSync<unknown>(KEY)
  if (typeof stored !== 'string' || !VALID_ID.test(stored)) {
    const legacy = tryGetStorageSync<unknown>(LEGACY_KEY)
    const legacyId = typeof legacy === 'string' ? legacy : (legacy as { deviceId?: unknown } | null)?.deviceId
    if (typeof legacyId === 'string' && VALID_ID.test(legacyId)) stored = legacyId
  }
  if (typeof stored === 'string' && VALID_ID.test(stored)) return stored
  const id = randomDeviceId()
  trySetStorageSync(KEY, id)
  return id
}
