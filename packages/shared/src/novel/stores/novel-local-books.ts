/**
 * 本地导入小说 store —— 导入索引（持久化）+ 全文文本加载注入点。
 *
 * 分层约定（与 setPlatformHttp 同思路）：
 *   - 本模块只持有「切分索引」（章节标题 + 字符偏移），随 pinia persist 走；
 *   - 全文文本由平台层持久化（desktop: userData/local-novels/<bookId>.txt；
 *     mobile: _doc/novel-local/<bookId>.txt / H5 IndexedDB），并通过
 *     setNovelLocalTextLoader() 注入读取实现 —— shared 不接触任何平台 IO。
 *   - LocalNovelAdapter（adapters/sites/local.ts）经本模块取索引、经注入的
 *     loader 取全文后按偏移切片，带 LRU 文本缓存。
 */
import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { LocalNovelChapterSlice } from '../utils/novel-local-split'
import { buildLocalNovelImport, LOCAL_NOVEL_SITE } from '../utils/novel-local-import'
import { useNovelBookshelfStore } from './novel-bookshelf'

export interface LocalNovelBookMeta {
  /** 内容 md5 前 16 位（同名不同内容共存，同内容重导幂等） */
  bookId: string
  title: string
  author: string
  /** 导入时的原始文件名（book.json / 导出默认名用） */
  fileName: string
  /** 规范化后字符数 */
  size: number
  chapters: LocalNovelChapterSlice[]
  importedAt: number
}

type LocalTextLoader = (bookId: string) => Promise<string>

let textLoader: LocalTextLoader | null = null

/** 平台启动时注入本地全文读取实现（desktop IPC / mobile uni fs / H5 IndexedDB）。
 *  换 loader 意味着读取环境变了，旧 loader 缓存的文本一并失效。 */
export function setNovelLocalTextLoader(loader: LocalTextLoader): void {
  textLoader = loader
  textCache.clear()
}

function requireLoader(): LocalTextLoader {
  if (!textLoader) throw new Error('本地书读取未初始化')
  return textLoader
}

// ─── 全文 LRU 缓存（adapter 用；上限 3 本，避免多本大书常驻内存） ──

const textCache = new Map<string, string>()
const TEXT_CACHE_MAX = 3

/** 读全文（带缓存）。文本丢失（文件被删）时抛错，由调用方转为「源不可用」。 */
export async function loadLocalNovelText(bookId: string): Promise<string> {
  const hit = textCache.get(bookId)
  if (hit !== undefined) {
    // 触摸 LRU 顺序
    textCache.delete(bookId)
    textCache.set(bookId, hit)
    return hit
  }
  const text = await requireLoader()(bookId)
  if (!text) throw new Error('本地书文件丢失，请重新导入')
  if (textCache.size >= TEXT_CACHE_MAX) {
    const oldest = textCache.keys().next().value
    if (oldest !== undefined) textCache.delete(oldest)
  }
  textCache.set(bookId, text)
  return text
}

/** 删除书时清缓存（文件删除后避免读到已删文本） */
export function evictLocalNovelText(bookId: string): void {
  textCache.delete(bookId)
}

// ─── 平台 IO 注入 + 导入/删除编排 ──────────────────────────
// pick/save/delete 与平台文件系统能力强相关（desktop IPC / mobile H5 input+IndexedDB
// / APP plus.io），shared 只定义契约；importLocalNovelFromPicker 串起
// 选文件 → 切分建索引 → 持久化全文 → 上书架 的完整流程。

export interface LocalNovelPlatformIO {
  /** 弹文件选择器并读出文本（含编码检测）；用户取消返回 null */
  pickFile(): Promise<{ fileName: string, text: string } | null>
  /** 持久化全文（bookId 是内容指纹） */
  saveText(bookId: string, text: string): Promise<void>
  /** 删除已持久化的全文 */
  deleteText(bookId: string): Promise<void>
}

let platformIO: LocalNovelPlatformIO | null = null

export function setNovelLocalPlatformIO(io: LocalNovelPlatformIO): void {
  platformIO = io
}

export function hasNovelLocalPlatformIO(): boolean {
  return !!platformIO
}

export type LocalNovelImportStatus = 'canceled' | 'imported' | 'duplicate'

export interface LocalNovelImportOutcome {
  status: LocalNovelImportStatus
  meta?: LocalNovelBookMeta
  error?: string
}

/**
 * 从平台文件选择器导入本地 TXT：
 * pickFile → buildLocalNovelImport（规范化/切分/指纹/写索引）→ saveText → 上书架。
 * saveText 失败时回滚索引，不留「有索引无文本」的坏书。
 */
export async function importLocalNovelFromPicker(): Promise<LocalNovelImportOutcome> {
  if (!platformIO) return { status: 'canceled', error: '当前平台不支持导入本地书' }
  let picked: { fileName: string, text: string } | null
  try {
    picked = await platformIO.pickFile()
  }
  catch (e) {
    return { status: 'canceled', error: (e as Error)?.message || String(e) }
  }
  if (!picked) return { status: 'canceled' }

  let meta: LocalNovelBookMeta
  let text: string
  let duplicated: boolean
  try {
    const built = buildLocalNovelImport(picked.fileName, picked.text)
    meta = built.meta
    text = built.text
    duplicated = built.duplicated
  }
  catch (e) {
    return { status: 'canceled', error: (e as Error)?.message || String(e) }
  }

  if (duplicated) {
    // 重导幂等：不重写全文（bookId 是内容指纹，内容必然相同，APP 端大书写盘很贵）；
    // 全文丢失时顺手修复，然后按 duplicate 状态返回（UI 提示已在书架）
    try {
      await loadLocalNovelText(meta.bookId)
    }
    catch {
      try { await platformIO.saveText(meta.bookId, text) } catch { /* 修复失败保持原状 */ }
    }
    return { status: 'duplicate', meta }
  }

  try {
    await platformIO.saveText(meta.bookId, text)
  }
  catch (e) {
    useNovelLocalBooksStore().removeBook(meta.bookId) // 回滚索引（仅首导入，不会误删已有书）
    return { status: 'canceled', error: `保存本地书失败：${(e as Error)?.message || e}` }
  }

  // 上书架（本地书与在线书同用书架；详情/阅读/导出全走 site=local 伪书源）
  const shelf = useNovelBookshelfStore()
  if (!shelf.isBookmarked(LOCAL_NOVEL_SITE, meta.bookId)) {
    shelf.addBook({
      site: LOCAL_NOVEL_SITE,
      bookId: meta.bookId,
      title: meta.title,
      author: meta.author,
      description: `本地导入 · ${meta.fileName}`,
    })
  }
  return { status: 'imported', meta }
}

/** 删除本地导入书（文本 + 索引 + 书架项）。非 local 站点返回 false（调用方走原删除逻辑）。 */
export async function deleteLocalNovelBook(site: string, bookId: string): Promise<boolean> {
  if (site !== LOCAL_NOVEL_SITE) return false
  try {
    await platformIO?.deleteText(bookId)
  }
  catch { /* 文件已不在时忽略，索引照删 */ }
  evictLocalNovelText(bookId)
  useNovelLocalBooksStore().removeBook(bookId)
  useNovelBookshelfStore().removeBook(site, bookId)
  return true
}

export const useNovelLocalBooksStore = defineStore('novel-local-books', () => {
  const books = ref<Record<string, LocalNovelBookMeta>>({})

  function upsertBook(meta: LocalNovelBookMeta): void {
    books.value[meta.bookId] = meta
  }

  function getBook(bookId: string): LocalNovelBookMeta | undefined {
    return books.value[bookId]
  }

  function removeBook(bookId: string): void {
    delete books.value[bookId]
    evictLocalNovelText(bookId)
  }

  return { books, upsertBook, getBook, removeBook }
}, {
  persist: {
    paths: ['books'],
  },
})
