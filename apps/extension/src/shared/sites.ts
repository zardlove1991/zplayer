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
 * JSON 粘贴导入的「订阅 id」：内容 djb2 哈希（base36）。
 * 先 parse→stringify 压平再哈希：同内容不同缩进/空白导入幂等（id 稳定不累积副本），
 * 不同内容互不撞 id。非法 JSON 时退回原文 trim 后哈希。
 */
export function subscriptionIdFromJson(raw: string): string {
  let canonical = raw.trim()
  try {
    canonical = JSON.stringify(JSON.parse(canonical))
  }
  catch { /* 非法 JSON 由上层报错，这里按原文哈希兜底 */ }
  let h = 5381
  for (let i = 0; i < canonical.length; i++) {
    h = ((h << 5) + h + canonical.charCodeAt(i)) | 0
  }
  return (h >>> 0).toString(36)
}

/** zplayer 原生 Site 的合法 type 集合（与 options 页 SITE_TYPES 保持一致） */
export const ZPLAYER_SITE_TYPES = new Set<string>([
  't0', 't1', 't3-appys-v2', 't3-alist', 't4-catvod', 't4-drpys', 't4-drpyjs0', 'bilibili', 'emby',
])

export type PastedJson =
  | { kind: 'zplayer', sites: Record<string, unknown>[] }
  | { kind: 'tvbox', text: string }
  | { kind: 'error', reason: string }

/**
 * 识别粘贴的 JSON 形状（JSON 导入入口第一跳，纯函数单测锁）：
 * - TVBox 单仓配置：`{"sites":[{key,name,api,type:0|1|3|4,…}]}`（type 数字 + key/api 字段）
 * - zplayer 源数组：`[{name,url,type:'t1',…}]`（type 是 zplayer 字符串类型 + url 字段），
 *   也接受 `{"sites":[…]}` 包裹的 zplayer 数组（对方导出格式不一）
 * - 裸数组默认先按 TVBox sites 走（mapSiteToSite 会给不认识的条目逐条 skip 原因）
 */
export function parsePastedJson(raw: string): PastedJson {
  let data: unknown
  try {
    data = JSON.parse(raw)
  }
  catch {
    return { kind: 'error', reason: '不是合法 JSON（请粘贴完整配置文本）' }
  }
  let sitesArr: unknown
  if (Array.isArray(data)) {
    sitesArr = data
  }
  else if (data && typeof data === 'object' && Array.isArray((data as any).sites)) {
    sitesArr = (data as any).sites
  }
  else {
    return { kind: 'error', reason: '未找到 sites 数组（支持 TVBox 配置或 zplayer 源数组）' }
  }
  const first = (sitesArr as unknown[]).find(x => x && typeof x === 'object') as Record<string, unknown> | undefined
  if (!first) return { kind: 'error', reason: 'sites 数组为空' }
  const isZplayer = typeof first.type === 'string'
    && ZPLAYER_SITE_TYPES.has(first.type)
    && typeof first.url === 'string'
  if (isZplayer) return { kind: 'zplayer', sites: sitesArr as Record<string, unknown>[] }
  // TVBox 形状：裸数组包回 {sites}，parseTvboxConfig 吃对象文本
  const wrapped = Array.isArray(data) ? { sites: data, lives: [] } : data
  return { kind: 'tvbox', text: JSON.stringify(wrapped) }
}

export interface SkippedEntry { key: string, name: string, reason: string }

/**
 * zplayer 源数组 → Site[]（JSON 导入第二跳）。缺 id 用 `json_<subId>_<index>` 生成；
 * 非法项（缺 name/url、非 http(s) url、未知 type）剔除并给出原因。
 */
export function mapZplayerJsonSites(
  arr: Record<string, unknown>[],
  subId: string,
): { sites: Site[], skipped: SkippedEntry[] } {
  const sites: Site[] = []
  const skipped: SkippedEntry[] = []
  arr.forEach((raw, i) => {
    const name = String(raw?.name ?? '').trim()
    const url = String(raw?.url ?? '').trim()
    const type = String(raw?.type ?? '').trim()
    const label = name || `源${i + 1}`
    if (!name) {
      skipped.push({ key: `s${i}`, name: label, reason: '缺少 name 字段' })
      return
    }
    if (!/^https?:\/\//i.test(url)) {
      skipped.push({ key: `s${i}`, name: label, reason: 'url 缺失或非 http(s)://' })
      return
    }
    if (!ZPLAYER_SITE_TYPES.has(type)) {
      skipped.push({ key: `s${i}`, name: label, reason: `未知源类型（type ${type || '空'}）` })
      return
    }
    const ext = raw?.ext
    sites.push({
      id: typeof raw?.id === 'string' && raw.id.trim() ? raw.id.trim() : `json_${subId}_${i}`,
      name,
      url,
      type: type as Site['type'],
      enabled: raw?.enabled === false ? false : true,
      updatedAt: Date.now(),
      ...(ext !== undefined && (typeof ext === 'string' || (typeof ext === 'object' && ext !== null && !Array.isArray(ext))) ? { ext: ext as Site['ext'] } : {}),
    })
  })
  return { sites, skipped }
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
