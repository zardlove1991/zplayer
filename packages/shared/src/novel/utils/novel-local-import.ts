/**
 * 本地导入编排（平台无关）：规范化 → 章节切分 → 内容指纹 → 写索引。
 *
 * 独立于 adapter 与 store 之外，避免「store 编排导入 ↔ adapter 读索引」循环引用。
 * 文本持久化由调用方拿 result.text 自行完成（desktop IPC / mobile fs），
 * 失败时应回滚 removeBook —— 平台 IO 语义不同，shared 不越层代劳。
 */
import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'
import { encodeUtf8 } from './novel-txt-export'
import { normalizeLocalNovelText, parseLocalNovelFileName, splitLocalNovelChapters } from './novel-local-split'
import { useNovelLocalBooksStore, type LocalNovelBookMeta } from '../stores/novel-local-books'

/** 本地导入书伪书源的 site key */
export const LOCAL_NOVEL_SITE = 'local'

/** 内容指纹（bookId）：sha256 前 16 hex 位（同名不同内容共存，同内容重导幂等） */
export function localNovelBookId(normalizedText: string): string {
  return bytesToHex(sha256(encodeUtf8(normalizedText))).slice(0, 16)
}

export interface LocalNovelImportResult {
  meta: LocalNovelBookMeta
  /** 规范化后的全文文本——平台层负责持久化（save 通道/IndexedDB），索引已写入 store */
  text: string
  /** 同内容已导入过（bookId 幂等命中），本次仅返回已有元信息 */
  duplicated: boolean
}

export function buildLocalNovelImport(fileName: string, rawText: string): LocalNovelImportResult {
  const text = normalizeLocalNovelText(rawText)
  if (!text.trim()) throw new Error('文件内容为空')
  const bookId = localNovelBookId(text)
  const store = useNovelLocalBooksStore()
  const existing = store.getBook(bookId)
  // 同内容重导 = 幂等 no-op：保留首导入元信息（标题不被后来的文件名覆盖）
  if (existing) {
    return { meta: existing, text, duplicated: true }
  }
  const { title, author } = parseLocalNovelFileName(fileName)
  const meta: LocalNovelBookMeta = {
    bookId,
    title,
    author,
    fileName: fileName || '未命名.txt',
    size: text.length,
    chapters: splitLocalNovelChapters(text),
    importedAt: Date.now(),
  }
  store.upsertBook(meta)
  return { meta, text, duplicated: false }
}
