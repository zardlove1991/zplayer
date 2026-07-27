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
  console.log(`[cache-fs] ensureDir 入口: ${path}`)
  return new Promise((resolve, reject) => {
    const done = (err?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (err) {
        console.warn(`[cache-fs] ensureDir 失败: ${path} → ${err.message}`)
        reject(err)
      }
      else {
        resolve()
      }
    }
    let settled = false
    const timer = setTimeout(() => done(new Error(`ensureDir ${path} timeout after ${timeoutMs}ms`)), timeoutMs)
    plus.io.resolveLocalFileSystemURL(
      path,
      () => done(),
      () => {
        const { baseUrl, segs } = resolveBaseAndSegs(path)
        console.log(`[cache-fs] ensureDir 整路径不存在,逐段建: baseUrl=${baseUrl} segs=[${segs.join(', ')}]`)
        plus.io.resolveLocalFileSystemURL(
          baseUrl,
          (root: any) => {
            let cur = root
            const next = (i: number) => {
              if (i >= segs.length) {
                console.log(`[cache-fs] ensureDir 完成: ${path}`)
                return done()
              }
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
    let absPath: string | undefined
    try {
      const File = plus.android.importClass('java.io.File')
      const FileOutputStream = plus.android.importClass('java.io.FileOutputStream')
      const OutputStreamWriter = plus.android.importClass('java.io.OutputStreamWriter')
      // java.io.File 不识别 dcloud 别名（_doc/ 等），必须先用 convertLocalFileSystemURL
      // 转成绝对路径。否则 new File('_doc/...') 会落到 java 工作目录（通常 /），写不进沙盒。
      absPath = plus.io.convertLocalFileSystemURL(path)
      console.log(`[cache-fs] AndroidIO 路径转换: ${path} → ${absPath}`)
      const file = new File(absPath)
      const parent = file.getParentFile()
      if (parent && !parent.exists()) parent.mkdirs()
      // OutputStreamWriter.close() 会 flush 并关闭底层 FileOutputStream，无需单独 fos.close()
      const writer = new OutputStreamWriter(new FileOutputStream(absPath), 'UTF-8')
      writer.write(content)
      writer.close()
      console.log(`[cache-fs] AndroidIO write ok: ${absPath} (${content.length} chars)`)
      resolve()
    }
    catch (e) {
      const msg = (e as Error).message || String(e)
      console.warn(`[cache-fs] AndroidIO 写失败: path=${path} absPath=${absPath ?? '(未转换)'} err=${msg}`)
      reject(new Error(`AndroidIO ${msg}`))
    }
  })
}

/** 降级：plus.io FileWriter（onwrite race condition，仅 iOS / Java bridge 失败时兜底）。 */
function writeTextViaPlusIO(path: string, content: string, timeoutMs: number): Promise<void> {
  console.warn(`[cache-fs] 降级 plus.io FileWriter（Android Java bridge 失败）: ${path}`)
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

/**
 * 下载远程 URL 到指定路径（二进制）。用 uni.downloadFile + tempFilePath → moveTo。
 *
 * 与 m3u8 segment 下载同链路（queue.ts 已用 uni.downloadFile + Entry.moveTo），
 * 经验证在 Android 公共路径下可靠。失败 → reject；调用方 try/catch 兜底。
 */
export function downloadBinary(url: string, destPath: string, timeoutMs = 15000): Promise<void> {
  // #ifdef APP-PLUS
  return new Promise((resolve, reject) => {
    let settled = false
    const done = (err?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (err) reject(err)
      else resolve()
    }
    const timer = setTimeout(() => done(new Error(`downloadBinary ${url} timeout after ${timeoutMs}ms`)), timeoutMs)

    const dl = uni.downloadFile({
      url,
      success: (res: any) => {
        if (res.statusCode !== 200) {
          done(new Error(`HTTP ${res.statusCode}`))
          return
        }
        const tmpPath = res.tempFilePath as string
        const destParent = destPath.replace(/\/[^/]+$/, '')
        const destName = destPath.split('/').pop() || ''
        plus.io.resolveLocalFileSystemURL(
          tmpPath,
          (tmpEntry: any) => plus.io.resolveLocalFileSystemURL(
            destParent,
            (destDir: any) => tmpEntry.moveTo(
              destDir,
              destName,
              () => done(),
              (err: any) => done(new Error(`moveTo ${destName} failed: ${err.message || err}`)),
            ),
            (err: any) => done(new Error(`resolve dest dir ${destParent} failed: ${err.message || err}`)),
          ),
          (err: any) => done(new Error(`resolve tmp ${tmpPath} failed: ${err.message || err}`)),
        )
      },
      fail: (err: any) => done(new Error(`download ${url} failed: ${err.message || err}`)),
    })
    if (dl && typeof dl.abort === 'function') {
      // 让超时 abort（uni.downloadFile 在某些版本会忽略 setTimeout）
    }
  })
  // #endif
  // #ifndef APP-PLUS
  return Promise.resolve()
  // #endif
}

/** 把逻辑路径转成 file:// URL（给 webview background-image 用）。 */
export function toFileUrl(logicalPath: string): string {
  // #ifdef APP-PLUS
  // #endif
  if (typeof plus !== 'undefined' && plus.io?.convertLocalFileSystemURL) {
    try {
      return plus.io.convertLocalFileSystemURL(logicalPath)
    }
    catch {
      return logicalPath
    }
  }
  return logicalPath
}

// ==================== _meta.json:磁盘 source of truth ====================

/** _meta.json 内容。记录一条缓存的全部身份 + 续下信息。
 *  启动扫盘读 _meta.json → 重建 store.entries,store 持久化只是缓存索引。 */
export interface EpisodeMeta {
  /** schema 版本,未来字段演进时用。当前 = EPISODE_META_SCHEMA_VERSION */
  schemaVersion: number
  // === 身份字段(从 store entry 镜像)===
  siteId: string
  videoId: string
  videoName: string
  epIndex: number
  epName: string
  playFlag: string
  playUrl: string
  /** CMS 源站封面 URL(外网),CacheItem 渲染时优先读本地 _cover.jpg,缺失走这个 */
  pic?: string
  type: 'm3u8' | 'html'
  // === 续下字段 ===
  status: 'downloading' | 'completed' | 'partial' | 'corrupted' | 'failed'
  segmentCount?: number
  downloadedSegments?: number
  totalBytes?: number
  /** m3u8 段 URI 列表(仅 type=m3u8)。续下时跟新 m3u8 对比,不一致全删重下。 */
  segmentUris?: string[]
  // === 时间戳 ===
  startedAt: number
  completedAt?: number
  updatedAt: number
  /** 中断原因(供 UI 文案):'user'=主动取消,'network'=网络中断,null=非中断 */
  interruptReason?: 'user' | 'network' | null
  error?: string
}

/** 读单个 episode 目录的 _meta.json。返回 null = 不存在或解析失败。 */
export async function readEpisodeMeta(metaPath: string): Promise<EpisodeMeta | null> {
  // #ifdef APP-PLUS
  return new Promise((resolve) => {
    plus.io.resolveLocalFileSystemURL(
      metaPath,
      (entry: any) => entry.file(
        (file: any) => {
          const reader = new plus.io.FileReader()
          reader.onloadend = (e: any) => {
            try {
              resolve(JSON.parse(e.target.result))
            }
            catch {
              resolve(null)
            }
          }
          reader.onerror = () => resolve(null)
          reader.readAsText(file, 'utf-8')
        },
        () => resolve(null),
      ),
      () => resolve(null),
    )
  })
  // #endif
  // #ifndef APP-PLUS
  return Promise.resolve(null)
  // #endif
}

/** 写 _meta.json。用 writeTextFile(Android Java IO 直写,已验证可靠)。 */
export async function writeEpisodeMeta(metaPath: string, meta: EpisodeMeta): Promise<void> {
  meta.updatedAt = Date.now()
  await writeTextFile(metaPath, JSON.stringify(meta)).catch((e) => {
    console.warn(`[cache-meta] writeEpisodeMeta 失败: ${(e as Error).message}`)
  })
}

/**
 * 扫盘:遍历 cacheRoot 下所有 episode 目录的 _meta.json,返回成功解析的 meta 列表。
 *
 * 目录结构:cacheRoot/<剧名 (hash)>/EP##-集名/_meta.json
 * 扫描策略:读 cacheRoot → 每个剧目录 → 每个 EP 目录 → 找 _meta.json。
 * plus.io DirectoryReader.readEntries 一次只返回一批,必须循环读到空数组。
 */
export async function scanAllEpisodeMetas(cacheRootPath: string): Promise<EpisodeMeta[]> {
  // #ifdef APP-PLUS
  console.log(`[cache-fs] 扫盘入口: cacheRoot=${cacheRootPath}`)
  const readDir = (dirPath: string): Promise<any[]> =>
    new Promise((resolve) => {
      plus.io.resolveLocalFileSystemURL(
        dirPath,
        (dirEntry: any) => {
          const reader = dirEntry.createReader()
          const all: any[] = []
          const readBatch = () => {
            reader.readEntries(
              (entries: any[]) => {
                if (!entries.length) return resolve(all)
                all.push(...entries)
                readBatch()
              },
              () => resolve(all),
            )
          }
          readBatch()
        },
        (err: any) => {
          console.warn(`[cache-fs] 扫盘 readDir 失败: ${dirPath} err=${err?.message || err}`)
          resolve([])
        },
      )
    })

  const showDirs = await readDir(cacheRootPath)
  console.log(`[cache-fs] 扫盘: cacheRoot 下 ${showDirs.length} 个条目`)
  const result: EpisodeMeta[] = []
  for (const showDir of showDirs) {
    if (!showDir.isDirectory) continue
    const epDirs = await readDir(showDir.fullPath)
    console.log(`[cache-fs] 扫盘: 剧 ${showDir.name} 下 ${epDirs.length} 个条目`)
    for (const epDir of epDirs) {
      if (!epDir.isDirectory) continue
      // EP 目录下找 _meta.json
      const metaEntry = (await readDir(epDir.fullPath)).find(
        (e: any) => e.isFile && e.name === '_meta.json',
      )
      if (!metaEntry) {
        console.warn(`[cache-fs] 扫盘: ${epDir.fullPath} 下未找到 _meta.json（跳过）`)
        continue
      }
      const meta = await readEpisodeMeta(metaEntry.fullPath)
      if (meta) {
        // 附带 episodeDir 供重建时算路径
        ;(meta as any)._episodeDir = epDir.fullPath
        result.push(meta)
      }
      else {
        console.warn(`[cache-fs] 扫盘: ${metaEntry.fullPath} 解析失败（跳过）`)
      }
    }
  }
  console.log(`[cache-fs] 扫盘完成: 共 ${result.length} 条有效 _meta.json`)
  return result
  // #endif
  // #ifndef APP-PLUS
  return Promise.resolve([])
  // #endif
}