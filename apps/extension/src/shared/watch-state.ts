// 插件侧观看状态（收藏★ + 观看进度）：chrome.storage 本地记录 + 脏标记 + 源桥同步 payload。
// 形状与桌面 shared/video 的 HistoryItem / FavoriteItem 严格对齐——桥 POST /api/collection
// 送到桌面渲染层后可直接 store.upsert / addFavorite / removeFavorite，随桌面既有 WebDAV
// 同步管道上传（凭据不出桌面端，插件不碰 WebDAV）。
// 记录口径：playFlag 恒 '直链'（插件接管播的是解析直链，与桌面 deep-link:play 的直链记录同键）。
import type { FavoriteItem, HistoryItem } from '@zplayer/shared/video'

const HISTORY_KEY = 'zplayer:history'
const FAV_KEY = 'zplayer:favorites'
const DIRTY_KEY = 'zplayer:collection-dirty'
const PREV_FAV_IDS_KEY = 'zplayer:favorites-prev-ids'
const LOCAL_HISTORY_CAP = 100

export const EXT_PLAY_FLAG = '直链'

function storage(): chrome.storage.StorageArea {
  return chrome.storage.local
}

async function read<T>(key: string, fallback: T): Promise<T> {
  const got = await storage().get(key)
  return (got?.[key] as T) ?? fallback
}

async function write(key: string, value: unknown): Promise<void> {
  await storage().set({ [key]: value })
}

/** 记录/续播一条观看进度（键 = id+siteId+playFlag，集内进度合并进 episodeProgressMap） */
export async function upsertWatchProgress(rec: {
  id: string
  siteId: string
  name: string
  pic?: string
  episodeIndex: number
  episodeName: string
  url: string
  progress: number
  duration: number
}): Promise<void> {
  if (!rec.id || !rec.siteId) return
  const list = await read<HistoryItem[]>(HISTORY_KEY, [])
  const item: HistoryItem = {
    id: rec.id,
    name: rec.name,
    ...(rec.pic ? { pic: rec.pic } : {}),
    siteId: rec.siteId,
    playFlag: EXT_PLAY_FLAG,
    episodeIndex: rec.episodeIndex,
    episodeName: rec.episodeName,
    playUrls: [rec.url],
    progress: rec.progress,
    duration: rec.duration,
    updatedAt: Date.now(),
    episodeProgressMap: { [rec.episodeIndex]: { progress: rec.progress, duration: rec.duration } },
  }
  const idx = list.findIndex(h => h.id === item.id && h.siteId === item.siteId && h.playFlag === item.playFlag)
  if (idx !== -1) {
    const existing = list[idx]
    item.episodeProgressMap = { ...existing.episodeProgressMap, ...item.episodeProgressMap }
    list.splice(idx, 1)
  }
  list.unshift(item)
  if (list.length > LOCAL_HISTORY_CAP) list.splice(LOCAL_HISTORY_CAP)
  await write(HISTORY_KEY, list)
  await markDirtyHistory()
}

export async function isExtFavorite(id: string, siteId: string): Promise<boolean> {
  const list = await read<FavoriteItem[]>(FAV_KEY, [])
  return list.some(f => f.id === id && f.siteId === siteId)
}

/** 切换收藏，返回切换后的状态 */
export async function toggleExtFavorite(item: FavoriteItem): Promise<boolean> {
  const list = await read<FavoriteItem[]>(FAV_KEY, [])
  const idx = list.findIndex(f => f.id === item.id && f.siteId === item.siteId)
  let nowFav: boolean
  if (idx !== -1) {
    list.splice(idx, 1)
    nowFav = false
  }
  else {
    list.unshift(item)
    nowFav = true
  }
  await write(FAV_KEY, list)
  await markDirtyFavorites()
  return nowFav
}

async function markDirtyHistory(): Promise<void> {
  const dirty = await read<{ history?: boolean, favorites?: boolean }>(DIRTY_KEY, {})
  await write(DIRTY_KEY, { ...dirty, history: true })
}

async function markDirtyFavorites(): Promise<void> {
  const dirty = await read<{ history?: boolean, favorites?: boolean }>(DIRTY_KEY, {})
  await write(DIRTY_KEY, { ...dirty, favorites: true })
}

export interface CollectionSyncPayload {
  history?: HistoryItem[]
  favorites?: { action: 'add' | 'remove', item: FavoriteItem }[]
}

/**
 * 构建同步载荷（有脏才建）：history 发全量本地列表（≤100 条，桌面端 upsert 幂等合并）；
 * favorites 发动作差分（相对上次推送的 id 集合 diff 出 add/remove，使取消收藏可传播）。
 */
export async function collectCollectionPayload(): Promise<CollectionSyncPayload | null> {
  const dirty = await read<{ history?: boolean, favorites?: boolean }>(DIRTY_KEY, {})
  const payload: CollectionSyncPayload = {}
  if (dirty.history) payload.history = await read<HistoryItem[]>(HISTORY_KEY, [])
  if (dirty.favorites) {
    const list = await read<FavoriteItem[]>(FAV_KEY, [])
    const prevIds = await read<string[]>(PREV_FAV_IDS_KEY, [])
    const prevSet = new Set(prevIds)
    const nowIds = new Set<string>()
    const favActions: CollectionSyncPayload['favorites'] = []
    for (const f of list) {
      nowIds.add(`${f.id}|${f.siteId}`)
      if (!prevSet.has(`${f.id}|${f.siteId}`)) favActions.push({ action: 'add', item: f })
    }
    for (const prevId of prevIds) {
      if (!nowIds.has(prevId)) {
        const [id, siteId] = prevId.split('|')
        if (id && siteId) favActions.push({ action: 'remove', item: { id, siteId, name: '', addedAt: 0 } })
      }
    }
    payload.favorites = favActions
  }
  return Object.keys(payload).length ? payload : null
}

/** 推送成功后清脏并记录收藏快照（供下次差分） */
export async function markCollectionPushed(): Promise<void> {
  await write(DIRTY_KEY, {})
  const list = await read<FavoriteItem[]>(FAV_KEY, [])
  await write(PREV_FAV_IDS_KEY, list.map(f => `${f.id}|${f.siteId}`))
}

/**
 * 推送防抖（5s）：观看进度 10s 一拍，逐拍直推会打爆桥——合并窗口内多次标记只发一次。
 * fire-and-forget：发送失败保留脏标记，随下次动作或 destroy 冲洗重试。
 */
let pushTimer: ReturnType<typeof setTimeout> | null = null
export function scheduleCollectionPush(send: () => void): void {
  if (pushTimer) return
  pushTimer = setTimeout(() => {
    pushTimer = null
    try { send() } catch { /* 发送侧自行 catch */ }
  }, 5000)
}
