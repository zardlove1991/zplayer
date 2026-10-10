// 移动端 video-cache 平台 adapter —— C11 commit 2：吸收原 fs/disk/cover/queue 的
// plus.io 实现原样（move-only），机制缝按 shared platform 接口暴露。
// cacheRoot 原值 '_doc/zplayer/下载'（plus.io 沙盒，老用户缓存目录名，数据兼容红线勿改）。
//
// 端侧文件允许 #ifdef 条件编译（shared 零 #ifdef 红线不适用本文件）。结构约定：
// 每个被 platform 对象无条件引用的 impl 函数**在 H5 构建下也必须存在**（#ifdef 只包
// 函数体，H5 走 fallthrough 兜底），仅被 APP 分支调用的内部 helper 才整块 #ifdef。
// vitest 环境下 #ifdef 是惰性注释，两个分支都在，桩上 plus 全局即可测 APP 分支。
//
// 关键 quirk 沉淀（全部有真机实测记录，勿"简化"）：
// - ensureDir/getDirectory：总用 getDirectory({create:true}) 递归走，不依赖
//   resolveLocalFileSystemURL 的存在性语义 —— 某些 5+ runtime 对不存在路径不调
//   failure 而返回最近存在父目录 entry，segments/ 没建好时 moveTo 会把文件移到
//   EP 目录层级 → 缓存视频播不了。
// - downloadBinary：吸收 queue.ts:39-107 已真机验证的 uni.downloadFile + 祖父
//   getDirectory(create:true) + moveTo + getMetadata 模式；token → task Map 供
//   cancelDownload 取消（abort 兜底 reject，防 5+ runtime abort 不触发 fail 回调
//   卡死并发槽）。
// - fileExists：isFile + name 二次校验（原 cover.ts:184-205），quirk 下父目录
//   entry 会被判「不存在」→ 封面正确补齐。
// - listDir：Android 走 java.io.File.list() 同步列目录（plus.io.readEntries 实测
//   2026-07-27 两 bug：空目录永不回调 / 反复返回同一批 entries 死循环）；iOS 降级
//   plus.io.DirectoryReader + seen-tracking + MAX_ITERATIONS 防死循环。

import type { EpisodeMeta, VideoCachePlatform } from '@zplayer/shared/video-cache'

// #ifdef APP-PLUS
declare const plus: any
// #endif
declare const uni: any

/** 默认 IO 超时。PLUS runtime 的 FileWriter onwrite / getDirectory 有时静默 hang
 *  (同 [[APP m3u8 Custom pLoader Fix]] 提到的 race condition),不带 timeout 会让
 *  `download` 永远 await 不返回 → 缓存 entry 一直卡在 'downloading'。
 *  默认 5s/10s,失败 reject 暴露真实错误,调用方把它翻成 'partial' 状态。 */
const DEFAULT_WRITE_TIMEOUT_MS = 5000
const DEFAULT_MKDIR_TIMEOUT_MS = 10000
const DEFAULT_READ_TIMEOUT_MS = 5000
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 30000

// ==================== 仅 APP 分支调用的内部 helper（整块 #ifdef，H5 构建裁掉） ====================

// #ifdef APP-PLUS
/**
 * 把逻辑路径拆成 { baseUrl, segs }，供逐段建目录用。
 * - 绝对公共路径 `/storage/emulated/0/xxx`：以 `file:///storage/emulated/0/` 为已存在根。
 * - `_doc/xxx` 沙盒路径：以 `_doc/` 为根。
 */
function resolveBaseAndSegs(path: string): { baseUrl: string, segs: string[] } {
  if (path.charAt(0) === '/') {
    const ROOT = '/storage/emulated/0/'
    const rel = path.startsWith(ROOT) ? path.slice(ROOT.length) : path.replace(/^\/+/, '')
    return { baseUrl: `file://${ROOT}`, segs: rel.split('/').filter(Boolean) }
  }
  return { baseUrl: '_doc/', segs: path.replace(/^_doc\//, '').split('/').filter(Boolean) }
}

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
        // destParent 用裸绝对路径（与切片 moveTo 一致，已验证可解析）。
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

/**
 * 用 plus.android bridge 调 java.io.BufferedReader 读文件(同步、无回调链)。
 * 与 useCachedVideoPlayer.ts 读 manifest.m3u8 同款 bridge,已验证可靠。
 *
 * 注意: readLine() 会去掉换行符,这里用 \n 重新拼接 —— JSON.parse 对换行空白不敏感,
 * 不影响解析。_meta.json 经 JSON.stringify(meta) 写入是单行,readLine 一次读完。
 */
function readTextViaAndroidIO(path: string): Promise<string | null> {
  return new Promise((resolve) => {
    let absPath: string | undefined
    try {
      const File = plus.android.importClass('java.io.File')
      const FileInputStream = plus.android.importClass('java.io.FileInputStream')
      const InputStreamReader = plus.android.importClass('java.io.InputStreamReader')
      const BufferedReader = plus.android.importClass('java.io.BufferedReader')
      // convertLocalFileSystemURL 只对相对路径(_doc/、_www/ 等)做映射,对已是绝对路径
      // (scanMetas 传进来的 metaEntry.fullPath 形如 /storage/emulated/0/...)
      // 不做处理直接用,避免被错误地再拼一次前缀。
      absPath = path.charAt(0) === '/' ? path : plus.io.convertLocalFileSystemURL(path)
      const file = new File(absPath)
      if (!file.exists()) {
        console.log(`[cache-fs] AndroidIO read 文件不存在: ${absPath}`)
        return resolve(null)
      }
      const reader = new BufferedReader(new InputStreamReader(new FileInputStream(absPath), 'UTF-8'))
      const lines: string[] = []
      let line = reader.readLine()
      while (line !== null) {
        lines.push(String(line))
        line = reader.readLine()
      }
      reader.close()
      const content = lines.join('\n')
      console.log(`[cache-fs] AndroidIO read ok: ${absPath} (${content.length} chars)`)
      resolve(content)
    }
    catch (e) {
      const msg = (e as Error).message || String(e)
      console.warn(`[cache-fs] AndroidIO 读失败: path=${path} absPath=${absPath ?? '(未转换)'} err=${msg}`)
      resolve(null)
    }
  })
}

/** 降级：plus.io FileReader（onloadend race condition，仅 iOS / Java bridge 失败时兜底）。 */
function readTextViaPlusIO(path: string, timeoutMs: number): Promise<string | null> {
  console.warn(`[cache-fs] 降级 plus.io FileReader: ${path}`)
  return new Promise((resolve) => {
    let settled = false
    const done = (v: string | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(v)
    }
    const timer = setTimeout(() => {
      console.warn(`[cache-fs] readTextFile ${path} timeout after ${timeoutMs}ms`)
      done(null)
    }, timeoutMs)
    plus.io.resolveLocalFileSystemURL(
      path,
      (entry: any) => entry.file(
        (file: any) => {
          const reader = new plus.io.FileReader()
          reader.onloadend = (e: any) => done(typeof e.target.result === 'string' ? e.target.result : null)
          reader.onerror = () => done(null)
          reader.readAsText(file, 'utf-8')
        },
        () => done(null),
      ),
      () => done(null),
    )
  })
}

/** 递归删除目录实现(及其下所有文件)。不存在或失败 → 仅 console.warn,不抛错。
 *  仅被 removeDirRecursively 的 APP 分支调用。 */
function removeDirRecursivelyImpl(path: string): void {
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
}

/**
 * Android 同步列目录 —— 用 plus.android bridge 调 java.io.File.list(),无回调链,绕开
 * plus.io.DirectoryReader 的 hang / 死循环 quirk(2026-07-27 实测 readEntries 反复返回
 * 同一批 entries 不返回 [],readBatch 死循环刷屏)。
 *
 * 失败返回 null,调用方降级空列表。绝对路径(以 / 开头)直接用,不走 convertLocalFileSystemURL
 * (后者只对 _doc/ 等相对路径映射,绝对路径可能再拼一次前缀)。
 */
function listDirViaAndroidIO(dirPath: string): Promise<string[] | null> {
  return new Promise((resolve) => {
    try {
      const File = plus.android.importClass('java.io.File')
      const absPath = dirPath.charAt(0) === '/' ? dirPath : plus.io.convertLocalFileSystemURL(dirPath)
      const dir = new File(absPath)
      if (!dir.exists() || !dir.isDirectory()) return resolve([])
      const names = dir.list()
      resolve(names || [])
    }
    catch (e) {
      console.warn(`[cache-fs] listDirViaAndroidIO 失败: ${(e as Error).message}`)
      resolve(null)
    }
  })
}

/** 扫盘内用的 meta 读取（readTextFileImpl + JSON.parse，失败返回 null）。 */
function readEpisodeMetaForScan(metaPath: string): Promise<EpisodeMeta | null> {
  return readTextFileImpl(metaPath).then((content) => {
    if (!content) return null
    try {
      return JSON.parse(content) as EpisodeMeta
    }
    catch (e) {
      console.warn(`[cache-meta] readEpisodeMeta JSON 解析失败: ${(e as Error).message}`)
      return null
    }
  })
}
// #endif

// ==================== platform 对象引用的 impl（每个函数在 H5 构建下也存在） ====================

/**
 * 确保目录存在(递归创建)。已存在则 resolve。
 *
 * 关键: 不依赖 plus.io.resolveLocalFileSystemURL 的"存在性检查"来短路 —— 某些 5+ runtime
 * 版本对**不存在的路径**不调 failure 回调,而是返回"最近的存在的父目录"的 entry。如果用
 * 这种 quirk 判断存在性,ensureDir(`${dir}/segments`) 会以为 segments/ 已存在直接 resolve,
 * 但实际上拿到的是 EP 目录的 entry,segments/ 子目录**根本没被创建**。后续 downloadBinary 的
 * moveTo 同样 quirk 拿到 EP 目录 entry 当 parent,就把 .ts 文件移到了 EP 目录层级
 * (跟 manifest.m3u8 同级),manifest 引用 `segments/00000.ts` 找不到 → 缓存视频播不了。
 *
 * 修复: 总是用 getDirectory({create:true, exclusive:false}) 递归走一遍。getDirectory 对已
 * 存在目录是幂等的(返回现有 entry),对不存在的会创建,完全不依赖 resolveLocalFileSystemURL
 * 的存在性语义,绕开 quirk。
 */
function ensureDirImpl(path: string, timeoutMs = DEFAULT_MKDIR_TIMEOUT_MS): Promise<void> {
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
    const { baseUrl, segs } = resolveBaseAndSegs(path)
    console.log(`[cache-fs] ensureDir 递归建: baseUrl=${baseUrl} segs=[${segs.join(', ')}]`)
    plus.io.resolveLocalFileSystemURL(
      baseUrl,
      (root: any) => {
        let cur = root
        const next = (i: number) => {
          if (i >= segs.length) {
            console.log(`[cache-fs] ensureDir 完成: ${path} (末段 entry.fullPath=${cur?.fullPath})`)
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
function writeTextFileImpl(path: string, content: string, timeoutMs = DEFAULT_WRITE_TIMEOUT_MS): Promise<void> {
  // #ifdef APP-PLUS
  if (plus.os && plus.os.name === 'Android') {
    return writeTextViaAndroidIO(path, content).catch((javaErr: Error) => {
      console.warn(`[cache-fs] Android Java IO 失败，降级 plus.io FileWriter: ${javaErr.message}`)
      return writeTextViaPlusIO(path, content, timeoutMs)
    })
  }
  return writeTextViaPlusIO(path, content, timeoutMs)
  // #endif
  return Promise.resolve()
}

/**
 * 读文本文件。Android 走 Java IO(同 writeTextFile 的对称实现),iOS / bridge 失败降级
 * plus.io FileReader(带 timeout)。
 *
 * 为什么不用纯 plus.io.FileReader: onloadend 在 APP webview 有跟 FileWriter.onwrite 同款
 * race condition(见 [[app-m3u8-ploader-7-bugs]]),实测读 _meta.json 偶发不回调 →
 * downloadM3U8 卡在 readEpisodeMeta → 续下流程死后,下载进度条不更新。Java IO 同步读、
 * 无回调链,完全绕开。H5 端无 plus.io，返回 null 让调用方走"未命中"分支。
 */
function readTextFileImpl(path: string, timeoutMs = DEFAULT_READ_TIMEOUT_MS): Promise<string | null> {
  // #ifdef APP-PLUS
  if (plus.os && plus.os.name === 'Android') {
    return readTextViaAndroidIO(path).catch((javaErr: Error) => {
      console.warn(`[cache-fs] Android Java IO 读失败，降级 plus.io FileReader: ${javaErr.message}`)
      return readTextViaPlusIO(path, timeoutMs)
    })
  }
  return readTextViaPlusIO(path, timeoutMs)
  // #endif
  return Promise.resolve(null)
}

/**
 * 磁盘容量探测（原 disk.ts，move-only）。
 * - Android：原生 android.os.StatFs（准确，能拿 total + available）
 * - iOS / StatFs 失败：回退 plus.io.getMetadata（free 多数设备返回 0，不可靠，仅兜底）
 * - 非 APP（H5 / 小程序）：返回 { 0, 0 }（拿不到）
 */
async function readDiskInfoImpl(): Promise<{ total: number, free: number }> {
  // #ifdef APP-PLUS
  console.log('[cache-disk] readDiskInfo start, plus?', typeof plus !== 'undefined')

  if (typeof plus === 'undefined') return { total: 0, free: 0 }

  // Android：原生 StatFs（比 plus.io.getMetadata 准确，后者 free 常返回 0）
  if (plus.android) {
    console.log('[cache-disk] branch=android StatFs')
    try {
      // importClass 返回的 PlusAndroidClassObject 类型未暴露方法和构造签名（uni-app 5+ 类型生态缺口，
      // 项目 source-edit / live-player / player 也命中同款），断言为 any。
      const StatFs = plus.android.importClass('android.os.StatFs') as any
      const File = plus.android.importClass('java.io.File') as any
      // uni-app 5+ Android bridge: Environment.getExternalStorageDirectory() 返回的是
      // JSBObject 句柄,直接调 .getAbsolutePath() 在部分 Runtime 版本下不被代理
      // (TypeError: ... is not a function)。绕开:用 new File(常量路径字符串) 构造一个
      // 已知的 StatFs 探测点。Android 公共 SD 卡挂载点 /storage/emulated/0
      // (即使用户没插 SD 卡,内置存储也挂在这;部分 ROM 是它的软链)。
      // fs.ts 已验证 5+ bridge 对 java.io.File 的代理可用(见 new File(path).getParentFile())。
      const path = '/storage/emulated/0'
      const file = new File(path)
      console.log('[cache-disk] probe file exists =', file.exists(), 'path =', path)
      const stat = new StatFs(path)
      // StatFs 实例方法在 5+ bridge 下也走点号调用(同 fs.ts 写法)
      const total = stat.getTotalBytes()
      const free = stat.getAvailableBytes()
      console.log('[cache-disk] StatFs total =', total, 'free =', free)
      if (typeof total === 'number' && total > 0) {
        const result = { total, free: typeof free === 'number' && free > 0 ? free : 0 }
        console.log('[cache-disk] ✅ StatFs 返回', result)
        return result
      }
      console.warn('[cache-disk] StatFs total 非正数，走 fallback')
    }
    catch (e: any) {
      console.warn('[cache-disk] ❌ StatFs 失败，回退 getMetadata')
      console.warn('[cache-disk] err.message =', e?.message)
      console.warn('[cache-disk] err.stack =', e?.stack)
      console.warn('[cache-disk] err object =', e)
    }
  }
  else {
    console.log('[cache-disk] branch=non-android (iOS?)')
  }

  // 回退：plus.io.getMetadata（iOS 或 StatFs 失败时）
  if (!plus.io) {
    console.warn('[cache-disk] ❌ plus.io 也不存在，返回 0 0')
    return { total: 0, free: 0 }
  }
  console.log('[cache-disk] fallback to plus.io.getMetadata, _doc/')
  return new Promise((resolve) => {
    plus.io.resolveLocalFileSystemURL(
      '_doc/',
      (entry: any) => {
        console.log('[cache-disk] resolveLocalFileSystemURL ok, entry.fullPath =', entry?.fullPath)
        entry.getMetadata(
          (meta: any) => {
            console.log('[cache-disk] getMetadata meta =', JSON.stringify(meta))
            resolve({
              total: typeof meta?.size === 'number' && meta.size > 0 ? meta.size : 0,
              free: typeof meta?.free === 'number' && meta.free > 0 ? meta.free : 0,
            })
          },
          (err: any) => {
            console.warn('[cache-disk] ❌ getMetadata err =', JSON.stringify(err))
            resolve({ total: 0, free: 0 })
          },
        )
      },
      (err: any) => {
        console.warn('[cache-disk] ❌ resolveLocalFileSystemURL err =', JSON.stringify(err))
        resolve({ total: 0, free: 0 })
      },
    )
  })
  // #endif
  // #ifndef APP-PLUS
  console.log('[cache-disk] 非 APP 平台，直接返回 0 0')
  return { total: 0, free: 0 }
  // #endif
}

/**
 * 列目录条目名（原 composable scanDownloadedSegments 的平台分支吸收，返回名字，
 * 段 index 解析在 shared parseSegmentIndices）。
 *
 * Android 走 java.io.File.list() 同步列目录 —— plus.io.DirectoryReader.readEntries() 在
 * 5+ runtime 上两个 bug(实测 2026-07-27):
 *   1) 空目录 / 不存在路径有时永不回调,timeout 兜底白白等 10s
 *   2) 有时反复返回同一批 entries 不返回 [],readBatch 死循环刷屏
 * java.io.File.list() 同步、无回调链、HTML5 FileSystem API quirk 全部绕开,实测稳。
 * iOS 没 Java bridge,降级 plus.io.DirectoryReader,但加 seen-tracking + MAX_ITERATIONS
 * 防死循环。
 */
function listDirImpl(dirPath: string, timeoutMs = 10000): Promise<string[]> {
  // #ifdef APP-PLUS
  if (plus.os && plus.os.name === 'Android') {
    return listDirViaAndroidIO(dirPath).then(names => names || [])
  }
  // iOS 兜底：plus.io.DirectoryReader + seen-tracking 防 readEntries 死循环
  return new Promise<string[]>((resolve) => {
    let settled = false
    const finish = (v: string[]) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(v)
    }
    const timer = setTimeout(() => {
      console.warn(`[cache-fs] listDir (iOS fallback) ${dirPath} timeout after ${timeoutMs}ms,当作空目录`)
      finish([])
    }, timeoutMs)
    plus.io.resolveLocalFileSystemURL(
      dirPath,
      (segEntry: any) => {
        const reader = segEntry.createReader()
        const all: string[] = []
        const seen = new Set<string>()
        let iterations = 0
        const MAX_ITERATIONS = 100
        const readBatch = () => {
          if (++iterations > MAX_ITERATIONS) {
            console.warn(`[cache-fs] listDir (iOS fallback) 超过 ${MAX_ITERATIONS} 次迭代,终止`)
            return finish(all)
          }
          reader.readEntries(
            (entries: any[]) => {
              let newCount = 0
              for (const e of entries) {
                const name = e.name
                if (!seen.has(name)) {
                  seen.add(name)
                  all.push(name)
                  newCount++
                }
              }
              // plus.io quirk: 同一目录扫完应该返回 [],但实际反复返回同一批 → 用 newCount
              // 检测:这批没新条目就视为扫完。Spec-compliant 路径靠 entries.length === 0 触发。
              if (!entries.length || newCount === 0) {
                console.log(`[cache-fs] listDir (iOS fallback) ${dirPath} 扫到 ${all.length} 个条目 (iter=${iterations})`)
                return finish(all)
              }
              readBatch()
            },
            (err: any) => {
              console.warn(`[cache-fs] listDir (iOS fallback) readEntries err: ${err?.message || err}`)
              finish(all)
            },
          )
        }
        readBatch()
      },
      () => finish([]),
    )
  })
  // #endif
  // #ifndef APP-PLUS
  return Promise.resolve([])
  // #endif
}

// ==================== 二进制下载（原 queue.ts:39-107 quirk-safe 模式吸收） ====================

/**
 * 进行中的下载：token → { abort, reject }。cancelDownload 按 token 取消。
 * abort 必须兜底 reject —— 某些 5+ runtime 下 task.abort() 不触发 fail callback,
 * 下载 Promise 永远挂起 → 队列 active 卡在 MAX_CONCURRENCY,新 enqueue 的 job 永远
 * pending。主动 reject 让队列 runOne 立即响应;重复 reject 无害(Promise 只 settle 一次)。
 */
const pendingDownloads = new Map<string, { abort: () => void, reject: (e: Error) => void }>()

/**
 * 下载远程 URL 到指定路径（二进制）。用 uni.downloadFile + tempFilePath → moveTo，
 * 返回下载字节数（getMetadata）。与切片下载同链路，经验证在 Android 公共路径下可靠。
 *
 * 不直接 resolveLocalFileSystemURL(parentPath) —— 某些 5+ runtime 对不存在的
 * 路径会返回最近的存在父目录的 entry(见 ensureDirImpl 注释)。如果 segments/
 * 子目录没建好,这里会拿到 EP 目录 entry,moveTo 就把文件移到 EP 目录层级(跟
 * manifest.m3u8 同级),manifest 引用 `segments/00000.ts` 找不到 → 缓存播不了。
 * 改成: 先 resolve 祖父目录(EP 目录,必然存在),再 getDirectory(create:true)
 * 拿 segments/ 的 entry —— 不存在就建,存在就拿,语义明确,绕开 quirk。
 */
function downloadBinaryImpl(
  url: string,
  destPath: string,
  timeoutMs = DEFAULT_DOWNLOAD_TIMEOUT_MS,
  token = '',
  _opts?: { keepPart?: boolean },
): Promise<number> {
  // _opts.keepPart 仅 desktop 消费：uni.downloadFile → moveTo 是整下覆盖语义，
  // 无 .part / Range / 追加写概念（plus.android 分块追加属高风险原生桥改造，
  // mobile 已调通链路不动）——忽略即整下重试，不假装续传。
  // #ifdef APP-PLUS
  return new Promise<number>((resolve, reject) => {
    let settled = false
    const done = (err?: Error, bytes?: number) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (token) pendingDownloads.delete(token)
      if (err) reject(err)
      else resolve(bytes || 0)
    }
    const timer = setTimeout(() => {
      // 超时主动 abort（uni.downloadFile 的 timeout 参数在部分 5+ runtime 版本不生效）
      try { task?.abort?.() } catch { /* ignore */ }
      done(new Error(`downloadBinary ${url} timeout after ${timeoutMs}ms`))
    }, timeoutMs)

    const task = uni.downloadFile({
      url,
      timeout: timeoutMs,
      success: (res: any) => {
        if (res.statusCode >= 200 && res.statusCode < 300 && res.tempFilePath) {
          // 移动到目标路径
          plus.io.resolveLocalFileSystemURL(res.tempFilePath, (entry: any) => {
            const parentPath = destPath.replace(/\/[^/]+$/, '')
            const parentName = parentPath.split('/').pop() || ''
            const grandPath = parentPath.replace(/\/[^/]+$/, '')
            const destName = destPath.split('/').pop() || ''
            plus.io.resolveLocalFileSystemURL(
              grandPath,
              (grand: any) => {
                grand.getDirectory(
                  parentName,
                  { create: true, exclusive: false },
                  (parent: any) => {
                    // [诊断] 真机四分支清单依赖此日志核对落位目录（quirk 防护是否生效）
                    console.log(`[cache-queue] moveTo parent.fullPath=${parent?.fullPath} dest=${destName}`)
                    entry.moveTo(
                      parent,
                      destName,
                      (newEntry: any) => {
                        newEntry.getMetadata(
                          (meta: any) => done(undefined, meta.size || 0),
                          (err: any) => done(new Error(`getMetadata failed: ${err.message || err}`)),
                        )
                      },
                      (err: any) => done(new Error(`moveTo failed: ${err.message || err}`)),
                    )
                  },
                  (err: any) => done(new Error(`getDirectory ${parentName} failed: ${err.message || err}`)),
                )
              },
              (err: any) => done(new Error(`resolve grand ${grandPath} failed: ${err.message || err}`)),
            )
          }, (err: any) => done(new Error(`resolveLocalFileSystemURL failed: ${err.message || err}`)))
        }
        else {
          done(new Error(`HTTP ${res.statusCode}`))
        }
      },
      fail: (err: any) => done(new Error(err.errMsg || 'downloadFile failed')),
    })
    // 任务可能被外部取消
    if (task && typeof (task as any).abort === 'function' && token) {
      pendingDownloads.set(token, {
        abort: () => {
          try { (task as any).abort() } catch { /* ignore */ }
        },
        reject: (e: Error) => done(e),
      })
    }
  })
  // #endif
  // 非 APP 端：不支持（视频缓存 download() 的 isSupported 已拦截；音乐下载 H5 端
  // 原行为同为此报错——旧 queue.downloadOnce 非 APP 分支 throw 同文案）
  return Promise.reject(new Error('download not supported in this environment'))
}

function cancelDownloadImpl(token: string): Promise<void> {
  const pending = pendingDownloads.get(token)
  if (pending) {
    pendingDownloads.delete(token)
    pending.abort()
    // 兜底 reject：abort 不触发 fail callback 时让下载 Promise 立即 settle
    pending.reject(new Error('cancelled by abort'))
  }
  return Promise.resolve()
}

/**
 * 扫盘实现(原 fs.ts scanAllEpisodeMetas，move-only)：遍历 rootPath 下所有 episode 目录
 * 的 _meta.json,返回成功解析的 meta 列表。
 *
 * 目录结构:rootPath/<一级目录>/<二级目录>/_meta.json（视频=剧/集，音乐=歌手/歌，小说=书/章，
 * 音乐/小说 store 传各自子根复用同构两层遍历）
 * 扫描策略:读 rootPath → 每个一级目录 → 每个二级目录 → 找 _meta.json。
 * plus.io DirectoryReader.readEntries 一次只返回一批,必须循环读到空数组。
 */
async function scanMetasImpl(rootPath: string): Promise<EpisodeMeta[]> {
  // #ifdef APP-PLUS
  console.log(`[cache-fs] 扫盘入口: rootPath=${rootPath}`)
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

  const showDirs = await readDir(rootPath)
  console.log(`[cache-fs] 扫盘: rootPath 下 ${showDirs.length} 个条目`)
  const result: EpisodeMeta[] = []
  for (const showDir of showDirs) {
    if (!showDir.isDirectory) continue
    const epDirs = await readDir(showDir.fullPath)
    console.log(`[cache-fs] 扫盘: 一级目录 ${showDir.name} 下 ${epDirs.length} 个条目`)
    for (const epDir of epDirs) {
      if (!epDir.isDirectory) continue
      // 二级目录下找 _meta.json
      const metaEntry = (await readDir(epDir.fullPath)).find(
        (e: any) => e.isFile && e.name === '_meta.json',
      )
      if (!metaEntry) {
        console.warn(`[cache-fs] 扫盘: ${epDir.fullPath} 下未找到 _meta.json（跳过）`)
        continue
      }
      const meta = await readEpisodeMetaForScan(metaEntry.fullPath)
      if (meta) {
        // 附带 episodeDir 供重建时算路径（move-only 保留）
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

// ==================== 端侧辅助（不进 shared 缝） ====================

/** 运行时判定 plus.io 是否可用(APP 运行时才有)。H5/小程序构建下 APP 分支被裁掉,
 *  调用点靠本函数短路(vitest 无条件编译,plus 由测试桩提供,走 APP 分支)。 */
function hasPlusIo(): boolean {
  // #ifdef APP-PLUS
  return typeof plus !== 'undefined' && !!plus?.io?.resolveLocalFileSystemURL
  // #endif
  return false
}

/**
 * 检查文件是否存在（原 cover.ts:184-205 吸收，isFile + name 二次校验）。
 *
 * ⚠️ 不能仅靠 failure 回调判断"不存在" —— 某些 5+ runtime 对不存在的路径不调 failure,
 * 而是返回"最近的存在的父目录" entry(见 ensureDirImpl 注释的 quirk)。必须二次验证:
 * entry.isFile === true 且 entry.name === 期望文件名,才算目标文件存在。
 * （封面落位四分支真机清单的「封面落位」分支依赖此防护。）
 */
function fileExistsImpl(destPath: string): Promise<boolean> {
  if (!hasPlusIo()) {
    return Promise.resolve(false)
  }
  return new Promise<boolean>((resolve) => {
    const expectedName = destPath.split('/').pop() || ''
    plus.io.resolveLocalFileSystemURL(
      destPath,
      (entry: any) => {
        const isFile = entry?.isFile === true
        const nameMatches = entry?.name === expectedName
        const exists = isFile && nameMatches
        console.log(`[cache-cover] checkShowCoverExists ${destPath} → resolve success: isFile=${isFile} name="${entry?.name}" expected="${expectedName}" → exists=${exists}`)
        resolve(exists)
      },
      (err: any) => {
        console.log(`[cache-cover] checkShowCoverExists ${destPath} → resolve failure: ${err?.message || err}`)
        resolve(false)
      },
    )
  })
}

/** 获取文件大小（字节）。文件不存在或失败返回 0（不抛错）。
 *  端侧辅助（desktop 无对应实现，不进 shared 缝）：music-download 写 meta.bytes 用。 */
export function getFileSize(path: string): Promise<number> {
  return new Promise((resolve) => {
    // #ifdef APP-PLUS
    if (typeof plus === 'undefined' || !plus.io?.resolveLocalFileSystemURL) {
      resolve(0)
      return
    }
    plus.io.resolveLocalFileSystemURL(
      path,
      (entry: any) => {
        if (!entry?.file) {
          resolve(0)
          return
        }
        entry.file(
          (file: any) => resolve(file?.size || 0),
          () => resolve(0),
        )
      },
      () => resolve(0),
    )
    // #endif
    resolve(0)
  })
}

/** 把逻辑路径转成 file:// URL（给 webview background-image 用）。端侧辅助（desktop 的
 *  toFileUrl 是 zplayer-cache:// 协议，语义不同，不进 shared 缝）。
 *
 * 兜底:某些 5+ runtime 版本 convertLocalFileSystemURL 返回值不带 file:// 前缀
 * (返回裸绝对路径 /storage/... 或原始 _doc/... 相对路径),这种值直接喂给
 * CSS url() webview 不识别为本地文件 → 背景空白。统一补上 file:// 前缀。 */
export function toFileUrl(logicalPath: string): string {
  // #ifdef APP-PLUS
  if (typeof plus !== 'undefined' && plus.io?.convertLocalFileSystemURL) {
    try {
      const converted = plus.io.convertLocalFileSystemURL(logicalPath)
      if (!converted) return `file://${logicalPath}`
      if (converted.startsWith('file://')) return converted
      return `file://${converted}`
    }
    catch {
      return `file://${logicalPath}`
    }
  }
  // #endif
  return `file://${logicalPath}`
}

// ==================== 平台对象组装 ====================

/** uni.getNetworkType 的 Promise 封装（原 network.ts，move-only）。
 *  失败兜底 'unknown'（保守，让 scope A/B 按移动网络处理）。 */
async function getCurrentNetworkTypeImpl(): Promise<string> {
  return new Promise((resolve) => {
    uni.getNetworkType({
      success: (res: { networkType: string }) => resolve(res.networkType || 'unknown'),
      fail: () => resolve('unknown'),
    })
  })
}

/** HEAD 探测 Content-Type（原 probe.ts，move-only）。仅 APP-PLUS 端能真正发起 HEAD
 *  （H5/小程序无 plus.net），非 APP 端返回 undefined 让 detectCacheType 走 unsupported。 */
async function headContentTypeImpl(url: string): Promise<string | undefined> {
  // #ifdef APP-PLUS
  return new Promise<string | undefined>((resolve) => {
    const xhr = new plus.net.XMLHttpRequest()
    xhr.open('HEAD', url, true)
    xhr.onreadystatechange = () => {
      if (xhr.readyState === 4) {
        resolve(xhr.getResponseHeader('Content-Type') || undefined)
      }
    }
    xhr.onerror = () => resolve(undefined)
    xhr.send()
  })
  // #endif
  return undefined
}

/** 文本抓取（uni.request 的 Promise 封装，原 composable fetchPlayText/downloadHtml 底座）。 */
async function fetchTextImpl(url: string): Promise<{ statusCode: number, data: unknown }> {
  return new Promise((resolve, reject) => {
    uni.request({ url, success: resolve, fail: reject })
  })
}

export const videoCachePlatform: VideoCachePlatform = {
  fsIo: {
    cacheRoot: () => '_doc/zplayer/下载',
    readDiskInfo: () => readDiskInfoImpl(),
    ensureDir: (path, timeoutMs) => ensureDirImpl(path, timeoutMs),
    writeTextFile: (path, content, timeoutMs) => writeTextFileImpl(path, content, timeoutMs),
    readTextFile: path => readTextFileImpl(path),
    fileExists: path => fileExistsImpl(path),
    listDir: path => listDirImpl(path),
    // fire-and-forget 语义保留：立即 resolve，删除在后台进行（原 removeDirRecursively 为 void）
    removeDirRecursively: (path) => {
      // #ifdef APP-PLUS
      removeDirRecursivelyImpl(path)
      // #endif
      return Promise.resolve()
    },
    downloadBinary: (url, destPath, timeoutMs, token, opts) => downloadBinaryImpl(url, destPath, timeoutMs, token, opts),
    cancelDownload: token => cancelDownloadImpl(token),
    scanMetas: rootPath => scanMetasImpl(rootPath),
  },
  httpIo: {
    fetchText: url => fetchTextImpl(url),
    headContentType: url => headContentTypeImpl(url),
  },
  networkIo: {
    getCurrentNetworkType: () => getCurrentNetworkTypeImpl(),
  },
  // scope A 流量保护确认弹窗（原 composable ensureWifiConfirmed 的 uni.showModal 分支随收编）
  ui: {
    confirmMeteredDownload: (): Promise<boolean> =>
      new Promise((resolve) => {
        uni.showModal({
          title: '当前使用移动网络',
          content: '下载将消耗较多流量,是否继续?',
          confirmText: '继续下载',
          cancelText: '取消',
          success: (res: { confirm?: boolean }) => resolve(!!res.confirm),
          fail: () => resolve(false),
        })
      }),
  },
  isSupported: () => {
    // #ifdef APP-PLUS
    return true
    // #endif
    return false
  },
  // v1 旧缓存根（ponytail: 删净后即恒 no-op；几个版本后可整体移除）
  legacyCacheDirs: () => ['_doc/zplayer-cache-video'],
}
