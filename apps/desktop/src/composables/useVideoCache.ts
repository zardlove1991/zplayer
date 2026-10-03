/**
 * 视频缓存入口 composable —— 桌面端实现（与移动端同构，去掉 uni/plus 平台层）。
 *
 * 责任:
 * - 启动下载(判定类型 → 创建目录 → 派发任务 → 写清单/索引)
 * - 查询状态 / 单集取消 / 整剧删除 / 批量下载
 * - 剧聚合展示数据
 *
 * 文件 IO 与集级下载协调已抽出:
 * - 文件操作: utils/video-cache/fs.ts（委托主进程 IPC）
 * - 集级 race condition 处理: utils/video-cache/enqueue.ts
 */

import { computed, ref } from 'vue'
import { useVideoCacheStore } from '@/stores/video-cache'
import type { CachedEpisode } from '@/stores/video-cache'
import {
  assetHashForUrl,
  detectCacheType,
  downloadQueue,
  enqueueEpisode,
  ensureDir,
  episodeDir,
  episodeMetaPath,
  extractResourceRefs,
  filterAdsFromM3u8,
  htmlAssetPath,
  htmlLocalIndexPath,
  listDir,
  m3u8LocalManifestPath,
  m3u8SegmentPath,
  parseM3U8,
  readEpisodeMeta,
  removeDirRecursively,
  resolveAssetRelativePath,
  rewriteHtmlRefs,
  rewriteM3U8,
  showDir,
  writeEpisodeMeta,
  writeTextFile,
  patchEpisodeMeta,
  EPISODE_META_SCHEMA_VERSION,
} from '@/utils/video-cache'
import type { EpisodeMeta } from '@zplayer/shared/video-cache'
import { ensureShowCover } from '@/utils/video-cache/cover'
import { getCurrentNetworkType } from '@/utils/video-cache/network'

export const CANCELLED_REASON = 'cancelled'

type DownloadInput = {
  siteId: string
  videoId: string
  videoName: string
  epIndex: number
  epName: string
  epKey: string
  playFlag: string
  playUrl: string
  /** CMS 源站封面 URL（外网）。download 时一并下到 show/_cover.jpg，失败不影响整集。 */
  pic?: string
}

function invoke<T = any>(channel: string, data?: any): Promise<T> {
  const api = (window as any).electronAPI
  if (!api?.invoke) return Promise.reject(new Error('当前环境不支持视频缓存（缺少 electronAPI）'))
  return api.invoke(channel, data) as Promise<T>
}

async function fetchPlayText(playUrl: string): Promise<string> {
  const res = await invoke<{ statusCode: number; data: unknown }>('zplayer:fetch', {
    url: playUrl,
    method: 'GET',
    timeout: 15000,
  })
  if (res.statusCode < 200 || res.statusCode >= 300) throw new Error(`HTTP ${res.statusCode}`)
  if (typeof res.data !== 'string') throw new Error('响应不是文本')
  return res.data
}

/** 扫盘：返回已完成段 index 列表。桌面端用主进程 readdir。 */
async function scanDownloadedSegments(dir: string): Promise<number[]> {
  const names = await listDir(`${dir}/segments`)
  const out: number[] = []
  const re = /^(\d{5})\.ts$/
  for (const n of names) {
    const m = re.exec(n)
    if (m) out.push(parseInt(m[1], 10))
  }
  return out
}

/** master → media playlist 解析的最大递归层数。 */
const MASTER_RESOLVE_MAX_DEPTH = 2

async function fetchMediaPlaylist(playUrl: string, depth = 0) {
  let text = await fetchPlayText(playUrl)
  let parsed = parseM3U8(text, playUrl)

  if (parsed.isMaster) {
    if (depth >= MASTER_RESOLVE_MAX_DEPTH) {
      throw new Error('主播放列表嵌套过深，疑似死循环')
    }
    if (parsed.variants.length === 0) {
      throw new Error('主播放列表无变体')
    }
    const variants = [...parsed.variants]
    const best = variants.sort((a, b) => (b.bandwidth ?? -1) - (a.bandwidth ?? -1))[0]
    parsed = await fetchMediaPlaylist(best.uri, depth + 1)
  }
  else {
    // leaf（media playlist）：过滤 feifei/ffzy 系广告段，非 ad-CDN 原样返回。
    const filteredText = filterAdsFromM3u8(text, playUrl)
    if (filteredText !== text) {
      const before = (text.match(/#EXTINF:/g) || []).length
      const after = (filteredText.match(/#EXTINF:/g) || []).length
      console.log(`[cache-dl] 广告过滤: ${before} → ${after} 段(移除 ${before - after} 广告)`)
      text = filteredText
      parsed = parseM3U8(filteredText, playUrl)
    }
  }

  if (!parsed.isVOD) {
    throw new Error('直播流不支持缓存')
  }
  return parsed
}

/**
 * 速率采样（EMA 平滑）。每次 onProgress 调一次。
 * entry 字段会被 reactive 化，UI 直接读 recentSpeedBps 渲染。
 */
function sampleRateBps(entry: CachedEpisode): void {
  const now = Date.now()
  const prevAt = entry.lastSpeedTickAt ?? 0
  const prevBytes = entry.lastSpeedTickBytes ?? entry.cachedBytes
  const dt = (now - prevAt) / 1000
  if (dt < 0.3) return
  const instant = (entry.cachedBytes - prevBytes) / dt
  if (!Number.isFinite(instant) || instant < 0) return
  entry.recentSpeedBps = entry.recentSpeedBps == null
    ? instant
    : entry.recentSpeedBps * 0.6 + instant * 0.4
  entry.lastSpeedTickAt = now
  entry.lastSpeedTickBytes = entry.cachedBytes
}

export function useVideoCache() {
  const store = useVideoCacheStore()

  function isSupported(): boolean {
    return !!(window as any).electronAPI?.invoke
  }

  /** 桌面端不计费流量，恒为允许下载。 */
  async function ensureWifiConfirmed(): Promise<boolean> {
    return true
  }

  async function networkGuard(): Promise<{ ok: true } | { ok: false; reason: string }> {
    const networkType = await getCurrentNetworkType()
    if (networkType === 'none' || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      return { ok: false, reason: '无网络,请检查网络后重试' }
    }
    return { ok: true }
  }

  async function download(
    input: DownloadInput,
    opts?: { skipWifiCheck?: boolean; skipNetworkCheck?: boolean },
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (!isSupported()) return { ok: false, reason: '当前平台不支持视频缓存' }

    if (!opts?.skipNetworkCheck) {
      const net = await networkGuard()
      if (!net.ok) return net
    }
    if (!opts?.skipWifiCheck) {
      if (!await ensureWifiConfirmed()) {
        return { ok: false, reason: CANCELLED_REASON }
      }
    }
    downloadQueue.resume()
    // 续下入口清除上次取消标记。clearCancellation 必须在这里而非 enqueueEpisode 里——
    // cancel 可能在 downloadM3U8 探测阶段（enqueue 之前）触发，enqueueEpisode 若再 clear
    // 会把刚记下的取消标记清掉，导致暂停无效。
    downloadQueue.clearCancellation(input.epKey)

    const diskBlock = await store.checkDiskBeforeDownload()
    if (diskBlock) return { ok: false, reason: diskBlock }

    const existing = store.lookup(input.siteId, input.videoId, input.epKey)
    if (existing && (existing.status === 'downloading' || existing.status === 'completed')) {
      return { ok: false, reason: '已在缓存中' }
    }

    const detected = await detectCacheType(input.playUrl)
    console.log(`[cache-dl] detectCacheType → ${detected}`)
    if (detected === 'unsupported') return { ok: false, reason: '当前源不支持缓存' }

    // 占位 entry —— 续下场景必须保留 partial 状态下的累计字段。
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
      totalBytes: existing?.totalBytes ?? 0,
      cachedBytes: existing?.cachedBytes ?? 0,
      downloadedSegments: existing?.downloadedSegments,
      segmentCount: existing?.segmentCount,
      startedAt: existing?.startedAt ?? Date.now(),
      updatedAt: Date.now(),
      lastAccessedAt: Date.now(),
    })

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
        if (e.interruptReason !== 'user') e.interruptReason = 'network'
        e.error = (err as Error).message
      }
      try {
        const metaPath = episodeMetaPath(input.videoName, input.videoId, input.epIndex, input.epName)
        let downloaded: number | undefined
        if (e?.type === 'm3u8') {
          const dir = episodeDir(input.videoName, input.videoId, input.epIndex, input.epName)
          downloaded = (await scanDownloadedSegments(dir)).length
        }
        await patchEpisodeMeta(metaPath, {
          status: 'partial',
          interruptReason: (e?.interruptReason ?? 'network') as 'user' | 'network' | null,
          error: (err as Error).message,
          ...(downloaded !== undefined ? { downloadedSegments: downloaded } : {}),
        })
      }
      catch (writeErr) {
        console.warn(`[cache-dl] catch 写盘失败（启动校准兜底）: ${writeErr}`)
      }
      const aborted = e?.interruptReason === 'user'
      return { ok: false, reason: aborted ? CANCELLED_REASON : (err as Error).message }
    }
  }

  async function downloadM3U8(input: DownloadInput): Promise<void> {
    const parsed = await fetchMediaPlaylist(input.playUrl)

    if (parsed.segments.some(s => s.hasKey)) throw new Error('加密流不支持缓存')
    if (parsed.segments.length === 0 || parsed.segments.length > 5000) throw new Error('段数异常')

    const e0 = store.lookup(input.siteId, input.videoId, input.epKey)
    if (e0) e0.segmentCount = parsed.segments.length

    const dir = episodeDir(input.videoName, input.videoId, input.epIndex, input.epName)
    const metaPath = episodeMetaPath(input.videoName, input.videoId, input.epIndex, input.epName)
    await ensureDir(dir)
    await ensureDir(`${dir}/segments`)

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
      segmentUris: parsed.segments.map(s => s.uri),
      startedAt: Date.now(),
      updatedAt: Date.now(),
    }
    // 先读旧 _meta.json 做续下判定，再写新 meta。
    // 顺序不能反：先写后读会读到刚写入的自己 → resume 恒 true，远端段变化时无法删目录重下。
    const prevMeta = await readEpisodeMeta(metaPath)
    await writeEpisodeMeta(metaPath, meta)
    let resume = false
    // 删目录重下时 store 里残留的旧 cachedBytes 必须归零 —— 否则 resumeBaseBytes 取旧值,
    // UI/totalBytes 显示 = 旧目录字节 + 新下载字节的虚高值(2026-09 审查 P1-2)
    let wipedBytes = false
    if (prevMeta && prevMeta.segmentUris && prevMeta.segmentUris.length === parsed.segments.length) {
      const same = parsed.segments.every((s, i) => s.uri === prevMeta.segmentUris![i])
      if (same) resume = true
    }
    if (!resume && prevMeta) {
      // 段列表与上次不一致(上游换源/换切片)时,无论上次是否 downloading 中断都要删目录
      // 全量重下 —— 否则下方 scanDownloadedSegments 按序号 skip 旧段,新旧两版切片拼接成
      // 坏视频(2026-09 审计 3.5)。resume=true(段列表一致)才走续下;旧版 meta 无 segmentUris
      // 同样无法保证一致,统一重下。
      console.log(`[cache-dl] ${input.epKey} segmentUri 变化,删除旧目录全量重下`)
      await removeDirRecursively(dir)
      await ensureDir(dir)
      await ensureDir(`${dir}/segments`)
      await writeEpisodeMeta(metaPath, meta)
      wipedBytes = true
    }

    const existing = await scanDownloadedSegments(dir)
    const skipSet = new Set(existing)
    const todo = parsed.segments.filter(seg => !skipSet.has(seg.index))
    console.log(`[cache-dl] ${input.epKey} 总 ${parsed.segments.length} 段,已下 ${skipSet.size} 段,需下 ${todo.length} 段`)

    const coverPromise = ensureShowCover(input.siteId, input.videoId, input.videoName, input.pic)
      .catch((coverErr) => {
        console.warn(`[cache-cover] ${input.epKey} ensureShowCover 异常(不影响整集): ${(coverErr as Error).message}`)
      })

    if (todo.length > 0) {
      const resumeBaseBytes = wipedBytes ? 0 : (store.lookup(input.siteId, input.videoId, input.epKey)?.cachedBytes ?? 0)
      await enqueueEpisode({
        episodeKey: input.epKey,
        items: todo.map(seg => ({
          url: seg.uri,
          destPath: m3u8SegmentPath(input.videoName, input.videoId, input.epIndex, input.epName, seg.index),
        })),
        onProgress: (done, total, cachedBytes) => {
          const e = store.lookup(input.siteId, input.videoId, input.epKey)
          if (e) {
            e.cachedBytes = resumeBaseBytes + cachedBytes
            e.downloadedSegments = skipSet.size + done
            e.segmentCount = parsed.segments.length
            sampleRateBps(e)
          }
        },
      })
    }

    const manifest = rewriteM3U8(parsed, i => `segments/${String(i).padStart(5, '0')}.ts`)
    await writeTextFile(m3u8LocalManifestPath(input.videoName, input.videoId, input.epIndex, input.epName), manifest)

    await coverPromise

    meta.status = 'completed'
    meta.downloadedSegments = parsed.segments.length
    meta.segmentCount = parsed.segments.length
    meta.completedAt = Date.now()
    meta.interruptReason = null
    await writeEpisodeMeta(metaPath, meta)

    const e = store.lookup(input.siteId, input.videoId, input.epKey)
    if (e) {
      e.status = 'completed'
      e.downloadedSegments = parsed.segments.length
      e.segmentCount = parsed.segments.length
      e.interruptReason = null
    }
  }

  async function downloadHtml(input: DownloadInput): Promise<void> {
    const res = await invoke<{ statusCode: number; data: unknown }>('zplayer:fetch', {
      url: input.playUrl,
      method: 'GET',
      timeout: 20000,
    })
    if (res.statusCode < 200 || res.statusCode >= 300) throw new Error(`HTML HTTP ${res.statusCode}`)
    if (typeof res.data !== 'string') throw new Error('响应不是 HTML 文本')
    const html = res.data
    if (html.length > 5 * 1024 * 1024) throw new Error('HTML 过大 (>5 MiB)')

    const refs = extractResourceRefs(html, input.playUrl)
    if (refs.length > 200) throw new Error('引用资源过多 (>200)')

    const dir = episodeDir(input.videoName, input.videoId, input.epIndex, input.epName)
    const metaPath = episodeMetaPath(input.videoName, input.videoId, input.epIndex, input.epName)
    await ensureDir(dir)
    await ensureDir(`${dir}/_assets`)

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
      totalBytes: html.length,
      startedAt: Date.now(),
      updatedAt: Date.now(),
    }
    await writeEpisodeMeta(metaPath, meta)

    const urlMap: Record<string, string> = {}
    const items = refs.map((ref) => {
      const hash = assetHashForUrl(ref.absoluteUrl)
      urlMap[ref.absoluteUrl] = resolveAssetRelativePath(hash)
      return {
        url: ref.absoluteUrl,
        destPath: htmlAssetPath(input.videoName, input.videoId, input.epIndex, input.epName, hash),
      }
    })

    const coverPromise = ensureShowCover(input.siteId, input.videoId, input.videoName, input.pic)
      .catch((coverErr) => {
        console.warn(`[cache-cover] ${input.epKey} ensureShowCover 异常(不影响整集): ${(coverErr as Error).message}`)
      })

    await enqueueEpisode({
      episodeKey: input.epKey,
      items,
      onProgress: (_done, _total, cachedBytes) => {
        const e = store.lookup(input.siteId, input.videoId, input.epKey)
        if (e) e.cachedBytes = html.length + cachedBytes
      },
    })

    const rewritten = rewriteHtmlRefs(html, urlMap, input.playUrl)
    await writeTextFile(htmlLocalIndexPath(input.videoName, input.videoId, input.epIndex, input.epName), rewritten)

    await coverPromise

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
    const metaPath = episodeMetaPath(e.videoName, e.videoId, e.epIndex, e.epName)
    patchEpisodeMeta(metaPath, { status: 'partial', interruptReason: 'user' })
      .then(() => console.log(`[cache-dl] cancel 写盘 ${epKey}`))
      .catch(err => console.warn(`[cache-dl] cancel 写盘失败（启动校准兜底）: ${err}`))
  }

  /** per-show 批量任务控制器。 */
  interface BatchController {
    cancelled: boolean
    cancelReason: 'user' | null
    cancel: (reason?: 'user') => void
  }

  const batchStates = ref(new Map<string, BatchController>())

  function showKeyOf(siteId: string, videoId: string): string {
    return `${siteId}::${videoId}`
  }

  function isBatchRunning(siteId: string, videoId: string): boolean {
    return batchStates.value.has(showKeyOf(siteId, videoId))
  }

  async function batchDownload(
    inputs: DownloadInput[],
    opts: { concurrency?: number; skipWifiCheck?: boolean; showKey: string },
  ): Promise<Array<{ key: string; ok: boolean; reason?: string }>> {
    const concurrency = Math.min(opts.concurrency ?? 3, inputs.length || 1)
    console.log(`[batch] 开始 showKey=${opts.showKey} inputs=${inputs.length} concurrency=${concurrency}`)

    const net = await networkGuard()
    if (!net.ok) {
      return inputs.map(i => ({ key: i.epKey, ok: false, reason: net.reason }))
    }

    // ① 预创建 queued（仅对 store 里不存在的集）
    for (const input of inputs) {
      const existing = store.lookup(input.siteId, input.videoId, input.epKey)
      if (!existing) {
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
          type: 'm3u8',
          status: 'queued',
          totalBytes: 0,
          cachedBytes: 0,
          startedAt: Date.now(),
          updatedAt: Date.now(),
          lastAccessedAt: Date.now(),
        })
      }
    }

    // ② controller
    const ctrl: BatchController = {
      cancelled: false,
      cancelReason: null,
      cancel: (reason: 'user' = 'user') => {
        ctrl.cancelled = true
        ctrl.cancelReason = reason
        for (const input of inputs) {
          const e = store.lookup(input.siteId, input.videoId, input.epKey)
          if (!e) continue
          if (e.status === 'downloading') {
            downloadQueue.cancel(e.key)
            e.status = 'partial'
            e.interruptReason = 'user'
            const metaPath = episodeMetaPath(e.videoName, e.videoId, e.epIndex, e.epName)
            patchEpisodeMeta(metaPath, { status: 'partial', interruptReason: 'user' })
              .catch(err => console.warn(`[batch] cancel 写盘失败 ${e.key}:`, err))
          }
          else if (e.status === 'queued') {
            store.remove(e.siteId, e.videoId, e.key)
          }
        }
      },
    }
    batchStates.value.set(opts.showKey, ctrl)

    // ③ worker pool
    const results: Array<{ key: string; ok: boolean; reason?: string }> = []
    let idx = 0
    async function worker() {
      while (!ctrl.cancelled && idx < inputs.length) {
        const input = inputs[idx++]
        const existing = store.lookup(input.siteId, input.videoId, input.epKey)
        if (existing && (existing.status === 'downloading' || existing.status === 'completed')) {
          results.push({ key: input.epKey, ok: true, reason: '已在缓存中' })
          continue
        }
        const r = await download(input, { skipNetworkCheck: true, skipWifiCheck: opts.skipWifiCheck })
        results.push({ key: input.epKey, ok: r.ok, reason: r.ok ? undefined : r.reason })
        if (!r.ok) {
          // download() early return（磁盘不足/源不支持）不改 entry 状态，
          // 上面预创建的 queued 占位会残留成"排队中"僵尸，清掉它。
          const zombie = store.lookup(input.siteId, input.videoId, input.epKey)
          if (zombie && zombie.status === 'queued') {
            store.remove(input.siteId, input.videoId, input.epKey)
          }
          if (r.reason && r.reason.includes('磁盘')) ctrl.cancelled = true
        }
      }
    }
    await Promise.all(Array.from({ length: concurrency }, () => worker()))

    batchStates.value.delete(opts.showKey)

    if (ctrl.cancelReason) {
      for (const r of results) {
        if (!r.ok) r.reason = CANCELLED_REASON
      }
    }

    const okCount = results.filter(r => r.ok).length
    console.log(`[batch] 完成 showKey=${opts.showKey} ok=${okCount} 失败=${results.length - okCount} cancelled=${ctrl.cancelled}`)
    return results
  }

  function cancelBatch(siteId: string, videoId: string): void {
    const key = showKeyOf(siteId, videoId)
    batchStates.value.get(key)?.cancel('user')
  }

  function cancelAllBatches(): void {
    for (const ctrl of batchStates.value.values()) {
      ctrl.cancel('user')
    }
  }

  function removeOne(siteId: string, videoId: string, epKey: string): void {
    downloadQueue.cancel(epKey)
    const entry = store.lookup(siteId, videoId, epKey)
    if (!entry) return
    const dir = episodeDir(entry.videoName, entry.videoId, entry.epIndex, entry.epName)
    removeDirRecursively(dir)
    store.remove(siteId, videoId, epKey)
  }

  async function resumeShow(
    siteId: string,
    videoId: string,
  ): Promise<Array<{ key: string; ok: boolean; reason?: string }>> {
    const eps = store.lookupShow(siteId, videoId).filter(e => e.status === 'partial')
    if (!eps.length) return []
    const inputs: DownloadInput[] = eps.map(ep => ({
      siteId: ep.siteId,
      videoId: ep.videoId,
      videoName: ep.videoName,
      epIndex: ep.epIndex,
      epName: ep.epName,
      epKey: ep.key,
      playFlag: ep.playFlag,
      playUrl: ep.playUrl,
      pic: ep.pic,
    }))
    return batchDownload(inputs, {
      concurrency: 3,
      skipWifiCheck: true,
      showKey: showKeyOf(siteId, videoId),
    })
  }

  function removeShow(siteId: string, videoId: string): void {
    cancelBatch(siteId, videoId)
    const eps = store.lookupShow(siteId, videoId)
    if (!eps.length) return
    eps.forEach(e => downloadQueue.cancel(e.key))
    const videoName = eps[0].videoName
    removeDirRecursively(showDir(videoName, videoId))
    store.removeShow(siteId, videoId)
  }

  /** 清空视频缓存 —— 只删视频 show 目录，不动 music/novel/comic 等其他类型。 */
  async function clearAll(): Promise<void> {
    cancelAllBatches()
    const all = store.lookupAll()
    for (const e of all) downloadQueue.cancel(e.key)
    const dirs = new Set<string>()
    for (const e of all) dirs.add(showDir(e.videoName, e.videoId))
    await Promise.all(Array.from(dirs).map(dir => removeDirRecursively(dir)))
    store.clearAll()
  }

  /** 桌面端没有 v1 旧目录，保留空实现便于调用方统一处理。 */
  function cleanupLegacyCache(): void {}

  const entries = computed(() => store.lookupAll())

  /** 剧聚合列表（供缓存主页用）。按 (siteId, videoId) 分组，按 lastAccessedAt 降序。 */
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
          queuedEpisodes: 0,
          totalBytes: 0,
          lastAccessedAt: 0,
        }
        map.set(k, agg)
      }
      agg.totalEpisodes++
      if (e.status === 'completed') agg.completedEpisodes++
      else if (e.status === 'downloading') agg.downloadingEpisodes++
      else if (e.status === 'partial') agg.partialEpisodes++
      else if (e.status === 'queued') agg.queuedEpisodes++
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
    resumeShow,
    clearAll,
    cleanupLegacyCache,
    entries,
    shows,
    batchDownload,
    cancelBatch,
    cancelAllBatches,
    isBatchRunning,
    ensureWifiConfirmed,
  }
}

/** 剧聚合卡片数据。按 (siteId, videoId) 聚合 entries 得到。 */
export interface ShowAgg {
  siteId: string
  videoId: string
  videoName: string
  pic?: string
  totalEpisodes: number
  completedEpisodes: number
  downloadingEpisodes: number
  partialEpisodes: number
  queuedEpisodes: number
  totalBytes: number
  lastAccessedAt: number
}
