/**
 * 启动校准:对单个 entry 扫盘校准真实状态。
 *
 * 段文件是 source of truth —— _meta.json 的 status / downloadedSegments 可能因为
 * app 被杀而卡在旧值,启动时用段文件实际存在性校准。
 *
 * 详见 docs/superpowers/specs/2026-07-27-video-cache-resume-design.md 章节 6。
 */
import type { CachedEpisode } from '@/stores/video-cache'
import type { EpisodeMeta } from './fs'

export interface ScanResult {
  /** segments/ 目录下的段 index 列表(m3u8 用)。HTML 类型调用方返回空数组。 */
  segmentIndices: number[]
  /** manifest.m3u8 是否存在(m3u8 用)。HTML 类型返回 false。 */
  manifestExists: boolean
}

export interface ReconcileResult {
  /** 校准后的 entry(写回 store) */
  entry: CachedEpisode
  /** 校准后的 meta(写回 _meta.json)。null=未改 */
  meta: EpisodeMeta | null
  /** 是否有变化(changed=false 时调用方跳过写盘,避免无谓 IO) */
  changed: boolean
}

/**
 * 校准单个 entry。scanFn 是 thunk(调用方在闭包里处理 episodeDir,保持本函数纯)。
 *
 * 规则:
 * - HTML:scanFn 不调用;status=downloading → partial(孤儿降级);其它不动
 * - m3u8:scanFn 扫 segments/ + 检查 manifest
 *   - 段数 = 总段数 + manifest 存在 → completed(被杀在"下完段、写 completed"窗口)
 *   - 段数 = 总段数 + manifest 缺失 → partial(manifest 没写,播放会失败;用户点继续时 downloadM3U8 补写)
 *   - 0 < 段数 < 总段数 → partial + 校准 downloadedSegments
 *   - 段数 = 0 + 原 downloading → partial(孤儿降级,interruptReason 默认 network)
 *   - segmentCount 未存(total=0) + 磁盘有段 → partial(用户强杀在 fetchMediaPlaylist 期间,
 *     entry.segmentCount 还没设,持久化是 undefined;扫盘发现段已下,但 reconcile 不知道总段数)
 *   - 段数 = 0 + 原 failed/corrupted → 保留(changed=false)
 *   - 任何剩下的 fallthrough(只要 status=downloading)→ partial(孤儿降级兜底;completed 已在上面处理)
 * - 已一致(completed 不变 / partial 段数已对)→ changed=false
 */
export async function reconcileEntry(
  entry: CachedEpisode,
  scanFn: () => Promise<ScanResult>,
): Promise<ReconcileResult> {
  // HTML 类型:不扫盘
  if (entry.type === 'html') {
    if (entry.status === 'downloading') {
      return buildResult(entry, { status: 'partial', interruptReason: 'network' })
    }
    return { entry, meta: null, changed: false }
  }

  // m3u8 类型:扫盘
  const total = entry.segmentCount ?? 0
  const { segmentIndices, manifestExists } = await scanFn()
  const downloaded = segmentIndices.length

  // 段全在 + manifest 存在 → completed
  if (total > 0 && downloaded === total && manifestExists) {
    if (entry.status === 'completed') {
      return { entry, meta: null, changed: false }
    }
    return buildResult(entry, { status: 'completed', interruptReason: null })
  }

  // partial 的情况:段全在-manifest / 段部分 / 孤儿 downloading(段 0 或段部分)
  const isPartialCase
    = (downloaded > 0 && downloaded < total)
    || (downloaded === total && !manifestExists)
    || (entry.status === 'downloading' && (downloaded === 0 || downloaded < total))

  if (isPartialCase) {
    // 已经是 partial + 段数一致 → 不变
    if (entry.status === 'partial' && (entry.downloadedSegments ?? 0) === downloaded) {
      return { entry, meta: null, changed: false }
    }
    return buildResult(entry, {
      status: 'partial',
      downloadedSegments: downloaded,
      interruptReason: (entry.interruptReason ?? 'network') as EntryPatch['interruptReason'],
    })
  }

  // segmentCount 未持久化(total=0)但磁盘有段 —— 用户强杀在 fetchMediaPlaylist 期间,
  // entry.segmentCount 还没设就被 persist 写入;扫盘发现段已下但 reconcile 不知道总段数。
  // 三个 isPartialCase 都进不来,这里补一个孤儿降级分支。
  if (total === 0 && downloaded > 0) {
    return buildResult(entry, {
      status: 'partial',
      downloadedSegments: downloaded,
      interruptReason: (entry.interruptReason ?? 'network') as EntryPatch['interruptReason'],
    })
  }

  // 兜底:任何 fallthrough,只要 status=downloading 一定降级 partial(completed 已在上面
  // line 59-64 走完,进不到这里;剩的就是真孤儿)—— 2026-07-27 用户反馈"强杀后卡片还显示
  // 下载中,得手动点暂停再继续",说明某些边界 case 漏到了这里。
  if (entry.status === 'downloading') {
    return buildResult(entry, {
      status: 'partial',
      downloadedSegments: downloaded,
      interruptReason: (entry.interruptReason ?? 'network') as EntryPatch['interruptReason'],
    })
  }

  // 段 0 + failed/corrupted → 保留
  return { entry, meta: null, changed: false }
}

interface EntryPatch {
  status: CachedEpisode['status']
  downloadedSegments?: number
  interruptReason: 'user' | 'network' | null
}

function buildResult(entry: CachedEpisode, patch: EntryPatch): ReconcileResult {
  const now = Date.now()
  const newEntry: CachedEpisode = {
    ...entry,
    status: patch.status,
    downloadedSegments: patch.downloadedSegments ?? entry.downloadedSegments,
    interruptReason: patch.interruptReason,
    updatedAt: now,
  }
  return { entry: newEntry, meta: toMeta(newEntry), changed: true }
}

/** 从 entry 镜像出 _meta.json 内容(只含 _meta.json 字段)。 */
function toMeta(entry: CachedEpisode): EpisodeMeta {
  return {
    schemaVersion: 1,
    siteId: entry.siteId,
    videoId: entry.videoId,
    videoName: entry.videoName,
    epIndex: entry.epIndex,
    epName: entry.epName,
    playFlag: entry.playFlag,
    playUrl: entry.playUrl,
    pic: entry.pic,
    type: entry.type,
    status: entry.status as EpisodeMeta['status'],
    totalBytes: entry.totalBytes,
    segmentCount: entry.segmentCount,
    downloadedSegments: entry.downloadedSegments,
    startedAt: entry.startedAt,
    completedAt: entry.status === 'completed' ? entry.updatedAt : undefined,
    updatedAt: entry.updatedAt,
    interruptReason: (entry.interruptReason ?? null) as EpisodeMeta['interruptReason'],
    error: entry.error,
  }
}
