/**
 * 小说 TXT 导出记录 Store（参考视频缓存 video-cache 的持久化列表模式）
 *
 * 每次导出成功后写入一条记录，包含：文件名、保存位置（APP 文档目录 / 桌面绝对路径 / H5 浏览器下载）、
 * 文件大小、章节成功/失败数、来源与时间。用户可在「导出记录」页查看/复制路径/删除。
 * 持久化到 localStorage（persist: true），上限 MAX_RECORDS 条，超出丢弃最旧。
 */
import { defineStore } from 'pinia'
import { ref, computed } from 'vue'

export type NovelExportKind = 'h5' | 'app' | 'desktop'

export interface NovelExportRecord {
  id: string
  /** 书源 key（site id） */
  site: string
  /** 书源显示名 */
  sourceName: string
  bookId: string
  title: string
  author?: string
  /** 导出落点：h5 = 浏览器下载；app = App 文档目录；desktop = 桌面另存为 */
  kind: NovelExportKind
  /** 文件名（含 .txt） */
  fileName: string
  /** 保存路径：APP 为 _doc/novels/...，desktop 为绝对路径，H5 为空 */
  savedPath?: string
  /** TXT 文本 UTF-8 字节数 */
  bytes: number
  /** TXT 字符数 */
  chars: number
  chapterTotal: number
  chapterExported: number
  chapterFailed: number
  /** 附加说明（如 H5 提示下载目录） */
  note?: string
  createdAt: number
}

/** 最多保留的记录数，超出自动丢弃最旧 */
export const NOVEL_EXPORT_MAX_RECORDS = 100

export const useNovelExportStore = defineStore('novel-export', () => {
  const records = ref<NovelExportRecord[]>([])

  /** 按时间倒序（最新在前） */
  const sortedRecords = computed<NovelExportRecord[]>(() =>
    [...records.value].sort((a, b) => b.createdAt - a.createdAt),
  )

  const count = computed(() => records.value.length)

  function addRecord(input: Omit<NovelExportRecord, 'id' | 'createdAt'>): NovelExportRecord {
    const record: NovelExportRecord = {
      ...input,
      id: `novel-export-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      createdAt: Date.now(),
    }
    records.value.unshift(record)
    if (records.value.length > NOVEL_EXPORT_MAX_RECORDS) {
      records.value = records.value.slice(0, NOVEL_EXPORT_MAX_RECORDS)
    }
    return record
  }

  function removeRecord(id: string): void {
    records.value = records.value.filter(r => r.id !== id)
  }

  function clearRecords(): void {
    records.value = []
  }

  return {
    records,
    sortedRecords,
    count,
    addRecord,
    removeRecord,
    clearRecords,
  }
}, {
  persist: true,
})

/** 导出落点显示名（mobile / desktop 共用，避免两端重复维护） */
export const NOVEL_EXPORT_KIND_LABELS: Record<NovelExportKind, string> = {
  h5: 'H5 下载',
  app: 'App 文档',
  desktop: '桌面另存',
}

/** 文件大小人性化显示（mobile / desktop 共用） */
export function formatNovelExportBytes(bytes: number): string {
  if (!bytes) return '0 B'
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / 1024 / 1024).toFixed(2) + ' MB'
}
