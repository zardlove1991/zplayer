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
declare const uni: any
// #endif

/** 默认 IO 超时。PLUS runtime 的 FileWriter onwrite / getDirectory 有时静默 hang
 *  (同 [[APP m3u8 Custom pLoader Fix]] 提到的 race condition),不带 timeout 会让
 *  `useVideoCache.download` 永远 await 不返回 → 缓存 entry 一直卡在 'downloading'。
 *  默认 5s/10s,失败 reject 暴露真实错误,调用方把它翻成 'partial' 状态。 */
const DEFAULT_WRITE_TIMEOUT_MS = 5000
const DEFAULT_MKDIR_TIMEOUT_MS = 10000

// #ifdef APP-PLUS
/**
 * 把逻辑路径拆成 { baseUrl, segs }，供逐段建目录用。
 * - 绝对公共路径 `/storage/emulated/0/xxx`：以 `file:///storage/emulated/0/` 为已存在根。
 * - `_doc/xxx` 沙盒路径：以 `_doc/` 为根。
 */
function resolveBaseAndSegs(path: string): { baseUrl: string; segs: string[] } {
  if (path.charAt(0) === '/') {
    const ROOT = '/storage/emulated/0/'
    const rel = path.startsWith(ROOT) ? path.slice(ROOT.length) : path.replace(/^\/+/, '')
    return { baseUrl: `file://${ROOT}`, segs: rel.split('/').filter(Boolean) }
  }
  return { baseUrl: '_doc/', segs: path.replace(/^_doc\//, '').split('/').filter(Boolean) }
}
// #endif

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
        const { baseUrl, segs } = resolveBaseAndSegs(path)
        plus.io.resolveLocalFileSystemURL(
          baseUrl,
          (root: any) => {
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
          (err: any) => done(new Error(`resolve base ${baseUrl} failed: ${err.message || err}`)),
        )
      },
    )
  })
  // #endif
  return Promise.resolve()
}

/**
 * 写入文本文件。覆盖已有文件。
 *
 * plus.io 的 FileWriter.onwrite 在 APP webview 有 race condition（见
 * [[app-m3u8-ploader-7-bugs]]），实测即使写 _doc 私有目录也会 5s 超时静默不回调
 * ——曾经以为"私有目录可靠"是错的。段下载能落盘是因为走 uni.downloadFile +
 * Entry.moveTo（文件系统 rename，不经过 FileWriter.write 内容写入）。
 * uni.getFileSystemManager 也不行 —— writeFile/writeFileSync 在 App 端官方不支持。
 *
 * 最终方案：Android 上直接用 plus.android bridge 调 java.io.FileOutputStream +
 * OutputStreamWriter（项目 source-edit 页已用同款 bridge 读文件，验证可靠），同步写、
 * 无回调链，完全绕开 plus.io FileWriter 与 uni FSM。iOS / Java bridge 失败时降级 plus.io。
 */
export function writeTextFile(path: string, content: string, timeoutMs = DEFAULT_WRITE_TIMEOUT_MS): Promise<void> {
  // #ifdef APP-PLUS
  if (plus.os && plus.os.name === 'Android') {
    return writeTextViaAndroidIO(path, content).catch((javaErr) => {
      console.warn(`[cache-fs] Android Java IO 失败，降级 plus.io FileWriter: ${javaErr.message}`)
      return writeTextViaPlusIO(path, content, timeoutMs)
    })
  }
  return writeTextViaPlusIO(path, content, timeoutMs)
  // #endif
  return Promise.resolve()
}

// #ifdef APP-PLUS
/** 直接用 FileWriter 写（仅 _doc 等私有沙盒路径可靠）。
 *  新文件必须经「父目录 getFile(create)」创建——resolveLocalFileSystemURL 对不存在的文件报"路径不存在"。 */
function writeTextDirect(path: string, content: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false
    const done = (err?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (err) reject(err)
      else resolve()
    }
    const timer = setTimeout(() => done(new Error(`writeTextFile ${path} timeout after ${timeoutMs}ms`)), timeoutMs)
    const parent = path.replace(/\/[^/]+$/, '')
    const name = path.split('/').pop() || ''
    plus.io.resolveLocalFileSystemURL(
      parent,
      (dir: any) => dir.getFile(
        name,
        { create: true, exclusive: false },
        (fileEntry: any) => fileEntry.createWriter(
          (writer: any) => {
            writer.onwrite = () => done()
            writer.onerror = (e: any) => done(new Error(`write ${path} failed: ${e}`))
            writer.write(new Blob([content], { type: 'text/plain' }))
          },
          (err: any) => done(new Error(`createWriter failed: ${err.message || err}`)),
        ),
        (err: any) => done(new Error(`getFile ${name} failed: ${err.message || err}`)),
      ),
      (err: any) => done(new Error(`resolveLocalFileSystemURL ${parent} failed: ${err.message || err}`)),
    )
  })
}

/** 公共绝对路径：写临时 _doc 文件 → moveTo 到目标目录。moveTo 已被切片下载验证可靠。 */
function writeTextViaTempMove(destPath: string, content: string, timeoutMs: number): Promise<void> {
  const name = destPath.split('/').pop() || 'file'
  const destParent = destPath.replace(/\/[^/]+$/, '')
  // 临时文件名带毫秒时间戳避免并发集之间冲突。
  const tmpPath = `_doc/.zcache_tmp_${Date.now()}_${name}`
  return writeTextDirect(tmpPath, content, timeoutMs).then(() => new Promise<void>((resolve, reject) => {
    let settled = false
    const done = (err?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (err) reject(err)
      else resolve()
    }
    const timer = setTimeout(() => done(new Error(`moveTo ${destPath} timeout after ${timeoutMs}ms`)), timeoutMs)
    plus.io.resolveLocalFileSystemURL(
      tmpPath,
      (fileEntry: any) => {
        // destParent 用裸绝对路径（与 queue.ts 切片 moveTo 一致，已验证可解析）。
        plus.io.resolveLocalFileSystemURL(
          destParent,
          (destDir: any) => fileEntry.moveTo(
            destDir,
            name,
            () => done(),
            (err: any) => done(new Error(`moveTo ${name} failed: ${err.message || err}`)),
          ),
          (err: any) => done(new Error(`resolve dest dir ${destParent} failed: ${err.message || err}`)),
        )
      },
      (err: any) => done(new Error(`resolve tmp ${tmpPath} failed: ${err.message || err}`)),
    )
  }))
}

/**
 * 用 plus.android bridge 调 java.io.FileOutputStream + OutputStreamWriter 写文件。
 * 直接走 Java IO，同步、无回调链，绕开 plus.io FileWriter.onwrite race condition
 * 和 App 端不可用的 uni.getFileSystemManager。source-edit 页已用同款 bridge 读文件。
 *
 * FileOutputStream(path) 默认覆盖写；OutputStreamWriter 指定 UTF-8 编码。
 * 父目录幂等创建（download 已 ensureDir，这里兜底）。
 */
function writeTextViaAndroidIO(path: string, content: string): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      const File = plus.android.importClass('java.io.File')
      const FileOutputStream = plus.android.importClass('java.io.FileOutputStream')
      const OutputStreamWriter = plus.android.importClass('java.io.OutputStreamWriter')
      const file = new File(path)
      const parent = file.getParentFile()
      if (parent && !parent.exists()) parent.mkdirs()
      // OutputStreamWriter.close() 会 flush 并关闭底层 FileOutputStream，无需单独 fos.close()
      const writer = new OutputStreamWriter(new FileOutputStream(path), 'UTF-8')
      writer.write(content)
      writer.close()
      console.log(`[cache-fs] AndroidIO write ok: ${path} (${content.length} chars)`)
      resolve()
    }
    catch (e) {
      reject(new Error(`AndroidIO ${(e as Error).message || e}`))
    }
  })
}

/** 降级：plus.io FileWriter（onwrite race condition，仅 iOS / Java bridge 失败时兜底）。 */
function writeTextViaPlusIO(path: string, content: string, timeoutMs: number): Promise<void> {
  if (path.charAt(0) === '/') return writeTextViaTempMove(path, content, timeoutMs)
  return writeTextDirect(path, content, timeoutMs)
}
// #endif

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