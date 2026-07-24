/**
 * 视频缓存入口 composable —— 给详情页/播放页/缓存页面使用。
 *
 * 责任:
 * - 启动下载(判定类型 → 创建目录 → 派发任务 → 写清单/索引)
 * - 查询状态
 * - 删除单集
 * - 取消下载中
 *
 * 文件 IO 与集级下载协调已抽出:
 * - 文件操作: src/utils/cache-video/fs.ts
 * - 集级 race condition 处理: src/utils/cache-video/enqueue.ts
 *
 * 不直接触碰 plus.io 文件系统(除通过 queue 移动文件)。
 */

import { useVideoCacheStore } from '@/stores/video-cache'
import {
  detectCacheType,
  parseM3U8,
  rewriteM3U8,
  episodeDir,
  m3u8LocalManifestPath,
  m3u8SegmentPath,
  htmlLocalIndexPath,
  htmlAssetPath,
  assetHashForUrl,
  resolveAssetRelativePath,
  extractResourceRefs,
  rewriteHtmlRefs,
  downloadQueue,
  enqueueEpisode,
  ensureDir,
  writeTextFile,
  removeDirRecursively,
  cacheRoot,
} from '@/utils/cache-video'

// #ifdef APP-PLUS
declare const plus: any
declare const uni: any
// #endif

type DownloadInput = {
  siteId: string
  videoId: string
  videoName: string
  epIndex: number
  epName: string
  epKey: string
  playFlag: string
  playUrl: string
}

export function useVideoCache() {
  const store = useVideoCacheStore()

  function isSupported(): boolean {
    // #ifdef APP-PLUS
    return true
    // #endif
    return false
  }

  /**
   * 申请写公共存储权限（Android）。缓存根现在落在 `/storage/emulated/0/zplayer/下载`，
   * 需 WRITE_EXTERNAL_STORAGE + 传统存储模式（targetSdk≤29 默认开启）。
   * 已授权直接过；iOS / 非 Android 无需权限直接放行。
   */
  async function ensureStoragePermission(): Promise<boolean> {
    // #ifdef APP-PLUS
    if (plus.os.name !== 'Android') return true
    return new Promise<boolean>((resolve) => {
      plus.android.requestPermissions(
        ['android.permission.WRITE_EXTERNAL_STORAGE'],
        (e: any) => resolve((e.granted?.length ?? 0) > 0),
        () => resolve(false),
      )
    })
    // #endif
    // #ifndef APP-PLUS
    return true
    // #endif
  }

  async function download(input: DownloadInput): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (!isSupported()) return { ok: false, reason: '当前平台不支持视频缓存' }

    // 公共存储目录需先拿到写权限，否则 ensureDir 会失败。
    if (!(await ensureStoragePermission())) return { ok: false, reason: '未授予存储权限，无法缓存到手机目录' }

    // 磁盘严重不足时直接拒绝（阈值由 store.diskCriticalBytes 控制）。
    const diskBlock = await store.checkDiskBeforeDownload()
    if (diskBlock) return { ok: false, reason: diskBlock }

    const existing = store.lookup(input.siteId, input.videoId, input.epKey)
    if (existing && (existing.status === 'downloading' || existing.status === 'completed')) {
      return { ok: false, reason: '已在缓存中' }
    }

    const detected = await detectCacheType(input.playUrl)
    if (detected === 'unsupported') return { ok: false, reason: '当前源不支持缓存' }

    // 创建占位 entry
    store.upsert({
      key: input.epKey,
      siteId: input.siteId,
      videoId: input.videoId,
      videoName: input.videoName,
      epIndex: input.epIndex,
      epName: input.epName,
      playFlag: input.playFlag,
      playUrl: input.playUrl,
      type: detected,
      status: 'downloading',
      totalBytes: 0,
      cachedBytes: 0,
      startedAt: Date.now(),
      updatedAt: Date.now(),
      lastAccessedAt: Date.now(),
    })

    console.log(`[cache-dl] 开始下载 ${input.siteId}::${input.videoId}::${input.epKey} type=${detected}`)
    try {
      if (detected === 'm3u8') {
        await downloadM3U8(input)
      }
      else {
        await downloadHtml(input)
      }
      store.updateQuotaWarning()
      return { ok: true }
    }
    catch (err) {
      console.log(`[cache-dl] download 异常: ${(err as Error).message}`)
      const e = store.lookup(input.siteId, input.videoId, input.epKey)
      if (e) {
        e.status = 'partial'
        e.error = (err as Error).message
      }
      return { ok: false, reason: (err as Error).message }
    }
  }

  async function downloadM3U8(input: DownloadInput): Promise<void> {
    // 1. 抓源文本 —— master playlist 自动解析到 media playlist。
    //    多数 CDN（如 vodcnd15）`index.m3u8` 是只含 #EXT-X-STREAM-INF 的「码率选择表」，
    //    真正可缓存的是其中某个变体（media playlist）。这里选 BANDWIDTH 最大的变体
    //    fetch 一次再 parse，把递归结果当 media playlist 继续走原流程。
    //    缓存目录仍按原 input.playUrl 派生（epKey 不变），保证用户点播放时复用同一份缓存。
    const parsed = await fetchMediaPlaylist(input.playUrl)

    if (parsed.segments.some(s => s.hasKey)) throw new Error('加密流不支持缓存')
    if (parsed.segments.length === 0 || parsed.segments.length > 5000) throw new Error('段数异常')

    // 2. 创建目录
    const dir = episodeDir(input.videoName, input.videoId, input.epIndex, input.epName)
    await ensureDir(dir)
    await ensureDir(`${dir}/segments`)

    // 3. 入队分片(集级 race condition 由 enqueueEpisode 处理)
    await enqueueEpisode({
      episodeKey: input.epKey,
      items: parsed.segments.map(seg => ({
        url: seg.uri,
        destPath: m3u8SegmentPath(input.videoName, input.videoId, input.epIndex, input.epName, seg.index),
      })),
      onProgress: (done, total, cachedBytes) => {
        const e = store.lookup(input.siteId, input.videoId, input.epKey)
        if (e) {
          e.cachedBytes = cachedBytes
          e.downloadedSegments = done
          e.segmentCount = total
        }
      },
    })

    // 4. 写本地清单 —— segment 路径用拼接名 "segments00002.ts"(不带中间 /)。
    //    实际下载的 ts 文件因 plus.io Entry.moveTo 在 Android 公共路径 + segments 子目录
    //    的边缘 bug, 没有落到 EP182/segments/ 子目录, 而是被平铺到 EP182/ 目录,
    //    文件名变成 "segments" + "00002.ts" 拼接的 segments00002.ts
    //    (同时留下一个空的 segments/ 文件夹 —— ensureDir 成功了但 moveTo 没按预期放进去)。
    //    manifest 引用同样的拼接名(相对 EP182/), 才能匹配到实际平铺的 ts。
    //    理想修复是 queue.ts 的 moveTo(parent, newName), 但 plus.io 这条 bug 跨平台边缘,
    //    先用拼接名兜底, 不去碰 moveTo。
    const manifest = rewriteM3U8(parsed, i => `segments${String(i).padStart(5, '0')}.ts`)
    await writeTextFile(m3u8LocalManifestPath(input.videoName, input.videoId, input.epIndex, input.epName), manifest)

    // 5. 标完成
    const e = store.lookup(input.siteId, input.videoId, input.epKey)
    console.log(`[cache-dl] downloadM3U8 全部完成, lookup命中=${!!e} 标 completed (共 ${parsed.segments.length} 段)`)
    if (e) {
      e.status = 'completed'
      e.downloadedSegments = parsed.segments.length
      e.segmentCount = parsed.segments.length
    }
  }

  async function downloadHtml(input: DownloadInput): Promise<void> {
    // 1. 抓 HTML
    const res: any = await new Promise((resolve, reject) => {
      uni.request({ url: input.playUrl, success: resolve, fail: reject })
    })
    if (res.statusCode < 200 || res.statusCode >= 300) throw new Error(`HTML HTTP ${res.statusCode}`)
    if (typeof res.data !== 'string') throw new Error('响应不是 HTML 文本')
    // 字符数上限 5 MiB(中文 utf-8 约 1.6 MiB 字节,足够大多数嵌入页)
    if (res.data.length > 5 * 1024 * 1024) throw new Error('HTML 过大 (>5 MiB)')

    const refs = extractResourceRefs(res.data, input.playUrl)
    if (refs.length > 200) throw new Error('引用资源过多 (>200)')

    // 2. 创建目录
    const dir = episodeDir(input.videoName, input.videoId, input.epIndex, input.epName)
    await ensureDir(dir)
    await ensureDir(`${dir}/_assets`)

    // 3. 入队资源抓取
    const urlMap: Record<string, string> = {}
    const items = refs.map((ref) => {
      const hash = assetHashForUrl(ref.absoluteUrl)
      urlMap[ref.absoluteUrl] = resolveAssetRelativePath(hash)
      return {
        url: ref.absoluteUrl,
        destPath: htmlAssetPath(input.videoName, input.videoId, input.epIndex, input.epName, hash),
      }
    })

    await enqueueEpisode({
      episodeKey: input.epKey,
      items,
      onProgress: (_done, _total, cachedBytes) => {
        const e = store.lookup(input.siteId, input.videoId, input.epKey)
        if (e) e.cachedBytes = res.data.length + cachedBytes
      },
    })

    // 4. 改写并写 index.html
    const rewritten = rewriteHtmlRefs(res.data, urlMap, input.playUrl)
    await writeTextFile(htmlLocalIndexPath(input.videoName, input.videoId, input.epIndex, input.epName), rewritten)

    // 5. 标完成
    const e = store.lookup(input.siteId, input.videoId, input.epKey)
    if (e) {
      e.status = 'completed'
    }
  }

  function cancel(siteId: string, videoId: string, epKey: string): void {
    downloadQueue.cancel(epKey)
    const e = store.lookup(siteId, videoId, epKey)
    if (e) e.status = 'partial'
  }

  function removeOne(siteId: string, videoId: string, epKey: string): void {
    downloadQueue.cancel(epKey)
    const entry = store.lookup(siteId, videoId, epKey)
    if (!entry) return
    const dir = episodeDir(entry.videoName, entry.videoId, entry.epIndex, entry.epName)
    removeDirRecursively(dir)
    store.remove(siteId, videoId, epKey)
  }

  function clearAll(): void {
    removeDirRecursively(cacheRoot())
    store.clearAll()
  }

  /**
   * 清理 v1 旧缓存目录。幂等：removeDirRecursively 对不存在的目录 no-op，
   * 首次删掉后再调只是一次快速失败的 FS 查询，无需持久化标记。
   */
  function cleanupLegacyCache(): void {
    if (!isSupported()) return
    // ponytail: v1 旧根，删净后即恒 no-op；几个版本后可整体移除
    removeDirRecursively('_doc/zplayer-cache-video')
  }

  /** 全部缓存条目（数组），供列表页消费，避免页面直接摸 store。 */
  const entries = computed(() => Object.values(store.entries))

  return {
    isSupported,
    download,
    cancel,
    removeOne,
    clearAll,
    cleanupLegacyCache,
    entries,
  }
}

/**
 * 抓 playUrl 源文本(m3u8 文本 / HTML 字符串)。
 * 提取为模块私有 helper,避免 downloadM3U8 / downloadHtml 重复 uni.request 包装。
 */
async function fetchPlayText(playUrl: string): Promise<string> {
  const res: any = await new Promise((resolve, reject) => {
    uni.request({ url: playUrl, success: resolve, fail: reject })
  })
  if (res.statusCode < 200 || res.statusCode >= 300) throw new Error(`HTTP ${res.statusCode}`)
  if (typeof res.data !== 'string') throw new Error('响应不是文本')
  return res.data
}

/** master → media playlist 解析的最大递归层数。
 *  限制为 2 是因为正常 CDN 不会 master→master→media；超限多半是死循环或重定向环。 */
const MASTER_RESOLVE_MAX_DEPTH = 2

/**
 * 抓 playUrl 并返回真正的 media playlist（已解析）。
 *
 * - 普通 media playlist：fetch + parseM3U8 后直接返回（允许 `#EXT-X-PLAYLIST-TYPE:VOD` 或 `#EXT-X-ENDLIST`）
 * - master playlist：按 BANDWIDTH 选最大变体 fetch + parse；如返回的仍是 master 再解析一次（深度受限）
 * - 其它：抛错由调用方处理
 */
async function fetchMediaPlaylist(playUrl: string, depth = 0): Promise<import('@/utils/cache-video').ParsedM3U8> {
  const text = await fetchPlayText(playUrl)
  let parsed = parseM3U8(text, playUrl)

  if (parsed.isMaster) {
    if (depth >= MASTER_RESOLVE_MAX_DEPTH) {
      throw new Error('主播放列表嵌套过深，疑似死循环')
    }
    if (parsed.variants.length === 0) {
      throw new Error('主播放列表无变体')
    }
    // 选 BANDWIDTH 最大的变体；同 bandwidth 时取第一个（按列出顺序）。BANDWIDTH 缺失时退到第一个变体。
    const variants = [...parsed.variants]
    const best = variants.sort((a, b) => (b.bandwidth ?? -1) - (a.bandwidth ?? -1))[0]
    parsed = await fetchMediaPlaylist(best.uri, depth + 1)
  }

  // VOD 判定：EXT-X-ENDLIST 或 EXT-X-PLAYLIST-TYPE:VOD 都算；
  // 否则按直播流拒绝（包含 EVENT —— event 流段数会随事件推进增长，缓存非稳定资源）
  if (!parsed.isVOD) {
    throw new Error('直播流不支持缓存')
  }

  return parsed
}