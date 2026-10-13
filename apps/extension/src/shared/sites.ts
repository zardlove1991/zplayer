// 源仓库：Site[] 存 chrome.storage.local（key zplayer:sites）。
// 插件侧无 Vue app/Pinia——shared 的 site store 不可用，这里直接 JSON 读写 + 内存缓存；
// Site 结构与 @zplayer/shared/video 完全一致（adapter 层吃的就是这个形状）。
// 纯逻辑（upsert/toggle/remove 合并语义）拆成纯函数供单测，chrome.storage 触碰面保持最薄。
import type { Site } from '@zplayer/shared/video'

const STORAGE_KEY = 'zplayer:sites'

export async function loadSites(): Promise<Site[]> {
  const got = await chrome.storage.local.get(STORAGE_KEY)
  const sites = got?.[STORAGE_KEY]
  return Array.isArray(sites) ? sites.filter(s => s && typeof s.id === 'string') : []
}

export async function saveSites(sites: Site[]): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEY]: sites })
}

/** 手动添加的源 id 前缀（TVBox 导入源是 tvbox_<订阅id>_<key>，由 mapSiteToSite 生成） */
export function newManualSiteId(): string {
  return `custom_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

/**
 * TVBox 订阅 id：由订阅 URL 稳定哈希（djb2 → base36）。
 * 必须跨重复导入稳定——mapSiteToSite 生成 `tvbox_<订阅id>_<key>`，id 不稳则同订阅重复导入会累积副本。
 */
export function subscriptionIdFromUrl(url: string): string {
  const trimmed = url.trim()
  let h = 5381
  for (let i = 0; i < trimmed.length; i++) {
    h = ((h << 5) + h + trimmed.charCodeAt(i)) | 0
  }
  return (h >>> 0).toString(36)
}

/**
 * 按 id upsert（TVBox 重复同步幂等语义，同 desktop importSites）：
 * 新增插入队首（最近导入优先可见），已存在则更新 name/url/ext/enabled 之外的字段并保持原 enabled。
 */
export function upsertSites(existing: Site[], incoming: Site[]): Site[] {
  const existingIds = new Set(existing.map(s => s.id))
  // 已存在：更新映射字段但保持用户手动设置过的 enabled；新增：插入队首（最近导入优先可见）
  const fresh = incoming.filter(s => !existingIds.has(s.id))
  const updated = existing.map((e) => {
    const next = incoming.find(i => i.id === e.id)
    return next ? { ...next, enabled: e.enabled } : e
  })
  return [...fresh, ...updated]
}

export function toggleSite(sites: Site[], id: string, enabled: boolean): Site[] {
  return sites.map(s => (s.id === id ? { ...s, enabled } : s))
}

export function removeSites(sites: Site[], ids: string[]): Site[] {
  const kill = new Set(ids)
  return sites.filter(s => !kill.has(s.id))
}

export function enabledSites(sites: Site[]): Site[] {
  return sites.filter(s => s.enabled !== false)
}

/** 手动加源表单校验（纯函数，单测锁） */
export function validateManualSiteInput(input: { name: string, url: string, type: string }): string | null {
  if (!input.name.trim()) return '名称不能为空'
  if (!/^https?:\/\//i.test(input.url.trim())) return 'API 地址必须是 http(s):// 开头'
  if (!input.type) return '请选择源类型'
  return null
}
