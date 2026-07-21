/**
 * plus.io 沙盒文件 IO helpers —— 仅 APP-PLUS 端有效。
 *
 * 非 APP 端:H5/小程序走 noop,所有 IO 函数 resolve 而不报错(同构代码不挂)。
 * 真实 IO 失败会 reject,带原始错误消息;幂等操作(remove)静默忽略错误。
 *
 * 视频缓存模块专属:其他模块若需要请迁移到 src/utils/plus-io.ts。
 */

// #ifdef APP-PLUS
declare const plus: any
// #endif

/** 默认 IO 超时。PLUS runtime 的 FileWriter onwrite / getDirectory 有时静默 hang
 *  (同 [[APP m3u8 Custom pLoader Fix]] 提到的 race condition),不带 timeout 会让
 *  `useVideoCache.download` 永远 await 不返回 → 缓存 entry 一直卡在 'downloading'。
 *  默认 5s/10s,失败 reject 暴露真实错误,调用方把它翻成 'partial' 状态。 */
const DEFAULT_WRITE_TIMEOUT_MS = 5000
const DEFAULT_MKDIR_TIMEOUT_MS = 10000

/** 确保目录存在(递归创建)。已存在则 resolve。 */
export function ensureDir(path: string, timeoutMs = DEFAULT_MKDIR_TIMEOUT_MS): Promise<void> {
  // #ifdef APP-PLUS
  return new Promise((resolve, reject) => {
    const done = (err?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (err) reject(err)
      else resolve()
    }
    let settled = false
    const timer = setTimeout(() => done(new Error(`ensureDir ${path} timeout after ${timeoutMs}ms`)), timeoutMs)
    plus.io.resolveLocalFileSystemURL(
      path,
      () => done(),
      () => {
        plus.io.resolveLocalFileSystemURL(
          '_doc/',
          (root: any) => {
            const segs = path.replace(/^_doc\//, '').split('/')
            let cur = root
            const next = (i: number) => {
              if (i >= segs.length) return done()
              cur.getDirectory(
                segs[i],
                { create: true, exclusive: false },
                (dir: any) => { cur = dir; next(i + 1) },
                (err: any) => done(new Error(`mkdir ${segs[i]} failed: ${err.message || err}`)),
              )
            }
            next(0)
          },
          (err: any) => done(new Error(`resolve _doc failed: ${err.message || err}`)),
        )
      },
    )
  })
  // #endif
  return Promise.resolve()
}

/** 写入文本文件。覆盖已有文件。 */
export function writeTextFile(path: string, content: string, timeoutMs = DEFAULT_WRITE_TIMEOUT_MS): Promise<void> {
  // #ifdef APP-PLUS
  return new Promise((resolve, reject) => {
    const done = (err?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (err) reject(err)
      else resolve()
    }
    let settled = false
    const timer = setTimeout(() => done(new Error(`writeTextFile ${path} timeout after ${timeoutMs}ms`)), timeoutMs)
    plus.io.resolveLocalFileSystemURL(
      path,
      (entry: any) => {
        entry.createWriter(
          (writer: any) => {
            writer.onwrite = () => done()
            writer.onerror = (e: any) => done(new Error(`write ${path} failed: ${e}`))
            writer.write(new Blob([content], { type: 'text/plain' }))
          },
          (err: any) => done(new Error(`createWriter failed: ${err.message || err}`)),
        )
      },
      (err: any) => done(new Error(`resolveLocalFileSystemURL ${path} failed: ${err.message || err}`)),
    )
  })
  // #endif
  return Promise.resolve()
}

/**
 * 递归删除目录(及其下所有文件)。Fire-and-forget(返回 void)。
 *
 * 不存在或失败 → 仅 console.warn,不抛错。删除缓存是幂等操作,
 * 调用方不需要为"目录本来就不存在"写额外处理。
 */
export function removeDirRecursively(path: string): void {
  // #ifdef APP-PLUS
  plus.io.resolveLocalFileSystemURL(
    path,
    (entry: any) => {
      entry.removeRecursively(
        () => { /* ok */ },
        (err: any) => console.warn(`[video-cache] remove ${path} failed:`, err.message || err),
      )
    },
    () => { /* 不存在也 ok */ },
  )
  // #endif
}