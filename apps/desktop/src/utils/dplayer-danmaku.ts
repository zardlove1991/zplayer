import type { DPlayerApiBackend, DPlayerDanmakuItem } from 'dplayer'

const STORAGE_PREFIX = 'zplayer:danmaku:'
const MAX_LOCAL_ITEMS = 5000

type DanmakuRow = [number, number, number, string, string]

function storageKey(id: string): string {
  return `${STORAGE_PREFIX}${id}`
}

function readRows(id: string): DanmakuRow[] {
  try {
    const raw = localStorage.getItem(storageKey(id))
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed : []
  }
  catch {
    return []
  }
}

function writeRows(id: string, rows: DanmakuRow[]) {
  try {
    localStorage.setItem(storageKey(id), JSON.stringify(rows.slice(-MAX_LOCAL_ITEMS)))
  }
  catch {}
}

function rowsToItems(rows: DanmakuRow[]): DPlayerDanmakuItem[] {
  return rows.map((row) => ({
    time: Number(row[0]) || 0,
    type: Number(row[1]) || 0,
    color: Number(row[2]) || 0xffffff,
    author: String(row[3] || ''),
    text: String(row[4] || ''),
  }))
}

function idFromUrl(url: string): string {
  try {
    return new URL(url, 'http://local').searchParams.get('id') || 'default'
  }
  catch {
    return 'default'
  }
}

/**
 * 未配置 DPlayer v3 API 时的本地弹幕后端，按视频 id 存到 localStorage。
 * 数据格式与 DPlayer v3 API 的 read/send 保持一致。
 */
export function createLocalDanmakuBackend(): DPlayerApiBackend {
  return {
    read({ url, success, error }) {
      try {
        success(rowsToItems(readRows(idFromUrl(url))))
      }
      catch (e) {
        error?.(e instanceof Error ? e.message : '读取本地弹幕失败')
      }
    },
    send({ url, data, success, error }) {
      try {
        const id = String(data.id || idFromUrl(url))
        const rows = readRows(id)
        rows.push([
          Number(data.time) || 0,
          Number(data.type) || 0,
          Number(data.color) || 0xffffff,
          String(data.author || '观众'),
          String(data.text || ''),
        ])
        writeRows(id, rows)
        success?.({ code: 0 })
      }
      catch (e) {
        error?.(e instanceof Error ? e.message : '保存本地弹幕失败')
      }
    },
  }
}
