import type {NovelTxtEncoding} from '@zplayer/shared/novel';
/**
 * 小说导出的平台落地层（H5 / APP-PLUS）：TXT + EPUB + HTML。
 *
 * H5：Blob + <a download> 触发浏览器下载（TXT 带 UTF-8 BOM，Windows 记事本打开不乱码；
 *     EPUB 为 application/epub+zip 二进制）。
 * APP-PLUS：写入 _doc/novels/<fileName>（复用 cache-video/fs-adapter 的 Android Java IO bridge，
 *     TXT 走文本写（GBK 走 Base64→byte[] 二进制写），EPUB/HTML 走 Base64→byte[] 直写；iOS 降级 plus.io FileWriter/Blob）。
 *
 * 说明：C11 收编后 ensureDir/writeTextFile 走 shared fsIo（mobile 实现在 fs-adapter），
 *   这里直接复用现有实现避免重复维护 Android bridge；后续若多模块共用可再整体抽离。
 */
import { encodeNovelText,  sanitizeFileName } from '@zplayer/shared/novel'
import { ensureDir, writeTextFile } from '@zplayer/shared/video-cache'

// #ifdef APP-PLUS
declare const plus: any
// #endif

export interface NovelTxtSaveResult {
  /** 保存通道：h5 = 浏览器下载；app = 写入 _doc 沙盒 */
  kind: 'h5' | 'app'
  /** APP 端保存的相对路径（_doc/...），H5 为空 */
  savedPath?: string
}

/** 把整本 txt 文本落到当前平台；失败 reject（带错误消息）。 */
export function saveNovelTxt(text: string, fileName: string, encoding: NovelTxtEncoding = 'utf-8'): Promise<NovelTxtSaveResult> {
  // 二次防御：调用方漏传安全文件名时，这里再兜底一次（去掉 Windows/Unix 非法字符）
  const safeName = `${sanitizeFileName(fileName.replace(/\.txt$/i, ''))  }.txt`
  // #ifdef H5
  return new Promise<NovelTxtSaveResult>((resolve, reject) => {
    try {
      // utf-8 带 BOM（Windows 记事本打开不乱码）；gbk 用编码后二进制 Blob（兼容旧设备阅读器，so-novel #231）
      const blob = encoding === 'gbk'
        ? new Blob([encodeNovelText(text, 'gbk')], { type: 'text/plain;charset=gbk' })
        : new Blob([`\uFEFF${  text}`], { type: 'text/plain;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = safeName
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 2000)
      resolve({ kind: 'h5' })
    }
    catch (e) {
      reject(e instanceof Error ? e : new Error(String(e)))
    }
  })
  // #endif

  // #ifdef APP-PLUS
  const dir = '_doc/novels/'
  const full = dir + safeName
  return ensureDir(dir)
    .then(() => {
      // gbk 走二进制写，避免文本写二次编码（writeTextFile 固定 UTF-8）
      if (encoding === 'gbk') {
        const bytes = encodeNovelText(text, 'gbk')
        if (plus.os && plus.os.name === 'Android') {
          return writeBinaryViaAndroidIO(full, bytesToBase64(bytes))
        }
        return writeBinaryViaPlusIO(full, bytes, 'text/plain;charset=gbk')
      }
      return writeTextFile(full, `\uFEFF${  text}`)
    })
    .then(() => ({ kind: 'app' as const, savedPath: full }))
  // #endif

  // 兜底：非 H5 / APP 平台（如小程序）返回空实现
  return Promise.resolve({ kind: 'h5' })
}

/**
 * Uint8Array → Base64（不依赖 btoa，APP webview / H5 通用）。
 * EPUB 在 APP 端以 Base64 字符串传给 Android Java bridge 解码为 byte[] 直写。
 */
export function bytesToBase64(bytes: Uint8Array): string {
  const CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!
    const b1 = bytes[i + 1]
    const b2 = bytes[i + 2]
    out += CHARS[b0 >> 2]
    out += CHARS[((b0 & 0x03) << 4) | ((b1 ?? 0) >> 4)]
    out += b1 === undefined ? '=' : CHARS[((b1 & 0x0F) << 2) | ((b2 ?? 0) >> 6)]
    out += b2 === undefined ? '=' : CHARS[b2 & 0x3F]
  }
  return out
}

// #ifdef APP-PLUS
/** Android：plus.android bridge 直调 java.io.FileOutputStream 写二进制（同步、无回调链）。 */
function writeBinaryViaAndroidIO(path: string, base64: string): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      const File = plus.android.importClass('java.io.File')
      const FileOutputStream = plus.android.importClass('java.io.FileOutputStream')
      const Base64 = plus.android.importClass('android.util.Base64')
      const absPath = plus.io.convertLocalFileSystemURL(path)
      const file = new File(absPath)
      const parent = file.getParentFile()
      if (parent && !parent.exists()) parent.mkdirs()
      const bytes = Base64.decode(base64, Base64.DEFAULT)
      const fos = new FileOutputStream(absPath)
      fos.write(bytes)
      fos.close()
      console.log(`[novel-export] AndroidIO write ok: ${absPath} (${bytes.length} bytes)`)
      resolve()
    }
    catch (e) {
      const msg = (e as Error).message || String(e)
      console.warn(`[novel-export] AndroidIO 写失败: path=${path} err=${msg}`)
      reject(new Error(`AndroidIO ${msg}`))
    }
  })
}

/** iOS / Java bridge 失败降级：plus.io FileWriter + Blob 写二进制。 */
function writeBinaryViaPlusIO(path: string, bytes: Uint8Array, mime = 'application/octet-stream', timeoutMs = 10000): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false
    const done = (err?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (err) reject(err)
      else resolve()
    }
    const timer = setTimeout(() => done(new Error(`writeBinary ${path} timeout after ${timeoutMs}ms`)), timeoutMs)
    const parent = path.replace(/\/[^/]+$/, '')
    const name = path.split('/').pop() || 'file'
    plus.io.resolveLocalFileSystemURL(
      parent,
      (dir: any) => dir.getFile(
        name,
        { create: true, exclusive: false },
        (fileEntry: any) => fileEntry.createWriter(
          (writer: any) => {
            writer.onwrite = () => done()
            writer.onerror = (e: any) => done(new Error(`write ${path} failed: ${e}`))
            writer.write(new Blob([bytes], { type: mime }))
          },
          (err: any) => done(new Error(`createWriter failed: ${err.message || err}`)),
        ),
        (err: any) => done(new Error(`getFile ${name} failed: ${err.message || err}`)),
      ),
      (err: any) => done(new Error(`resolveLocalFileSystemURL ${parent} failed: ${err.message || err}`)),
    )
  })
}
// #endif

/** 把整本 EPUB 字节落到当前平台；失败 reject（带错误消息）。 */
export function saveNovelEpub(bytes: Uint8Array, fileName: string): Promise<NovelTxtSaveResult> {
  // 二次防御：调用方漏传安全文件名时，这里再兜底一次（去掉 Windows/Unix 非法字符）
  const safeName = `${sanitizeFileName(fileName.replace(/\.epub$/i, ''))  }.epub`
  // #ifdef H5
  return new Promise<NovelTxtSaveResult>((resolve, reject) => {
    try {
      const blob = new Blob([bytes], { type: 'application/epub+zip' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = safeName
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 2000)
      resolve({ kind: 'h5' })
    }
    catch (e) {
      reject(e instanceof Error ? e : new Error(String(e)))
    }
  })
  // #endif

  // #ifdef APP-PLUS
  const dir = '_doc/novels/'
  const full = dir + safeName
  return ensureDir(dir)
    .then(() => {
      if (plus.os && plus.os.name === 'Android') {
        return writeBinaryViaAndroidIO(full, bytesToBase64(bytes))
      }
      return writeBinaryViaPlusIO(full, bytes, 'application/epub+zip')
    })
    .then(() => ({ kind: 'app' as const, savedPath: full }))
  // #endif

  // 兜底：非 H5 / APP 平台（如小程序）返回空实现
  return Promise.resolve({ kind: 'h5' })
}
/** 把整本 HTML 网页落盘到当前平台（so-novel 导出三格式之一）；失败 reject（带错误消息）。 */
export function saveNovelHtml(bytes: Uint8Array, fileName: string): Promise<NovelTxtSaveResult> {
  // 二次防御：调用方漏传安全文件名时，这里再兜底一次（去掉 Windows/Unix 非法字符）
  const safeName = `${sanitizeFileName(fileName.replace(/\.html$/i, ''))  }.html`
  // #ifdef H5
  return new Promise<NovelTxtSaveResult>((resolve, reject) => {
    try {
      const blob = new Blob([bytes], { type: 'text/html;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = safeName
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 2000)
      resolve({ kind: 'h5' })
    }
    catch (e) {
      reject(e instanceof Error ? e : new Error(String(e)))
    }
  })
  // #endif

  // #ifdef APP-PLUS
  const dir = '_doc/novels/'
  const full = dir + safeName
  return ensureDir(dir)
    .then(() => {
      if (plus.os && plus.os.name === 'Android') {
        return writeBinaryViaAndroidIO(full, bytesToBase64(bytes))
      }
      return writeBinaryViaPlusIO(full, bytes, 'text/html;charset=utf-8')
    })
    .then(() => ({ kind: 'app' as const, savedPath: full }))
  // #endif

  // 兜底：非 H5 / APP 平台（如小程序）返回空实现
  return Promise.resolve({ kind: 'h5' })
}
