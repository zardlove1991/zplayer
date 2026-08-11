/**
 * 启动时核对 video-cache store 与文件系统（桌面端）。
 *
 * 1. store.schemaVersion < EPISODE_META_SCHEMA_VERSION → 扫盘读所有 _meta.json，
 *    从磁盘重建 entries（磁盘是 source of truth；store 持久化只是缓存索引）。
 * 2. schemaVersion 已对 → 快路径：仅按 store 现有 entries 核对目录存在性 + 校准状态。
 */

import { useVideoCacheStore } from '@/stores/video-cache'
import type { CachedEpisode } from '@/stores/video-cache'
import {
  cacheRoot,
  deriveEpisodeKey,
  episodeDir,
  episodeMetaPath,
  EPISODE_META_SCHEMA_VERSION,
  fileExists,
  listDir,
  m3u8LocalManifestPath,
  patchEpisodeMeta,
  reconcileEntry,
  scanAllEpisodeMetas,
} from '@/utils/video-cache'
import type { ScanResult } from '@/utils/video-cache'

function parseSegmentIndices(names: string[]): number[] {
  const out: number[] = []
  const re = /^(\d{5})\.ts$/
  for (const n of names) {
    const m = re.exec(n)
    if (m) out.push(parseInt(m[1], 10))
  }
  return out
}

function scanEpisodeForReconcile(entry: CachedEpisode): Promise<ScanResult> {
  const dir = episodeDir(entry.videoName, entry.videoId, entry.epIndex, entry.epName)
  const manifestPath = m3u8LocalManifestPath(entry.videoName, entry.videoId, entry.epIndex, entry.epName)
  return Promise.all([
    listDir(`${dir}/segments`).then(parseSegmentIndices),
    fileExists(manifestPath),
  ]).then(([segmentIndices, manifestExists]) => ({ segmentIndices, manifestExists }))
}

async function persistReconcileResult(entry: CachedEpisode, result: { meta: any | null; changed: boolean }) {
  if (!result.changed || !result.meta) return
  const metaPath = episodeMetaPath(entry.videoName, entry.videoId, entry.epIndex, entry.epName)
  try {
    await patchEpisodeMeta(metaPath, result.meta)
  }
  catch (err) {
    console.warn(`[cache-reconcile] 校准写盘失败 ${entry.key}: ${err}`)
  }
}

export async function reconcileVideoCacheOnBoot(): Promise<void> {
  const store = useVideoCacheStore()
  store.pruneRemovedKeys()

  console.log(`[cache-reconcile] boot: schemaVersion=${store.schemaVersion}/${EPISODE_META_SCHEMA_VERSION} cacheRoot=${cacheRoot()}`)

  // === 慢路径：版本不对，扫盘重建 ===
  if (store.schemaVersion < EPISODE_META_SCHEMA_VERSION) {
    console.log(`[cache-reconcile] schemaVersion ${store.schemaVersion} < ${EPISODE_META_SCHEMA_VERSION}, 扫盘重建 entries`)
    // 全局缓存统一后，cacheRoot 下还有 music/novel/comic 三个子目录（各自 reconcile 扫），
    // 这里排除它们避免重复扫几千个非视频 _meta.json 拖慢启动。
    const metas = await scanAllEpisodeMetas(cacheRoot(), ['music', 'novel', 'comic'])
    console.log(`[cache-reconcile] 扫到 ${metas.length} 条 _meta.json`)
    const newEntries: Record<string, CachedEpisode> = {}
    for (const meta of metas) {
      // 全局缓存统一后，scan-metas 会扫到 music/novel/comic 的 _meta.json，
      // 视频 reconcile 只处理视频（旧 meta 无 mediaType 视为 video）。
      if ((meta as any).mediaType && (meta as any).mediaType !== 'video') continue

      const epKey = deriveEpisodeKey({ epIndex: meta.epIndex, playFlag: meta.playFlag })
      const makeKey = `${meta.siteId}::${meta.videoId}::${epKey}`
      const entry: CachedEpisode = {
        key: epKey,
        siteId: meta.siteId,
        videoId: meta.videoId,
        videoName: meta.videoName,
        epIndex: meta.epIndex,
        epName: meta.epName,
        playFlag: meta.playFlag,
        playUrl: meta.playUrl,
        pic: meta.pic,
        type: meta.type,
        status: meta.status,
        totalBytes: meta.totalBytes ?? 0,
        cachedBytes: meta.totalBytes ?? 0,
        segmentCount: meta.segmentCount,
        downloadedSegments: meta.downloadedSegments,
        startedAt: meta.startedAt,
        updatedAt: meta.updatedAt,
        lastAccessedAt: meta.updatedAt,
        interruptReason: meta.interruptReason ?? null,
        error: meta.error,
      }
      const result = await reconcileEntry(entry, () => scanEpisodeForReconcile(entry))
      await persistReconcileResult(entry, result)
      if (result.changed) {
        console.log(`[cache-reconcile] 校准 ${makeKey}: ${entry.status} → ${result.entry.status}`)
      }
      newEntries[makeKey] = result.entry
    }
    store.entries = newEntries
    store.schemaVersion = EPISODE_META_SCHEMA_VERSION
    store.updateQuotaWarning()
    return
  }

  // === 快路径：版本对，仅核对目录存在性 ===
  for (const entry of store.lookupAll()) {
    const dir = episodeDir(entry.videoName, entry.videoId, entry.epIndex, entry.epName)
    const exists = await fileExists(dir)
    if (!exists) {
      if (entry.status === 'completed') entry.status = 'corrupted'
      else if (entry.status === 'queued') {
        console.log(`[cache-reconcile] 清理僵尸 queued entry: ${entry.key}`)
        store.remove(entry.siteId, entry.videoId, entry.key)
        continue
      }
      entry.lastAccessedAt = Date.now()
      continue
    }
    const result = await reconcileEntry(entry, () => scanEpisodeForReconcile(entry))
    if (result.changed) {
      await persistReconcileResult(entry, result)
      console.log(`[cache-reconcile] 校准 ${entry.key}: ${entry.status} → ${result.entry.status} (段 ${result.entry.downloadedSegments ?? 0}/${entry.segmentCount ?? '?'})`)
      entry.status = result.entry.status
      entry.downloadedSegments = result.entry.downloadedSegments
      entry.interruptReason = result.entry.interruptReason
      entry.updatedAt = result.entry.updatedAt
    }
    entry.lastAccessedAt = Date.now()
  }
  store.updateQuotaWarning()
}
