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
    async matchByName(name) {
      // localStorage 模式下,文件名本身就是 matchId(直接当 storage key 用)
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
