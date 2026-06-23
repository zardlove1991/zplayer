/**
 * 视频缓存入口 composable —— 给详情页/播放页/缓存页面使用。
 *
 * 责任：
 * - 启动下载（判定类型 → 创建目录 → 派发任务到 queue）
 * - 查询状态
 * - 删除单集
 * - 取消下载中
 *
 * 错误处理（补丁 #4）：
 *   第一个分片失败时立即取消整集所有 pending/running job,避免 race condition
 *   导致条目状态卡在 'downloading'。后续 onDone/onError 用 `cancelled` 标志兜底。
 *
 * 不直接触碰 plus.io 文件系统（除通过 queue 移动文件）。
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
  playUrl: string
}

function ensureDir(path: string): Promise<void> {
  // #ifdef APP-PLUS
  return new Promise((resolve, reject) => {
    plus.io.resolveLocalFileSystemURL(
      path,
      () => resolve(),
      () => {
        // 不存在则创建
        plus.io.resolveLocalFileSystemURL(
          '_doc/',
          (root: any) => {
            const segs = path.replace(/^_doc\//, '').split('/')
            let cur = root
            const next = (i: number) => {
              if (i >= segs.length) {
                resolve()
                return
              }
              cur.getDirectory(
                segs[i],
                { create: true, exclusive: false },
                (dir: any) => { cur = dir; next(i + 1) },
                (err: any) => reject(new Error(`mkdir ${segs[i]} failed: ${err.message || err}`)),
              )
            }
            next(0)
          },
          (err: any) => reject(new Error(`resolve _doc failed: ${err.message || err}`)),
        )
      },
    )
  })
  // #endif
  return Promise.resolve()
}

async function writeTextFile(path: string, content: string): Promise<void> {
  // #ifdef APP-PLUS
  return new Promise((resolve, reject) => {
    plus.io.resolveLocalFileSystemURL(
      path,
      (entry: any) => {
        entry.createWriter(
          (writer: any) => {
            writer.onwrite = () => resolve()
            writer.onerror = (e: any) => reject(new Error(`write ${path} failed: ${e}`))
            writer.write(new Blob([content], { type: 'text/plain' }))
          },
          (err: any) => reject(new Error(`createWriter failed: ${err.message || err}`)),
        )
      },
      (err: any) => reject(new Error(`resolveLocalFileSystemURL ${path} failed: ${err.message || err}`)),
    )
  })
  // #endif
  return Promise.resolve()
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
      type: detected,
      status: 'downloading',
      totalBytes: 0,
      cachedBytes: 0,
      startedAt: Date.now(),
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
      const e = store.lookup(input.siteId, input.videoId, input.epKey)
      if (e) {
        // 若 onError 已经标了 partial,这里不要再覆盖
        if (e.status !== 'partial') {
          e.status = 'failed'
          e.error = (err as Error).message
        }
      }
      return { ok: false, reason: (err as Error).message }
    }
  }

  async function downloadM3U8(input: DownloadInput): Promise<void> {
    // 1. 抓取 m3u8 文本（uni.request 走文本路径,proxyUrl 适配）
    const res: any = await new Promise((resolve, reject) => {
      uni.request({ url: input.playUrl, success: resolve, fail: reject })
    })
    if (res.statusCode < 200 || res.statusCode >= 300) throw new Error(`m3u8 HTTP ${res.statusCode}`)
    const text: string = res.data
    const parsed = parseM3U8(text, input.playUrl)
    if (!parsed.isVOD) throw new Error('直播流不支持缓存')
    if (parsed.segments.some(s => s.hasKey)) throw new Error('加密流不支持缓存')
    if (parsed.segments.length === 0 || parsed.segments.length > 5000) throw new Error('段数异常')

    const dir = episodeDir(input.siteId, input.videoId, input.epKey, 'm3u8')
    await ensureDir(dir)
    await ensureDir(`${dir}/segments`)

    // 2. 入队分片(补丁 #4:race condition 修复)
    let cachedBytes = 0
    let done = 0
    let firstError: Error | null = null
    let cancelled = false

    await new Promise<void>((resolve, reject) => {
      const total = parsed.segments.length
      parsed.segments.forEach((seg) => {
        const dest = m3u8SegmentPath(input.siteId, input.videoId, input.epKey, seg.index)
        downloadQueue.enqueue({
          episodeKey: input.epKey,
          url: seg.uri,
          destPath: dest,
          onDone: (bytes) => {
            if (cancelled) return
            cachedBytes += bytes
            done++
            const e = store.lookup(input.siteId, input.videoId, input.epKey)
            if (e) {
              e.cachedBytes = cachedBytes
              e.downloadedSegments = done
              e.segmentCount = total
            }
            if (done === total && !firstError) resolve()
          },
          onError: (err) => {
            if (cancelled || firstError) return
            firstError = err
            cancelled = true
            // 立即取消整集所有 pending/running job
            downloadQueue.cancel(input.epKey)
            const e = store.lookup(input.siteId, input.videoId, input.epKey)
            if (e) {
              e.status = 'partial'
              e.error = err.message
            }
            reject(err)
          },
        })
      })
    })

    // 3. 写本地 m3u8
    const manifest = rewriteM3U8(parsed, i => `segments/${String(i).padStart(5, '0')}.ts`)
    await writeTextFile(m3u8LocalManifestPath(input.siteId, input.videoId, input.epKey), manifest)

    // 4. 标完成
    const e = store.lookup(input.siteId, input.videoId, input.epKey)
    if (e) {
      e.status = 'completed'
      e.totalBytes = cachedBytes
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

    const dir = episodeDir(input.siteId, input.videoId, input.epKey, 'html')
    await ensureDir(dir)
    await ensureDir(`${dir}/_assets`)

    // 2. 入队资源抓取(补丁 #4:race condition 修复)
    let cachedBytes = res.data.length
    let done = 0
    let firstError: Error | null = null
    let cancelled = false
    const urlMap: Record<string, string> = {}

    await new Promise<void>((resolve, reject) => {
      if (refs.length === 0) { resolve(); return }
      refs.forEach((ref) => {
        const hash = assetHashForUrl(ref.absoluteUrl)
        const dest = htmlAssetPath(input.siteId, input.videoId, input.epKey, hash)
        urlMap[ref.absoluteUrl] = resolveAssetRelativePath(hash)
        downloadQueue.enqueue({
          episodeKey: input.epKey,
          url: ref.absoluteUrl,
          destPath: dest,
          onDone: (bytes) => {
            if (cancelled) return
            cachedBytes += bytes
            done++
            const e = store.lookup(input.siteId, input.videoId, input.epKey)
            if (e) e.cachedBytes = cachedBytes
            if (done === refs.length && !firstError) resolve()
          },
          onError: (err) => {
            if (cancelled || firstError) return
            firstError = err
            cancelled = true
            downloadQueue.cancel(input.epKey)
            const e = store.lookup(input.siteId, input.videoId, input.epKey)
            if (e) {
              e.status = 'partial'
              e.error = err.message
            }
            reject(err)
          },
        })
      })
    })

    // 3. 改写并写 index.html
    const rewritten = rewriteHtmlRefs(res.data, urlMap, input.playUrl)
    await writeTextFile(htmlLocalIndexPath(input.siteId, input.videoId, input.epKey), rewritten)

    // 4. 标完成
    const e = store.lookup(input.siteId, input.videoId, input.epKey)
    if (e) {
      e.status = 'completed'
      e.totalBytes = cachedBytes
    }
  }

  function cancel(siteId: string, videoId: string, epKey: string): void {
    downloadQueue.cancel(epKey)
    const e = store.lookup(siteId, videoId, epKey)
    if (e) e.status = 'partial'
  }

  function removeOne(siteId: string, videoId: string, epKey: string): void {
    downloadQueue.cancel(epKey)
    const dir = episodeDir(siteId, videoId, epKey, store.lookup(siteId, videoId, epKey)?.type || 'm3u8')
    // 异步删目录（不阻塞 store）
    // #ifdef APP-PLUS
    plus.io.resolveLocalFileSystemURL(
      dir,
      (entry: any) => {
        entry.removeRecursively(
          () => { /* ok */ },
          (err: any) => console.warn('[video-cache] remove dir failed:', err.message || err),
        )
      },
      () => { /* 目录不存在也 ok */ },
    )
    // #endif
    store.remove(siteId, videoId, epKey)
  }

  function clearAll(): void {
    const root = '_doc/zplayer-cache-video'
    // #ifdef APP-PLUS
    plus.io.resolveLocalFileSystemURL(
      root,
      (entry: any) => {
        entry.removeRecursively(
          () => { /* ok */ },
          (err: any) => console.warn('[video-cache] clear all failed:', err.message || err),
        )
      },
      () => { /* 不存在也 ok */ },
    )
    // #endif
    store.clearAll()
  }

  return {
    isSupported,
    download,
    cancel,
    removeOne,
    clearAll,
  }
}