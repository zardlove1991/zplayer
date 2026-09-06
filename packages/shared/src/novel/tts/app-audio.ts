/**
 * uni-app APP 逻辑层的 TTS 音频播放（合成 MP3 字节 → 临时文件 → innerAudioContext）。
 *
 * 背景（2026-09-06 安卓听书失败排查）：APP-VUE 逻辑层跑在独立 V8 isolate，无 DOM/BOM——
 * Audio / URL.createObjectURL / Blob 均不可用（TextEncoder/TextDecoder/crypto.subtle 由
 * 引擎侧降级解决），浏览器播放路径（Blob → objectURL → <audio>）整条走不通。
 *
 * 写盘复用 novel-export.ts（EPUB 导出）已验证的 bridge 模式：cache-video/fs.ts 实测
 * plus.io FileWriter.onwrite 有 race condition（偶发不回调）、uni.getFileSystemManager
 * App 端官方不支持，故 Android 直调 java.io.FileOutputStream + android.util.Base64
 * 解码同步写；iOS / bridge 失败降级 plus.io FileWriter + Blob（带超时）。
 *
 * 本模块只做运行时能力检测，不用 #ifdef（packages/shared 源码同时进 mobile/desktop
 * 构建；desktop 渲染层是完整 Chromium，引擎走浏览器路径，不会到这里）。
 */

/** APP 逻辑层是否有 innerAudioContext（浏览器环境由引擎先判定，不会走到这） */
export function uniAudioAvailable(): boolean {
  try {
    const uniApi = (globalThis as unknown as { uni?: { createInnerAudioContext?: unknown } }).uni
    return typeof uniApi?.createInnerAudioContext === 'function'
  }
  catch {
    return false
  }
}

export interface UniAudioPlayer {
  play(): void
  pause(): void
  resume(): void
  /** 停止并销毁播放器，删除临时文件（幂等） */
  destroy(): void
}

export interface UniAudioCallbacks {
  onEnded?: () => void
  onError?: (msg: string) => void
}

/**
 * 把 MP3 字节写入临时文件并创建播放器。
 * 写盘/环境失败 reject；调用方在不再使用时 destroy()（会删临时文件）。
 */
export async function createUniAudioPlayer(bytes: Uint8Array, cb: UniAudioCallbacks = {}): Promise<UniAudioPlayer> {
  const filePath = await writeTempMp3File(bytes)
  return createUniAudioPlayerFromFile(filePath, cb)
}

/** 用已写好的临时文件创建播放器（预写盘路径：播放时零写盘等待）。 */
export function createUniAudioPlayerFromFile(filePath: string, cb: UniAudioCallbacks = {}): UniAudioPlayer {
  const uniApi = (globalThis as unknown as { uni: { createInnerAudioContext: () => any } }).uni
  console.log(`[tts:edge] app 播放文件: ${filePath}`)
  let destroyed = false
  const ctx = uniApi.createInnerAudioContext()
  ctx.src = toLocalAudioSrc(filePath)
  ctx.onEnded(() => {
    if (destroyed) return
    cb.onEnded?.()
  })
  ctx.onError((err: unknown) => {
    if (destroyed) return
    const msg = (err as { errMsg?: string } | null)?.errMsg || String(err ?? '未知错误')
    console.warn(`[tts:edge] app audio onError: ${msg}`)
    cb.onError?.(msg)
  })
  return {
    play: () => { try { ctx.play() } catch { /* noop */ } },
    pause: () => { try { ctx.pause() } catch { /* noop */ } },
    resume: () => { try { ctx.play() } catch { /* noop */ } },
    destroy: () => {
      if (destroyed) return
      destroyed = true
      try { ctx.stop() } catch { /* noop */ }
      try { ctx.destroy() } catch { /* noop */ }
      removeTempFile(filePath)
    },
  }
}

// ── 临时文件 ──

/** 写合成音频到 _doc 临时文件（每次播放一个新文件，播完由 destroy 删除，避免覆盖正在播放的文件）。
 *  真机实测整段一次写约 18KB/s（bridge 传大字符串是瓶颈），预写盘把它藏进上一段播放时间里。 */
export function writeTempMp3File(bytes: Uint8Array): Promise<string> {
  const plusApi = (globalThis as unknown as { plus?: any }).plus
  if (!plusApi?.io?.convertLocalFileSystemURL) {
    return Promise.reject(new Error('当前环境不支持写音频临时文件'))
  }
  const path = `_doc/.tts_${Date.now()}_${Math.floor(Math.random() * 1e6)}.mp3`
  const t0 = Date.now()
  const b64 = bytesToBase64(bytes)
  const t1 = Date.now()
  const write = (plusApi.os?.name === 'Android' && plusApi.android)
    ? writeViaAndroidIO(plusApi, path, b64)
    : writeViaPlusIo(plusApi, path, bytes)
  return write.then((p) => {
    console.log(`[tts:edge] 写盘分段: base64 ${t1 - t0}ms + bridge 写 ${Date.now() - t1}ms`)
    return p
  })
}

/** Android：java bridge 同步直写（novel-export.ts::writeBinaryViaAndroidIO 同款，已验证可靠）。 */
function writeViaAndroidIO(plusApi: any, path: string, base64: string): Promise<string> {
  return new Promise((resolve, reject) => {
    try {
      const File = plusApi.android.importClass('java.io.File')
      const FileOutputStream = plusApi.android.importClass('java.io.FileOutputStream')
      const Base64 = plusApi.android.importClass('android.util.Base64')
      // java.io.File 不识别 _doc/ 等 dcloud 别名，先转绝对路径
      const absPath = plusApi.io.convertLocalFileSystemURL(path)
      const file = new File(absPath)
      const parent = file.getParentFile()
      if (parent && !parent.exists()) parent.mkdirs()
      const javaBytes = Base64.decode(base64, Base64.DEFAULT)
      const fos = new FileOutputStream(absPath)
      fos.write(javaBytes)
      fos.close()
      resolve(path)
    }
    catch (e) {
      reject(new Error(`音频临时文件写入失败: ${(e as Error).message || e}`))
    }
  })
}

/** iOS / bridge 失败降级：plus.io FileWriter + Blob（onwrite 有 race，带 10s 超时暴露失败）。 */
function writeViaPlusIo(plusApi: any, path: string, bytes: Uint8Array): Promise<string> {
  return new Promise((resolve, reject) => {
    let settled = false
    const done = (err?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (err) reject(err)
      else resolve(path)
    }
    const timer = setTimeout(() => done(new Error(`音频临时文件写入超时: ${path}`)), 10_000)
    const parent = path.replace(/\/[^/]+$/, '')
    const name = path.split('/').pop() || 'tts.mp3'
    plusApi.io.resolveLocalFileSystemURL(
      parent,
      (dir: any) => dir.getFile(
        name,
        { create: true, exclusive: false },
        (fileEntry: any) => fileEntry.createWriter(
          (writer: any) => {
            writer.onwrite = () => done()
            writer.onerror = (e: any) => done(new Error(`音频临时文件写入失败: ${e?.message || e}`))
            writer.write(new Blob([bytes], { type: 'audio/mpeg' }))
          },
          (err: any) => done(new Error(`createWriter 失败: ${err?.message || err}`)),
        ),
        (err: any) => done(new Error(`getFile 失败: ${err?.message || err}`)),
      ),
      (err: any) => done(new Error(`resolveLocalFileSystemURL 失败: ${err?.message || err}`)),
    )
  })
}

/** 删临时音频文件（fire-and-forget；不存在/失败静默）。 */
function removeTempFile(path: string): void {
  const plusApi = (globalThis as unknown as { plus?: any }).plus
  try {
    plusApi?.io?.resolveLocalFileSystemURL?.(
      path,
      (entry: any) => { try { entry.remove(() => {}, () => {}) } catch { /* noop */ } },
      () => { /* 不存在也 ok */ },
    )
  }
  catch { /* noop */ }
}

/** _doc/ 逻辑路径 → innerAudioContext 可播的 src（file:// 绝对路径）。 */
function toLocalAudioSrc(path: string): string {
  const plusApi = (globalThis as unknown as { plus?: any }).plus
  try {
    const abs = plusApi?.io?.convertLocalFileSystemURL?.(path)
    if (abs) return abs.startsWith('file://') ? abs : `file://${abs}`
  }
  catch { /* noop */ }
  return path
}

/** Uint8Array → Base64（不依赖 btoa，APP 逻辑层无 btoa；novel-export.ts 同款实现）。 */
function bytesToBase64(bytes: Uint8Array): string {
  const CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!
    const b1 = bytes[i + 1]
    const b2 = bytes[i + 2]
    out += CHARS[b0 >> 2]
    out += CHARS[((b0 & 0x03) << 4) | ((b1 ?? 0) >> 4)]
    out += b1 === undefined ? '=' : CHARS[((b1 & 0x0f) << 2) | ((b2 ?? 0) >> 6)]
    out += b2 === undefined ? '=' : CHARS[b2 & 0x3f]
  }
  return out
}
