// 画质工具（批次 C，对标 LibreTV src/lib/quality.ts + quality-probe.ts:54-80 一级部分）。
//
// 画质信息不在 CMS 搜索接口里，只存在于 m3u8 内部（#EXT-X-STREAM-INF 的 RESOLUTION），
// 因此只能「探测」（拉 master m3u8 解析）或「实测」（播放器解码后读 videoHeight）。
// 本模块只负责这两个来源产出的高度值如何命名、合并与存放，不负责获取
// （探测器在渲染层 apps/desktop/src/utils/quality-probe.ts——m3u8 头 64KB 原生 fetch
//  与 hls.js loader 同一连接形态，不经 shared HttpClient 整包抽象）。
//
// SPS 分片下沉解析（单码率源挖分辨率）是二级，本批不做——单码率源如实显示「未知」。

export type QualitySource = 'probe' | 'play'

export interface QualityEntry {
  /** probe = 解析 m3u8 得到的声明档位；play = 播放器解码实测 */
  from: QualitySource
  /** 短边高度（720P = 1280×720 的 720）。未知（单码率/直链）为 undefined */
  height?: number
  /** 探测失败原因原文（短 TTL 缓存，重试机会）；成功时为空 */
  error?: string
  timestamp: number
}

/** 画质缓存有效期：源站换片源的概率低，30 天内直接复用。 */
export const QUALITY_TTL_MS = 30 * 24 * 60 * 60 * 1000
/** 探测失败结果的缓存有效期：失败多为瞬时（超时/限流/防盗链偶发拒绝），不能当永久结论。 */
export const QUALITY_FAIL_TTL_MS = 2 * 60 * 1000
/** 缓存条目上限（按「源 + 影片」计）：每部剧 × 每个源一条，防无上限膨胀。 */
export const QUALITY_MAX_ENTRIES = 400

/** 缓存键：按「源 + 影片」——同一源的不同剧画质不同，不能按源整体记录。 */
export function qualityKey(siteId: string, vodId: string): string {
  return `${siteId}:${vodId}`
}

/**
 * 条目是否仍在有效期内（唯一判定入口，写入与读取都走这里）。
 *
 * 读取路径也必须过滤：entries 是持久化的，刷新后旧条目直接回到内存；
 * 「测不出」（无 error 的 undefined 高度）按长 TTL 保留——它是要缓存的结论，
 * 否则每次开面板都白探测一遍同一个源；失败（带 error）按短 TTL 淘汰给重试留机会。
 */
export function isQualityEntryFresh(entry: QualityEntry, now = Date.now()): boolean {
  const ttl = entry.error ? QUALITY_FAIL_TTL_MS : QUALITY_TTL_MS
  return now - entry.timestamp < ttl
}

/**
 * 失败原因短标签：徽章上直接显示「未测到·超时」比只藏在 tooltip 里有用——
 * 用户更需要一眼看出「该重试」还是「该换源」。
 */
export function failureReasonLabel(error?: string): string | undefined {
  if (!error) return undefined
  // 传输层失败（请求没送达 / 流中途断）排在「超时」之前：这类文案自带网关超时解释，
  // 先匹配超时会把归因指错
  if (/中断|断开|送达|网关拦截/.test(error)) return '连接中断'
  if (error.includes('超时')) return '超时'
  if (/HTTP (401|403)/.test(error)) return '防盗链'
  // 5xx 多为反代/网关回的错误页，和「源站不给画质」完全不是一回事
  if (/HTTP 5\d\d|\(5\d\d\)/.test(error)) return '网关异常'
  if (error.includes('未找到播放资源')) return '无资源'
  if (error.includes('无效')) return '源无效'
  return undefined
}

/** 超时是唯一值得自动重试的失败：冷启动/CDN 抖动，同一条请求再打一次常能成。 */
export function isRetryableTimeout(error?: string): boolean {
  return !!error && error.includes('超时')
}

/**
 * 档位容差：与档位值的偏差在此比例内才算同一档。
 *
 * 采集站普遍对片源做裁切（1920×1080 → 1924×1040、1920×960 这类），严格
 * 「必须 ≥ 档位值」会把 1040、960 都打成 720P，与用户观感相反。15% 覆盖常见
 * 裁边与等比缩放（960 距 1080 差 11%），又足以挡住反向误判：144 不会被抬成 360P。
 */
const TIER_TOLERANCE = 0.15

/** 档位表：高度 → 标签。 */
const TIERS: ReadonlyArray<readonly [number, string]> = [
  [2160, '4K'],
  [1440, '2K'],
  [1080, '1080P'],
  [720, '720P'],
  [540, '540P'],
  [480, '480P'],
  [360, '360P'],
]

/**
 * 高度 → 展示标签：就近取档。2160 及以上统称 4K（2K/1440 单独一档，避免 1440 被
 * 误标成 1080P）；偏差超过 15% 的按原样展示（如 144 → 144P、240 → 240P）。
 */
export function qualityLabel(height?: number): string | undefined {
  if (!height || height <= 0) return undefined
  let best: readonly [number, string] | undefined
  for (const tier of TIERS) {
    const [value] = tier
    if (Math.abs(value - height) > value * TIER_TOLERANCE) continue
    if (!best || Math.abs(value - height) < Math.abs(best[0] - height)) best = tier
  }
  return best ? best[1] : `${height}P`
}

/**
 * 码率 → 推断高度：部分源站的 master playlist 只给 BANDWIDTH 不给 RESOLUTION。
 * 分层取自常见转码参数，仅供档位标识使用。
 */
export function inferHeightFromBitrate(bandwidth: number): number {
  const tiers: Array<[number, number]> = [
    [20_000_000, 4320],
    [10_000_000, 2160],
    [5_000_000, 1080],
    [3_000_000, 720],
    [1_500_000, 540],
    [800_000, 480],
    [400_000, 360],
  ]
  for (const [bps, height] of tiers) {
    if (bandwidth >= bps) return height
  }
  return 240
}

/**
 * 从 master playlist 文本解析最高档的**短边**高度；非 master（无 STREAM-INF）返回 undefined。
 *
 * 取短边而非第二个数字：档位本就按短边定义（720P = 1280×720 的 720），采集站常把
 * 宽高写反（1280×720 写成 720x1280），按第二个数字取会得到 1280 → 误标成 2K。
 * 只有 BANDWIDTH 的源站按常见转码参数反推高度，与播放器的档位命名口径一致。
 */
export function parseBestHeight(text: string): number | undefined {
  if (!text.includes('#EXT-X-STREAM-INF')) return undefined
  let best: number | undefined
  let pending: { bandwidth: number, height?: number } | undefined
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (line.startsWith('#EXT-X-STREAM-INF')) {
      const bandwidth = Number.parseInt(line.match(/BANDWIDTH=(\d+)/)?.[1] || '0', 10)
      const resolution = line.match(/RESOLUTION=(\d+)x(\d+)/)
      pending = {
        bandwidth,
        height: resolution
          ? Math.min(Number.parseInt(resolution[1]!, 10), Number.parseInt(resolution[2]!, 10))
          : undefined,
      }
      continue
    }
    if (!line || line.startsWith('#') || !pending) continue
    const height = pending.height ?? (pending.bandwidth > 0 ? inferHeightFromBitrate(pending.bandwidth) : undefined)
    if (height && (best === undefined || height > best)) best = height
    pending = undefined
  }
  return best
}

/**
 * 把新结果合并进画质缓存（纯函数）。
 *
 * 三条优先级规则，缺一都会让用户看到错误结论：
 * 1. 实测（play）压过探测（probe）——m3u8 里写的是源站「声明」的档位，解码出来的才是真的；
 * 2. 实测之间取较大值——ABR 起播常先选低档再升档，取最大才不会被起播档位低估；
 * 3. 探测之间，已有明确档位时不被「测不出」抹掉——一次偶发失败不能毁掉已知的好结果。
 */
export function mergeQualityEntries(
  current: Record<string, QualityEntry>,
  incoming: Record<string, QualityEntry>,
  now = Date.now(),
): Record<string, QualityEntry> {
  const next: Record<string, QualityEntry> = {}
  // 过期条目顺带清理
  for (const [key, entry] of Object.entries(current)) {
    if (isQualityEntryFresh(entry, now)) next[key] = entry
  }

  for (const [key, value] of Object.entries(incoming)) {
    const prev = next[key]
    if (prev?.from === 'play') {
      if (value.from !== 'play') continue
      const best = Math.max(prev.height ?? 0, value.height ?? 0)
      next[key] = { from: 'play', height: best || undefined, timestamp: now }
      continue
    }
    if (prev?.from === 'probe' && value.from === 'probe' && prev.height !== undefined && value.height === undefined) {
      continue
    }
    next[key] = value
  }

  const overflow = Object.keys(next).length - QUALITY_MAX_ENTRIES
  if (overflow > 0) {
    const oldest = Object.entries(next)
      .sort((a, b) => a[1].timestamp - b[1].timestamp)
      .slice(0, overflow)
      .map(([key]) => key)
    for (const key of oldest) delete next[key]
  }
  return next
}

// —— 反馈层：徽章四态（纯函数，「该显示什么」与「怎么画」分离以便单测）——

export type QualityBadgeKind = 'loading' | 'value' | 'unknown' | 'failed'

export interface QualityBadgeView {
  kind: QualityBadgeKind
  /** 有档位时的展示文本（4K / 1080P / 720P…）；失败时为「未测到」 */
  label?: string
  /** 失败原因短标签（超时 / 防盗链 / 无资源），供徽章就地展示 */
  reason?: string
  /** tooltip：说明数据来源，或失败原因与下一步该做什么 */
  title: string
  /** 只有「没够着」值得重试；源站本来就不给画质信息，重试多少次都一样 */
  retryable: boolean
}

/**
 * 画质徽章四态。返回 undefined 表示「尚未探测过」——不渲染，
 * 避免把「还没探」画成「未知」，两者对用户的含义完全不同。
 */
export function describeQualityBadge(entry: QualityEntry | undefined, loading = false): QualityBadgeView | undefined {
  if (loading) return { kind: 'loading', title: '正在探测画质…', retryable: false }
  if (!entry) return undefined
  const label = qualityLabel(entry.height)
  if (label) {
    return {
      kind: 'value',
      label,
      title: entry.from === 'play'
        ? `播放实测的真实分辨率（${entry.height}P）`
        : `解析播放列表得到的档位（${entry.height}P）`,
      retryable: false,
    }
  }
  if (entry.error) {
    const reason = failureReasonLabel(entry.error)
    // 不用「失败/不可用」这类否定结论：探测失败只代表这次没测到，
    // 同一个源换个时刻常常能测到（实测也证明了源是可用的）
    return {
      kind: 'failed',
      label: '未测到',
      reason,
      title: `本次没测到画质：${entry.error}。${
        reason === '超时' ? '多半是网络抖动或源站响应慢，点击重试' : '点击可重试，也可以直接播放，播放后会自动记录实测分辨率'
      }`,
      retryable: true,
    }
  }
  return {
    kind: 'unknown',
    title: '单码率或直链，播放列表里没有画质信息；播放一次后会记录实测分辨率',
    retryable: false,
  }
}
