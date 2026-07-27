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
import type { EpisodeMeta } from '@/utils/cache-video/fs'
import {
  detectCacheType,
  parseM3U8,
  rewriteM3U8,
  episodeDir,
  showDir,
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
  episodeCoverPath,
  episodeMetaPath,
  readEpisodeMeta,
  writeEpisodeMeta,
  downloadBinary,
  patchEpisodeMeta,
  filterAdsFromM3u8,
} from '@/utils/cache-video'
import { EPISODE_META_SCHEMA_VERSION } from '@/utils/cache-video/paths'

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
  /** CMS 源站封面 URL(外网)。download 时一并下到 episode/_cover.jpg,失败兜底不影响整集。 */
  pic?: string
}

export function useVideoCache() {
  const store = useVideoCacheStore()

  function isSupported(): boolean {
    // #ifdef APP-PLUS
    return true
    // #endif
    return false
  }

  async function download(input: DownloadInput): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (!isSupported()) return { ok: false, reason: '当前平台不支持视频缓存' }

    // 磁盘严重不足时直接拒绝（阈值由 store.diskCriticalBytes 控制）。
    const diskBlock = await store.checkDiskBeforeDownload()
    if (diskBlock) return { ok: false, reason: diskBlock }

    const existing = store.lookup(input.siteId, input.videoId, input.epKey)
    if (existing && (existing.status === 'downloading' || existing.status === 'completed')) {
      return { ok: false, reason: '已在缓存中' }
    }

    const detected = await detectCacheType(input.playUrl)
    const urlPreview = input.playUrl.length > 100 ? `${input.playUrl.slice(0, 100)}...` : input.playUrl
    console.log(`[cache-dl] detectCacheType → ${detected} (url=${urlPreview})`)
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
      pic: input.pic,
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
        // 区分用户取消 vs 网络中断：cancel() 已显式写 'user'，这里只覆盖未设置的（网络异常）
        if (e.interruptReason !== 'user') e.interruptReason = 'network'
        e.error = (err as Error).message
      }
      // 同步写 _meta.json（决策 A 改法 B + 决策 E await）：read → patch → write。
      // 写失败静默 fallback（决策 B，启动校准兜底）。
      try {
        const metaPath = episodeMetaPath(input.videoName, input.videoId, input.epIndex, input.epName)
        let downloaded: number | undefined
        if (e?.type === 'm3u8') {
          const dir = episodeDir(input.videoName, input.videoId, input.epIndex, input.epName)
          downloaded = (await scanDownloadedSegments(dir)).length
        }
        await patchEpisodeMeta(metaPath, {
          status: 'partial',
          interruptReason: e?.interruptReason ?? 'network',
          error: (err as Error).message,
          ...(downloaded !== undefined ? { downloadedSegments: downloaded } : {}),
        })
        console.log(`[cache-dl] catch 写盘 ${input.epKey} status=partial downloaded=${downloaded ?? 'n/a'}`)
      }
      catch (writeErr) {
        console.warn(`[cache-dl] catch 写盘失败（启动校准兜底）: ${writeErr}`)
      }
      return { ok: false, reason: (err as Error).message }
    }
  }

  async function downloadM3U8(input: DownloadInput): Promise<void> {
    // 1. 抓源文本 —— master playlist 自动解析到 media playlist。
    const parsed = await fetchMediaPlaylist(input.playUrl)

    if (parsed.segments.some(s => s.hasKey)) throw new Error('加密流不支持缓存')
    if (parsed.segments.length === 0 || parsed.segments.length > 5000) throw new Error('段数异常')

    const dir = episodeDir(input.videoName, input.videoId, input.epIndex, input.epName)
    const metaPath = episodeMetaPath(input.videoName, input.videoId, input.epIndex, input.epName)
    await ensureDir(dir)
    await ensureDir(`${dir}/segments`)

    // 2. 写 _meta.json(status=downloading)——磁盘 source of truth,启动扫盘靠它重建 store。
    //    在抓源/下段之前写,保证哪怕后续步骤崩溃,启动时也能识别这一集的身份。
    const segmentUris = parsed.segments.map(s => s.uri)
    const meta: EpisodeMeta = {
      schemaVersion: EPISODE_META_SCHEMA_VERSION,
      siteId: input.siteId,
      videoId: input.videoId,
      videoName: input.videoName,
      epIndex: input.epIndex,
      epName: input.epName,
      playFlag: input.playFlag,
      playUrl: input.playUrl,
      pic: input.pic,
      type: 'm3u8',
      status: 'downloading',
      segmentCount: parsed.segments.length,
      downloadedSegments: 0,
      segmentUris,
      startedAt: Date.now(),
      updatedAt: Date.now(),
    }
    await writeEpisodeMeta(metaPath, meta)

    // 3. 续下判定:对比新 m3u8 与 _meta.json 里的 segmentUris。
    //    远端段数组如果变了(插广告/重编码),强行按数组下标续下会导致播放错位。
    //    不一致 → 整个 episode 目录全删,从新 m3u8 重下。
    const prevMeta = await readEpisodeMeta(metaPath)
    let resume = false
    if (prevMeta && prevMeta.segmentUris && prevMeta.segmentUris.length === parsed.segments.length) {
      const same = parsed.segments.every((s, i) => s.uri === prevMeta.segmentUris![i])
      if (same) resume = true
    }
    if (!resume && prevMeta && prevMeta.status !== 'downloading') {
      // 只在原本非 downloading 状态(即之前下过部分)且段 URI 变了才删重下;
      // 首次下载 prevMeta 是刚写的 downloading,不进这条
      console.log(`[cache-dl] ${input.epKey} segmentUri 变化,删除旧目录全量重下`)
      removeDirRecursively(dir)
      await ensureDir(dir)
      await ensureDir(`${dir}/segments`)
      await writeEpisodeMeta(metaPath, meta)
    }

    // 4. 扫盘跳过已下段:扫描 segments/ 目录里实际存在的段文件。
    const existing = await scanDownloadedSegments(dir)
    const skipSet = new Set(existing)
    const todo = parsed.segments.filter(seg => !skipSet.has(seg.index))
    console.log(`[cache-dl] ${input.epKey} 总 ${parsed.segments.length} 段,已下 ${skipSet.size} 段,需下 ${todo.length} 段`)

    // 5. 入队分片(集级 race condition 由 enqueueEpisode 处理)
    if (todo.length > 0) {
      await enqueueEpisode({
        episodeKey: input.epKey,
        items: todo.map(seg => ({
          url: seg.uri,
          destPath: m3u8SegmentPath(input.videoName, input.videoId, input.epIndex, input.epName, seg.index),
        })),
        onProgress: (done, total, cachedBytes) => {
          const e = store.lookup(input.siteId, input.videoId, input.epKey)
          if (e) {
            e.cachedBytes = cachedBytes
            e.downloadedSegments = skipSet.size + done
            e.segmentCount = parsed.segments.length
          }
        },
      })
    }

    // 6. 写本地清单(manifest.m3u8)供播放器 file:// 直接加载
    //    段引用必须用 `segments/00000.ts`(子目录 + 无前缀),跟 m3u8SegmentPath 落盘路径
    //    完全一致 —— 之前用 `segments00000.ts`(无 / + 前缀)导致 HLS 播放器找不到段。
    const manifest = rewriteM3U8(parsed, i => `segments/${String(i).padStart(5, '0')}.ts`)
    const sampleSegRef = `segments/${String(parsed.segments[0]?.index ?? 0).padStart(5, '0')}.ts`
    console.log(`[cache-dl] ${input.epKey} 写 manifest (段引用示例: ${sampleSegRef}, 共 ${parsed.segments.length} 段)`)
    await writeTextFile(m3u8LocalManifestPath(input.videoName, input.videoId, input.epIndex, input.epName), manifest)

    // 7. 封面下载(失败兜底,不抛错)
    if (input.pic) {
      try {
        await downloadBinary(input.pic, episodeCoverPath(input.videoName, input.videoId, input.epIndex, input.epName))
        console.log(`[cache-dl] ${input.epKey} 封面下载成功`)
      }
      catch (e) {
        console.warn(`[cache-dl] ${input.epKey} 封面下载失败(不影响整集): ${(e as Error).message}`)
      }
    }

    // 8. 更新 _meta.json status=completed + 标 store entry 完成
    meta.status = 'completed'
    meta.downloadedSegments = parsed.segments.length
    meta.segmentCount = parsed.segments.length
    meta.completedAt = Date.now()
    meta.interruptReason = null
    await writeEpisodeMeta(metaPath, meta)

    const e = store.lookup(input.siteId, input.videoId, input.epKey)
    console.log(`[cache-dl] downloadM3U8 全部完成, lookup命中=${!!e} 标 completed (共 ${parsed.segments.length} 段)`)
    if (e) {
      e.status = 'completed'
      e.downloadedSegments = parsed.segments.length
      e.segmentCount = parsed.segments.length
      e.interruptReason = null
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
    const metaPath = episodeMetaPath(input.videoName, input.videoId, input.epIndex, input.epName)
    await ensureDir(dir)
    await ensureDir(`${dir}/_assets`)

    // 3. 写 _meta.json(status=downloading)——磁盘 source of truth
    const meta: EpisodeMeta = {
      schemaVersion: EPISODE_META_SCHEMA_VERSION,
      siteId: input.siteId,
      videoId: input.videoId,
      videoName: input.videoName,
      epIndex: input.epIndex,
      epName: input.epName,
      playFlag: input.playFlag,
      playUrl: input.playUrl,
      pic: input.pic,
      type: 'html',
      status: 'downloading',
      totalBytes: res.data.length,
      startedAt: Date.now(),
      updatedAt: Date.now(),
    }
    await writeEpisodeMeta(metaPath, meta)

    // 4. 入队资源抓取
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

    // 5. 改写并写 index.html
    const rewritten = rewriteHtmlRefs(res.data, urlMap, input.playUrl)
    await writeTextFile(htmlLocalIndexPath(input.videoName, input.videoId, input.epIndex, input.epName), rewritten)

    // 6. 封面下载(失败兜底,不抛错)
    if (input.pic) {
      try {
        await downloadBinary(input.pic, episodeCoverPath(input.videoName, input.videoId, input.epIndex, input.epName))
        console.log(`[cache-dl] ${input.epKey} 封面下载成功`)
      }
      catch (e) {
        console.warn(`[cache-dl] ${input.epKey} 封面下载失败(不影响整集): ${(e as Error).message}`)
      }
    }

    // 7. 更新 _meta.json status=completed + 标 store entry 完成
    meta.status = 'completed'
    meta.completedAt = Date.now()
    meta.interruptReason = null
    await writeEpisodeMeta(metaPath, meta)

    const e = store.lookup(input.siteId, input.videoId, input.epKey)
    if (e) {
      e.status = 'completed'
      e.interruptReason = null
    }
  }

  function cancel(siteId: string, videoId: string, epKey: string): void {
    downloadQueue.cancel(epKey)
    const e = store.lookup(siteId, videoId, epKey)
    if (!e) return
    e.status = 'partial'
    e.interruptReason = 'user'
    // 决策 D：fire-and-forget 写盘。cancel 同步语义，UI 不等 IO；启动校准兜底。
    const metaPath = episodeMetaPath(e.videoName, e.videoId, e.epIndex, e.epName)
    patchEpisodeMeta(metaPath, { status: 'partial', interruptReason: 'user' })
      .then(() => console.log(`[cache-dl] cancel 写盘 ${epKey}`))
      .catch(err => console.warn(`[cache-dl] cancel 写盘失败（启动校准兜底）: ${err}`))
  }

  function removeOne(siteId: string, videoId: string, epKey: string): void {
    downloadQueue.cancel(epKey)
    const entry = store.lookup(siteId, videoId, epKey)
    if (!entry) return
    const dir = episodeDir(entry.videoName, entry.videoId, entry.epIndex, entry.epName)
    removeDirRecursively(dir)
    store.remove(siteId, videoId, epKey)
  }

  /** 删整剧:cancel 所有下载 + 删整个剧目录(含所有集/线路)+ store entries。
   *  同 (siteId, videoId) 的所有 entries 共享 showDir,一次删除搞定。 */
  function removeShow(siteId: string, videoId: string): void {
    const eps = store.lookupShow(siteId, videoId)
    if (!eps.length) return
    eps.forEach(e => downloadQueue.cancel(e.key))
    const videoName = eps[0].videoName
    removeDirRecursively(showDir(videoName, videoId))
    store.removeShow(siteId, videoId)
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

  /** 剧聚合列表(供缓存主页 ShowCard 用)。按 (siteId, videoId) 分组,
   *  聚合集数/状态/字节,按 lastAccessedAt 降序。 */
  const shows = computed<ShowAgg[]>(() => {
    const map = new Map<string, ShowAgg>()
    for (const e of entries.value) {
      const k = `${e.siteId}::${e.videoId}`
      let agg = map.get(k)
      if (!agg) {
        agg = {
          siteId: e.siteId,
          videoId: e.videoId,
          videoName: e.videoName,
          pic: e.pic,
          totalEpisodes: 0,
          completedEpisodes: 0,
          downloadingEpisodes: 0,
          partialEpisodes: 0,
          totalBytes: 0,
          lastAccessedAt: 0,
        }
        map.set(k, agg)
      }
      agg.totalEpisodes++
      if (e.status === 'completed') agg.completedEpisodes++
      else if (e.status === 'downloading') agg.downloadingEpisodes++
      else if (e.status === 'partial') agg.partialEpisodes++
      agg.totalBytes += e.cachedBytes
      if (e.lastAccessedAt > agg.lastAccessedAt) agg.lastAccessedAt = e.lastAccessedAt
    }
    return Array.from(map.values()).sort((a, b) => b.lastAccessedAt - a.lastAccessedAt)
  })

  return {
    isSupported,
    download,
    cancel,
    removeOne,
    removeShow,
    clearAll,
    cleanupLegacyCache,
    entries,
    shows,
  }
}

/** 剧聚合卡片数据。按 (siteId, videoId) 聚合 entries 得到。 */
export interface ShowAgg {
  siteId: string
  videoId: string
  videoName: string
  pic?: string
  /** 该剧已缓存的集数(所有状态合计) */
  totalEpisodes: number
  completedEpisodes: number
  downloadingEpisodes: number
  partialEpisodes: number
  /** 该剧总占用字节(所有集 cachedBytes 之和) */
  totalBytes: number
  lastAccessedAt: number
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

/** 单集 m3u8 续下 meta 已废弃 —— 改用 _meta.json(episodeMetaPath)统一存身份+续下字段。
 *  旧代码 readEpisodeM3u8Meta / writeEpisodeM3u8Meta 已删除。 */

/** 扫盘：返回已完成段 index 列表。
 *  实现：读 segments/ 目录,匹配 segments00001.ts 文件名。
 *  续下时跳过这些已下段,只下 todo 段。 */
async function scanDownloadedSegments(dir: string): Promise<number[]> {
  // #ifdef APP-PLUS
  return new Promise((resolve) => {
    plus.io.resolveLocalFileSystemURL(
      `${dir}/segments`,
      (dirEntry: any) => {
        const reader = dirEntry.createReader()
        const all: string[] = []
        const readBatch = () => {
          reader.readEntries(
            (entries: any[]) => {
              if (!entries.length) {
                const indices = parseSegmentIndices(all)
                console.log(`[cache-dl] scanSegments ${dir}/segments 扫到 ${all.length} 文件,匹配 ${indices.length} 段: names=[${all.slice(0, 5).join(', ')}${all.length > 5 ? '...' : ''}]`)
                return resolve(indices)
              }
              all.push(...entries.map((e: any) => e.name))
              readBatch() // createReader 必须循环 readEntries 直到空（plus.io 一次性只返回一批）
            },
            () => resolve(parseSegmentIndices(all)),
          )
        }
        readBatch()
      },
      () => {
        console.log(`[cache-dl] scanSegments ${dir}/segments 目录不存在或无法访问`)
        resolve([])
      },
    )
  })
  // #endif
  // #ifndef APP-PLUS
  return Promise.resolve([])
  // #endif
}

/** 段文件名 → index。匹配 segments00001.ts，partial 文件被过滤。 */
function parseSegmentIndices(names: string[]): number[] {
  const out: number[] = []
  // 段文件名格式 `00000.ts`(在 segments/ 子目录下,无前缀),跟 m3u8SegmentPath 一致。
  // 之前用 `^segments(\d{5})\.ts$` 匹配 `segments00000.ts` 永远扫不到 → 续下失效。
  const re = /^(\d{5})\.ts$/
  for (const n of names) {
    const m = re.exec(n)
    if (m) out.push(parseInt(m[1], 10))
  }
  return out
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
  let text = await fetchPlayText(playUrl)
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
  else {
    // leaf(media playlist):过滤广告段(feifei/ffzy)。非 ad-CDN 原样返回(filterAdsFromM3u8 内部降级)。
    const filteredText = filterAdsFromM3u8(text, playUrl)
    if (filteredText !== text) {
      const before = (text.match(/#EXTINF:/g) || []).length
      const after = (filteredText.match(/#EXTINF:/g) || []).length
      console.log(`[cache-dl] 广告过滤: ${before} → ${after} 段(移除 ${before - after} 广告)`)
      text = filteredText
      parsed = parseM3U8(filteredText, playUrl)
    }
  }

  // VOD 判定：EXT-X-ENDLIST 或 EXT-X-PLAYLIST-TYPE:VOD 都算；
  // 否则按直播流拒绝（包含 EVENT —— event 流段数会随事件推进增长，缓存非稳定资源）
  if (!parsed.isVOD) {
    throw new Error('直播流不支持缓存')
  }

  return parsed
}