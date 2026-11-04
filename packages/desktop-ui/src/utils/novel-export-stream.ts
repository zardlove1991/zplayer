/**
 * 小说流式导出渲染层封装（desktop 专属）。
 *
 * 编排：另存为拿目标路径（取消 = 零浪费）→ writer.open() → onSlot 逐章追加 →
 * finish 收尾（统计行原位回填 / EPUB 中央目录）→ 关闭句柄。
 * 用户中途取消（signal abort）与写盘失败都走「优雅收尾」：半截文件保留可打开，
 * 统计行回填为当前实际值 —— 取消的产物是合法前缀而不是残缺字节流。
 *
 * 顺序保证：onSlot 是同步回调，这里用一条 promise 链（lastWrite）串行化 append，
 * 保证主进程收到的写入顺序 == onSlot 顺序；写盘失败（磁盘满等）置 writeError
 * 并中止抓取，不静默吞错。
 */
import {
  createNovelStreamWriter, fetchNovelChapters,
  type INovelAdapter, type NovelBook, type NovelStreamFormat,
} from '@zplayer/shared/novel'
import { getDesktopPlatform } from '@/platform/current'
import type { DesktopInvokeChannel } from '@/platform/types'

export type NovelExportFormat = NovelStreamFormat

export interface NovelExportStream {
  filePath: string
  append: (bytes: Uint8Array) => Promise<void>
  patch: (offset: number, bytes: Uint8Array) => Promise<void>
  close: () => Promise<{ filePath: string, bytes: number }>
}

/** 与 electron/novel-export-stream.js 的 NOVEL_EXPORT_CHANNELS 对应（跨进程不能 import，改动需双侧同步） */
const NOVEL_EXPORT_STREAM_CHANNELS = {
  begin: 'zplayer-novel:export-begin',
  write: 'zplayer-novel:export-write',
  patch: 'zplayer-novel:export-patch',
  close: 'zplayer-novel:export-close',
} as const

function invoke<T = any>(channel: DesktopInvokeChannel, data?: any): Promise<T> {
  if (!getDesktopPlatform().capabilities.legacyServices) throw new Error('当前环境不支持流式导出（legacy 服务不可用）')
  return getDesktopPlatform().legacy.invoke<T>(channel, data) as Promise<T>
}

/** Electron 渲染层才走流式；纯浏览器 dev 环境回落整本内存 + Blob 下载 */
export function canStreamNovelExport(): boolean {
  return getDesktopPlatform().capabilities.legacyServices
}

/** 弹另存为并打开句柄；用户取消返回 null（此时未抓任何内容，调用方静默返回即可） */
export async function beginNovelExport(
  format: NovelExportFormat,
  defaultName: string,
): Promise<NovelExportStream | null> {
  const res = await invoke<{ canceled: boolean, handle?: string, filePath?: string }>(
    NOVEL_EXPORT_STREAM_CHANNELS.begin,
    { format, defaultName },
  )
  if (res.canceled || !res.handle || !res.filePath) return null
  const handle = res.handle
  return {
    filePath: res.filePath,
    append: bytes => invoke(NOVEL_EXPORT_STREAM_CHANNELS.write, { handle, chunk: bytes }),
    patch: (offset, bytes) => invoke(NOVEL_EXPORT_STREAM_CHANNELS.patch, { handle, offset, chunk: bytes }),
    close: () => invoke(NOVEL_EXPORT_STREAM_CHANNELS.close, { handle }),
  }
}

export interface StreamExportParams {
  format: NovelExportFormat
  adapter: INovelAdapter
  /** 含完整章节目录的书籍（分页源需先补齐目录） */
  book: NovelBook
  /** 书源显示名（TXT/HTML 头部「来源」行） */
  sourceName: string
  /** 用户取消信号（详情页离开 / 点取消导出） */
  signal: AbortSignal
  onProgress?: (done: number, total: number) => void
}

export interface StreamExportResult {
  /** saved = 完整落盘；canceled-dialog = 另存为取消（未抓取）；aborted = 中途取消（半截保留）；error = 失败（半截保留） */
  status: 'saved' | 'canceled-dialog' | 'aborted' | 'error'
  filePath?: string
  bytes: number
  chars: number
  exported: number
  failed: number
  error?: string
}

export async function streamExportNovelBook(params: StreamExportParams): Promise<StreamExportResult> {
  const { format, adapter, book, sourceName, signal, onProgress } = params
  const writer = createNovelStreamWriter(format, {
    title: book.title || '未知书名',
    author: book.author,
    sourceName,
    chapters: book.chapters,
  })

  const stream = await beginNovelExport(format, writer.fileName)
  if (!stream) return { status: 'canceled-dialog', bytes: 0, chars: 0, exported: 0, failed: 0 }

  // 内部信号：用户取消（外部 signal）与写盘失败都会中止抓取
  const internal = new AbortController()
  const onExternalAbort = () => internal.abort()
  signal.addEventListener('abort', onExternalAbort, { once: true })
  // 另存为对话框期间（监听器挂上前）signal 就可能已 abort，此时不会补发事件
  if (signal.aborted) internal.abort()

  let exported = 0
  let failed = 0
  let writeError: unknown = null
  let lastWrite: Promise<void> = Promise.resolve()

  // 收尾不变量（成功 / 取消 / 写盘失败共用）：补尾段 + 统计行回填，
  // 保证半截文件也是合法前缀（EPUB 中央目录完整、TXT/HTML 统计为实际值）
  const finalize = async () => {
    const fin = writer.finish({ exported, failed })
    await stream.append(fin.tail)
    if (fin.patch) await stream.patch(fin.patch.offset, fin.patch.data)
  }

  try {
    await stream.append(writer.open())
    await fetchNovelChapters(adapter, book.bookId, book.chapters, {
      signal: internal.signal,
      onProgress: (done, total) => onProgress?.(done, total),
      onSlot: (slot, index) => {
        if ('error' in slot) failed++
        else exported++
        const bytes = writer.writeSlot(slot, index)
        lastWrite = lastWrite
          .then(() => stream.append(bytes))
          .catch((e) => {
            if (!writeError) {
              writeError = e
              internal.abort()
            }
          })
      },
    })
    await lastWrite
    if (writeError) throw writeError

    await finalize()
    const closed = await stream.close()
    return {
      status: 'saved',
      filePath: closed.filePath,
      bytes: writer.bytes,
      chars: writer.chars,
      exported,
      failed,
    }
  }
  catch (e) {
    // 半截文件优雅收尾；句柄已坏时放弃收尾
    await lastWrite.catch(() => {})
    await finalize().catch(() => {})
    await stream.close().catch(() => {})

    if (!writeError && internal.signal.aborted) {
      return {
        status: 'aborted',
        filePath: stream.filePath,
        bytes: writer.bytes,
        chars: writer.chars,
        exported,
        failed,
      }
    }
    return {
      status: 'error',
      error: (writeError as Error)?.message || (e as Error)?.message || String(e),
      filePath: stream.filePath,
      bytes: writer.bytes,
      chars: writer.chars,
      exported,
      failed,
    }
  }
  finally {
    signal.removeEventListener('abort', onExternalAbort)
  }
}
