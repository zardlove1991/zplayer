import type { DanmakuClient, DanmakuItem } from './types'

/** localStorage 实现 —— 单机弹幕(原 apps/desktop/src/utils/dplayer-danmaku.ts 逻辑) */
export function createLocalDanmakuClient(storage: Storage): DanmakuClient {
  const STORAGE_PREFIX = 'zplayer:danmaku:'
  const MAX_ITEMS_PER_VIDEO = 5000

  type DanmakuRow = [number, number, number, string, string]

  function key(matchId: string): string {
    return `${STORAGE_PREFIX}${matchId}`
  }

  function readRows(matchId: string): DanmakuRow[] {
    try {
      const raw = storage.getItem(key(matchId))
      const parsed = raw ? JSON.parse(raw) : []
      return Array.isArray(parsed) ? parsed : []
    }
    catch {
      return []
    }
  }

  function writeRows(matchId: string, rows: DanmakuRow[]): void {
    try {
      storage.setItem(key(matchId), JSON.stringify(rows.slice(-MAX_ITEMS_PER_VIDEO)))
    }
    catch {
      // localStorage 满了 / 隐私模式 —— 静默失败,不影响播放
    }
  }

  function rowFromItem(item: DanmakuItem): DanmakuRow {
    return [
      Number(item.time) || 0,
      Number(item.type) || 0,
      Number(item.color) || 0xffffff,
      String(item.author || '观众'),
      String(item.text || ''),
    ]
  }

  function itemFromRow(row: DanmakuRow): DanmakuItem {
    return {
      time: Number(row[0]) || 0,
      type: Number(row[1]) || 0,
      color: Number(row[2]) || 0xffffff,
      author: String(row[3] || ''),
      text: String(row[4] || ''),
    }
  }

  return {
    /**
     * no-op 匹配 —— 本地 backend 没有"匹配"概念,直接把 name 当 storage key 用。
     * 保留此方法只为满足 DanmakuClient 接口(让调用方在 kind 无关场景
     * 无需分支判断);返回值恒为 name,调用方 `id ?? fallback` 永远走不到 fallback。
     */
    async matchByName(name) {
      return name
    },

    async getComments(matchId) {
      return readRows(matchId).map(itemFromRow)
    },

    async sendComment(matchId, item) {
      const rows = readRows(matchId)
      rows.push(rowFromItem({ ...item, author: item.author || '观众' }))
      writeRows(matchId, rows)
      return true
    },
  }
}
