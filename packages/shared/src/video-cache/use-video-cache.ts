/**
 * 视频缓存入口 composable —— C11 收编唯一实现（desktop 骨架 + mobile 增量）。
 *
 * 责任:
 * - 启动下载(判定类型 → 创建目录 → 派发任务 → 写清单/索引)
 * - 查询状态 / 单集取消 / 整剧删除 / 批量下载
 * - scope A 流量保护确认 / scope B 网络切换暂停（pauseAllForWifi）
 * - 剧聚合展示数据
 *
 * 结构说明（设计定稿 C11 推荐方案）：
 * - 骨架取 desktop 版；mobile 的 pauseAllForWifi / BatchController.cancel('user'|'wifi') /
 *   模块级 batchStates（修跨实例取消失灵）并入了骨架。
 * - desktop 独有的行为修复随迁（mobile 原版没有，均有审计编号）：
 *   ① wipedBytes + 段 URI 变化无条件删目录重下（downloadM3U8，2026-09 审计 3.5）
 *   ② batch worker 失败后清理 queued 僵尸（2026-09 审查）
 *   ③ clearAll 停批量 + 逐剧删（只删视频 show 目录，不动 music/novel/comic 子根
 *      —— mobile 旧版整根删会连带删掉音乐/小说/漫画缓存，本版随之修复）
 *   ④ networkGuard 带 navigator.onLine 检查（typeof 守卫随行）
 *   ⑤ CANCELLED_REASON 文案统一为 '用户已取消'（原 desktop 'cancelled'）
 * - IO 全走 fsIo/httpIo/networkIo/ui 注入（platform.ts），shared 源码零 #ifdef。
 *
 * 文件 IO 与集级下载协调: fs-core / queue / enqueue（本包）。
 */

import { computed, ref } from 'vue'
import { useSettingStore } from '../video'
import { getVideoCachePlatform } from './platform'
import { useVideoCacheStore } from './stores/video-cache'
import type { CachedEpisode, EpisodeMeta } from './types'
import type { ParsedM3U8 } from './m3u8'
import { detectCacheType } from './probe'
import { parallelWithLimit } from '../core/concurrency'
import { parseM3U8, rewriteM3U8 } from './m3u8'
import { filterAdsFromM3u8 } from './ad-filter'
import { extractResourceRefs, rewriteHtmlRefs } from './html'
import {
  ensureDir,
  listDir,
  parseSegmentIndices,
  readEpisodeMeta,
  removeDirRecursively,
  writeEpisodeMeta,
  writeTextFile,
} from './fs-core'
import { patchEpisodeMeta } from './persist'
import { downloadQueue } from './queue'
import { enqueueEpisode } from './enqueue'
import { ensureShowCover } from './cover'
import { getCurrentNetworkType, isMetered } from './network'
import {
  EPISODE_META_SCHEMA_VERSION,
  assetHashForUrl,
  episodeDir,
  episodeMetaPath,
  htmlAssetPath,
  htmlLocalIndexPath,
  m3u8LocalManifestPath,
  m3u8SegmentPath,
  resolveAssetRelativePath,
  showDir,
} from './paths'

interface DownloadInput {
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

/** master → media playlist 解析的最大递归层数。
 *  限制为 2 是因为正常 CDN 不会 master→master→media；超限多半是死循环或重定向环。 */
const MASTER_RESOLVE_MAX_DEPTH = 2

/** 抓 playUrl 源文本（m3u8 / HTML）。走 httpIo 注入：desktop zplayer:fetch IPC /
 *  mobile uni.request。15s 超时语义为 desktop 原值。 */
async function fetchPlayText(playUrl: string): Promise<string> {
  const res = await getVideoCachePlatform().httpIo.fetchText(playUrl, 15000)
  if (res.statusCode < 200 || res.statusCode >= 300) throw new Error(`HTTP ${res.statusCode}`)
  if (typeof res.data !== 'string') throw new Error('响应不是文本')
  return res.data
}

/**
 * 抓 playUrl 并返回真正的 media playlist（已解析）。
 *
 * - 普通 media playlist：fetch + parseM3U8 后直接返回（允许 `#EXT-X-PLAYLIST-TYPE:VOD` 或 `#EXT-X-ENDLIST`）
 * - master playlist：按 BANDWIDTH 选最大变体 fetch + parse；如返回的仍是 master 再解析一次（深度受限）
 * - 其它：抛错由调用方处理
 */
async function fetchMediaPlaylist(playUrl: string, depth = 0): Promise<ParsedM3U8> {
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

  // VOD 判定：EXT-X-ENDLIST 或 EXT-X-PLAYLIST-TYPE:VOD 都算；
  // 否则按直播流拒绝（包含 EVENT —— event 流段数会随事件推进增长，缓存非稳定资源）
  if (!parsed.isVOD) {
    throw new Error('直播流不支持缓存')
  }
  return parsed
}

/**
 * 速率采样（EMA 平滑）。每次 onProgress 调一次。dt 至少 0.3s 才重新算瞬时速率 ——
 * 段下载频率 100-500ms 不等，短窗口内 cachedBytes delta 太小会产生抖动尖刺。
 * α=0.4 让最近 1-2 秒的权重更高（EMA 半衰期 ~1.4s）。
 * entry 字段会被 reactive 化，UI 直接读 recentSpeedBps 渲染；下载完成/失败时
 * 不需要清零，CacheItem 只在 status='downloading' 时显示。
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

/** per-show 批量任务控制器（模块级 batchStates 消费）。 */
export interface BatchController {
  cancelled: boolean
  /** 取消来源;null=未被取消(或因磁盘不足自停)。用于把结果 reason 归一成 CANCELLED_REASON */
  cancelReason: 'user' | 'wifi' | null
  cancel: (reason?: 'user' | 'wifi') => void
}

/**
 * 「用户主动取消」的统一 reason 文案 —— UI 层约定:见到这个 reason 就**不 toast**
 * (用户自己点的取消,ShowCard/CacheItem 已给过反馈,再弹一次是噪音)。
 *
 * 必须归一:queue.cancel 抛的是 `new Error('cancelled')`,原样透到 toast 会显示
 * 英文 "cancelled"(2026-07-29 用户反馈"取消批量下载会有提示 cancelled 出来")。
 * C11 收编取 mobile 值 '用户已取消'（desktop 旧值 'cancelled' 随之统一，行为修复⑤）。
 */
export const CANCELLED_REASON = '用户已取消'

/**
 * per-show 批量任务控制器表。showKey = `${siteId}::${videoId}`
 * ⚠️ 必须是模块级(useVideoCache 函数体外)—— C11 收编自 mobile（行为修复⑥，修
 * desktop 跨实例取消失灵）：App.vue / detail / ShowCard 各自调 useVideoCache() 拿到
 * 不同函数实例,但 batchStates 跨调用共享,才能让 cancelAllBatches(App.vue 调)操作到
 * batchDownload(detail 注册)的 controller。
 *
 * 必须是 ref<Map>,不是普通 Map:ShowCard 的 `hasActiveBatch = computed(() => isBatchRunning(...))`
 * 依赖 track batchStates 的 .has()。普通 Map 的 set/delete 不会触发 reactive 依赖,
 * computed 缓存会"卡死"在首次求值状态 —— batchStates 空时打开页面 → 按钮永远不显示;
 * batchStates 非空时打开页面 → 按钮永远显示。前者坑最致命(2026-07-28 用户报"批量取消按钮都
 * 不见了")。改 ref<Map> 后所有 .value.set/.delete/.has 都触发响应式,computed 正确重算。
 */
const batchStates = ref(new Map<string, BatchController>())

function showKeyOf(siteId: string, videoId: string): string {
  return `${siteId}::${videoId}`
}

export function useVideoCache() {
  const store = useVideoCacheStore()

  function isSupported(): boolean {
    return getVideoCachePlatform().isSupported()
  }

  /**
   * scope A 流量保护一次确认。返回 true=允许下载(WiFi / 开关 OFF / 移动网络已确认);
   * false=用户取消。批量入口(详情页 / ShowCard)调一次,之后逐集 download 走 skipWifiCheck。
   * 确认弹窗走 ui 注入：desktop 注入恒 true（不计费流量，语义不变），mobile 弹 uni.showModal。
   */
  async function ensureWifiConfirmed(): Promise<boolean> {
    const settingStore = useSettingStore()
    if (!settingStore.wifiOnlyDownload) return true
    const networkType = await getCurrentNetworkType()
    if (!isMetered(networkType)) return true
    return getVideoCachePlatform().ui.confirmMeteredDownload()
  }

  /**
   * 入口网络 guard（desktop 版：带 navigator.onLine 检查，typeof 守卫随行）。
   * `networkType === 'none'` 直接 reject 避免穿透到 HEAD 失败 → "当前源不支持缓存"
   * 误导文案。移动网络(4g/5g)不归这里管,scope A 的 ensureWifiConfirmed 单独走流量
   * 保护弹窗；unknown 视作通(让 HEAD 自己报错,避免误伤网络探测偶发抖动)。
   */
  async function networkGuard(): Promise<{ ok: true } | { ok: false, reason: string }> {
    const networkType = await getCurrentNetworkType()
    if (networkType === 'none' || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      return { ok: false, reason: '无网络,请检查网络后重试' }
    }
    return { ok: true }
  }

  async function download(
    input: DownloadInput,
    opts?: { skipWifiCheck?: boolean, skipNetworkCheck?: boolean },
  ): Promise<{ ok: true } | { ok: false, reason: string }> {
    if (!isSupported()) return { ok: false, reason: '当前平台不支持视频缓存' }

    // === 入口网络 guard: 完全无网络早 fail,避免穿透到 HEAD 失败 → "当前源不支持缓存" 误导 ===
    // 批量场景 skipNetworkCheck:true 跳过,由 batchDownload 入口兜一次(避免每集重复探测)
    if (!opts?.skipNetworkCheck) {
      const net = await networkGuard()
      if (!net.ok) return net
    }

    // === scope A: WiFi-only 流量保护(批量场景 skipWifiCheck:true 跳过,由入口 ensureWifiConfirmed 兜一次) ===
    if (!opts?.skipWifiCheck) {
      if (!await ensureWifiConfirmed()) {
        return { ok: false, reason: CANCELLED_REASON }
      }
    }
    // 防御性 resume(scope B 用 cancel 不清 queue.paused,但 pause 粘性会让 tick 不拉 job → 卡死)
    downloadQueue.resume()

    // 续下入口清除上次取消标记。clearCancellation 必须在这里而非 enqueueEpisode 里——
    // cancel 可能在 downloadM3U8 探测阶段（enqueue 之前）触发，enqueueEpisode 若再 clear
    // 会把刚记下的取消标记清掉，导致暂停无效。
    downloadQueue.clearCancellation(input.epKey)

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

    // 创建占位 entry —— 续下场景必须保留 partial 状态下已有的累计字段,
    // 否则 store.upsert 的覆盖式赋值(entries.value[k] = entry)会把它们清零:
    //   1) cachedBytes=0 → 后续 downloadM3U8 / downloadHtml 的 resumeBaseBytes 从 0 算,
    //      卡片"视频大小"从 0 重新累加(2026-07-27 用户反馈断点续下时大小从 0 开始)。
    //   2) downloadedSegments / segmentCount 被清 → 进度条闪回到 0/N(扫盘后 onProgress
    //      会用真实扫盘结果覆盖,所以传不传不影响最终态,但传更直观)
    //   3) startedAt 被改写 → "已开始下载"计时器错误重置,排序时间错乱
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
      // 同步写 _meta.json（读 → patch → 写）。写失败静默 fallback（启动校准兜底）。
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
      // 主动中断(cancel() 写 interruptReason='user',流量保护写 'wifi';queue 抛的是英文
      // 'cancelled')→ 归一成 CANCELLED_REASON,UI 层见到它就静默,不把内部错误文案 toast 出来。
      // 'wifi' 分支随 pauseAllForWifi 收编（mobile 原语义，desktop 旧版只认 'user'）。
      const aborted = e?.interruptReason === 'user' || e?.interruptReason === 'wifi'
      return { ok: false, reason: aborted ? CANCELLED_REASON : (err as Error).message }
    }
  }

  async function downloadM3U8(input: DownloadInput): Promise<void> {
    console.log(`[cache-dl] downloadM3U8 入口: ${input.epKey} pic=${input.pic ? '有' : '空'}`)
    // 1. 抓源文本 —— master playlist 自动解析到 media playlist。
    const parsed = await fetchMediaPlaylist(input.playUrl)

    if (parsed.segments.some(s => s.hasKey)) throw new Error('加密流不支持缓存')
    if (parsed.segments.length === 0 || parsed.segments.length > 5000) throw new Error('段数异常')

    // 提前同步 segmentCount 到 store entry,让 UI 进度条立刻显示 "0/N" 而不是等首段下完。
    const e0 = store.lookup(input.siteId, input.videoId, input.epKey)
    if (e0) e0.segmentCount = parsed.segments.length

    const dir = episodeDir(input.videoName, input.videoId, input.epIndex, input.epName)
    const metaPath = episodeMetaPath(input.videoName, input.videoId, input.epIndex, input.epName)
    console.log(`[cache-dl] ${input.epKey} ensureDir start`)
    await ensureDir(dir)
    await ensureDir(`${dir}/segments`)
    console.log(`[cache-dl] ${input.epKey} ensureDir done`)

    // 2. 写 _meta.json(status=downloading)——磁盘 source of truth,启动扫盘靠它重建 store。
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
    // 3. 续下判定:对比新 m3u8 与 _meta.json 里的 segmentUris。顺序不能反：先写后读会
    //    读到刚写入的自己 → resume 恒 true，远端段变化时无法删目录重下。
    console.log(`[cache-dl] ${input.epKey} readEpisodeMeta start`)
    const prevMeta = await readEpisodeMeta(metaPath)
    console.log(`[cache-dl] ${input.epKey} readEpisodeMeta done: ${prevMeta ? `status=${prevMeta.status} segUris=${prevMeta.segmentUris?.length ?? 0}` : 'null'}`)
    await writeEpisodeMeta(metaPath, meta)
    let resume = false
    if (prevMeta && prevMeta.segmentUris && prevMeta.segmentUris.length === parsed.segments.length) {
      const same = parsed.segments.every((s, i) => s.uri === prevMeta.segmentUris![i])
      if (same) resume = true
    }
    // 行为修复①（desktop→mobile，2026-09 审计 3.5）：段列表与上次不一致(上游换源/换切片)
    // 时，无论上次是否 downloading 中断都删目录全量重下 —— 否则下方 scanDownloadedSegments
    // 按序号 skip 旧段，新旧两版切片拼接成坏视频。resume=true(段列表一致)才走续下；
    // 旧版 meta 无 segmentUris 同样无法保证一致，统一重下。（mobile 旧版只对
    // prevMeta.status !== 'downloading' 删目录，已随收编归一为无条件删。）
    let wipedBytes = false
    if (!resume && prevMeta) {
      console.log(`[cache-dl] ${input.epKey} segmentUri 变化,删除旧目录全量重下`)
      await removeDirRecursively(dir)
      await ensureDir(dir)
      await ensureDir(`${dir}/segments`)
      await writeEpisodeMeta(metaPath, meta)
      // 删目录重下时 store 里残留的旧 cachedBytes 必须归零 —— 否则 resumeBaseBytes 取旧值,
      // UI/totalBytes 显示 = 旧目录字节 + 新下载字节的虚高值(2026-09 审查 P1-2)
      wipedBytes = true
    }

    // 4. 扫盘跳过已下段:扫描 segments/ 目录里实际存在的段文件。
    console.log(`[cache-dl] ${input.epKey} scanSegments start`)
    const existing = await scanDownloadedSegments(dir)
    const skipSet = new Set(existing)
    const todo = parsed.segments.filter(seg => !skipSet.has(seg.index))
    console.log(`[cache-dl] ${input.epKey} 总 ${parsed.segments.length} 段,已下 ${skipSet.size} 段,需下 ${todo.length} 段`)

    // 触发封面下载(并行,不阻塞视频分片下载)。完成后用 coverPromise 兜底 await,
    // 确保整集完成时封面也已落盘（失败 swallow,不阻塞 status=completed 写入）。
    const coverPromise = ensureShowCover(input.siteId, input.videoId, input.videoName, input.pic)
      .catch((coverErr) => {
        console.warn(`[cache-cover] ${input.epKey} ensureShowCover 异常(不影响整集): ${(coverErr as Error).message}`)
      })

    // 5. 入队分片(集级 race condition 由 enqueueEpisode 处理)
    if (todo.length > 0) {
      // 续下场景: entry.cachedBytes 是上一会话下完的累计字节(可能来自 store 持久化或启动扫盘
      // 重建)。enqueueEpisode 的 onProgress 给的 cachedBytes 只累加本次入队 job 的字节(从 0
      // 起),直接覆盖会把上次会话的字节清零 → 卡片上"视频大小"从 0 重新算。必须把初始快照
      // 加上本次累计,保证断断续续下完的总字节数连续累计。
      const resumeBaseBytes = wipedBytes ? 0 : (store.lookup(input.siteId, input.videoId, input.epKey)?.cachedBytes ?? 0)
      await enqueueEpisode({
        episodeKey: input.epKey,
        items: todo.map(seg => ({
          url: seg.uri,
          destPath: m3u8SegmentPath(input.videoName, input.videoId, input.epIndex, input.epName, seg.index),
        })),
        // VOD 段内容稳定（同 URL 同字节），失败保留 .part 供队列重试/用户续下 Range 续传
        keepPart: true,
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

    // 6. 写本地清单(manifest.m3u8) 供播放器直接加载。段引用必须用 `segments/00000.ts`
    //    (子目录 + 无前缀),跟 m3u8SegmentPath 落盘路径完全一致 —— 之前用
    //    `segments00000.ts`(无 / + 前缀)导致 HLS 播放器找不到段。
    const manifest = rewriteM3U8(parsed, i => `segments/${String(i).padStart(5, '0')}.ts`)
    const sampleSegRef = `segments/${String(parsed.segments[0]?.index ?? 0).padStart(5, '0')}.ts`
    console.log(`[cache-dl] ${input.epKey} 写 manifest (段引用示例: ${sampleSegRef}, 共 ${parsed.segments.length} 段)`)
    await writeTextFile(m3u8LocalManifestPath(input.videoName, input.videoId, input.epIndex, input.epName), manifest)

    // 7. 等封面下载完成(并行已启动,这里只是兜底 await)
    await coverPromise

    // 8. 更新 _meta.json status=completed + 标 store entry 完成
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
    // 1. 抓 HTML（desktop 20s 超时语义原值；mobile uni.request 不支持超时参数，忽略之）
    const res = await getVideoCachePlatform().httpIo.fetchText(input.playUrl, 20000)
    if (res.statusCode < 200 || res.statusCode >= 300) throw new Error(`HTML HTTP ${res.statusCode}`)
    if (typeof res.data !== 'string') throw new Error('响应不是 HTML 文本')
    const html = res.data
    // 字符数上限 5 MiB(中文 utf-8 约 1.6 MiB 字节,足够大多数嵌入页)
    if (html.length > 5 * 1024 * 1024) throw new Error('HTML 过大 (>5 MiB)')

    const refs = extractResourceRefs(html, input.playUrl)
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
      totalBytes: html.length,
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

    // 触发封面下载(并行,不阻塞资源抓取)
    const coverPromise = ensureShowCover(input.siteId, input.videoId, input.videoName, input.pic)
      .catch((coverErr) => {
        console.warn(`[cache-cover] ${input.epKey} ensureShowCover 异常(不影响整集): ${(coverErr as Error).message}`)
      })

    await enqueueEpisode({
      episodeKey: input.epKey,
      items,
      // 站点静态资源（js/css/图片）内容稳定，同段下载语义
      keepPart: true,
      onProgress: (_done, _total, cachedBytes) => {
        const e = store.lookup(input.siteId, input.videoId, input.epKey)
        if (e) e.cachedBytes = html.length + cachedBytes
      },
    })

    // 5. 改写并写 index.html
    const rewritten = rewriteHtmlRefs(html, urlMap, input.playUrl)
    await writeTextFile(htmlLocalIndexPath(input.videoName, input.videoId, input.epIndex, input.epName), rewritten)

    // 6. 等封面下载完成(并行已启动,这里只是兜底 await)
    await coverPromise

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
    // fire-and-forget 写盘。cancel 同步语义，UI 不等 IO；启动校准兜底。
    const metaPath = episodeMetaPath(e.videoName, e.videoId, e.epIndex, e.epName)
    patchEpisodeMeta(metaPath, { status: 'partial', interruptReason: 'user' })
      .then(() => console.log(`[cache-dl] cancel 写盘 ${epKey}`))
      .catch((err: unknown) => console.warn(`[cache-dl] cancel 写盘失败（启动校准兜底）: ${err}`))
  }

  /**
   * scope B 触发时调用：取消所有下载 + 标记 entries（mobile 增量随收编）。
   * - 只在有 downloading entries 时执行（避免无谓 cancel）
   * - 用 cancel（非 pause）：清 queue 里该 ep 的 pending/running job + 设 cancelledKeys。
   *   若只 pause 不清 job，续下时 resume() 会拉起旧 pending job + 新 enqueueEpisode 又入队
   *   → 重复下载同段 + 两个 downloadM3U8 async 竞争。cancel 跟 onPause 一致，
   *   续下时 download() 入口 clearCancellation 清标记后干净入队。
   * - 代价：在途 running 分片被 abort（浪费半个分片），可接受。
   * - downloading entries → partial + interruptReason='wifi' + 写 _meta.json（fire-and-forget）
   * - App.vue onNetworkStatusChange 监听器调用此函数，不直接摸 store
   */
  function pauseAllForWifi(): void {
    const downloading = store.lookupAll().filter(e => e.status === 'downloading')
    console.log(`[wifi-only] pauseAllForWifi: downloading entries=${downloading.length}`)
    if (downloading.length === 0) return
    for (const e of downloading) {
      console.log(`[wifi-only] pauseAllForWifi: cancel+标wifi epKey=${e.key} (cachedBytes=${e.cachedBytes}/${e.totalBytes})`)
      downloadQueue.cancel(e.key)
      e.status = 'partial'
      e.interruptReason = 'wifi'
      const metaPath = episodeMetaPath(e.videoName, e.videoId, e.epIndex, e.epName)
      patchEpisodeMeta(metaPath, { status: 'partial', interruptReason: 'wifi' })
        .catch((err: unknown) => console.warn(`[wifi-only] 写盘失败 ${e.key}:`, err))
    }
  }

  /** 该剧是否正在批量下载(详情页/ShowCard 重复发起检查用)。 */
  function isBatchRunning(siteId: string, videoId: string): boolean {
    return batchStates.value.has(showKeyOf(siteId, videoId))
  }

  /**
   * 批量下载 worker pool。
   * - 预创建 queued entry(新集),让 ShowCard 即时反馈"已选 N 集下载中"
   * - 集级 concurrency 并发(默认 3);段级仍走 downloadQueue(全局 2,3 集分摊)
   * - download({skipWifiCheck:true}) 复用现有 early-return / upsert(保留续下)/ catch
   * - 磁盘不足 → 停整批;单集其他失败 → 该集 partial,继续
   * - 返回各集 ok/reason;同时记入 batchStates 供 scope B / ShowCard 取消
   */
  async function batchDownload(
    inputs: DownloadInput[],
    opts: { concurrency?: number, skipWifiCheck?: boolean, showKey: string },
  ): Promise<Array<{ key: string, ok: boolean, reason?: string }>> {
    const concurrency = Math.min(opts.concurrency ?? 3, inputs.length || 1)
    console.log(`[batch] 开始 showKey=${opts.showKey} inputs=${inputs.length} concurrency=${concurrency}`)

    // 入口网络 guard: 一次探测覆盖整批,避免每集 download 重复调 getCurrentNetworkType
    const net = await networkGuard()
    if (!net.ok) {
      console.warn(`[batch] 入口网络检查失败: ${net.reason}`)
      return inputs.map(i => ({ key: i.epKey, ok: false, reason: net.reason }))
    }

    // ① 预创建 queued(仅对 store 里不存在的集)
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
          type: 'm3u8', // 占位;download() 的 detectCacheType 会覆盖真实 type。queued 阶段 UI 只读 status
          status: 'queued',
          totalBytes: 0,
          cachedBytes: 0,
          startedAt: Date.now(),
          updatedAt: Date.now(),
          lastAccessedAt: Date.now(),
        })
      }
    }

    // ② controller（cancel('user'|'wifi') 语义随 mobile 收编：wifi 时 downloading 交给
    //    pauseAllForWifi 统一处理，避免 interruptReason 冲突）
    const ctrl: BatchController = {
      cancelled: false,
      cancelReason: null,
      cancel: (reason: 'user' | 'wifi' = 'user') => {
        ctrl.cancelled = true
        ctrl.cancelReason = reason
        console.log(`[batch] ctrl.cancel reason=${reason} inputs=${inputs.length}`)
        for (const input of inputs) {
          const e = store.lookup(input.siteId, input.videoId, input.epKey)
          if (!e) continue
          console.log(`[batch] cancel 处理 epKey=${input.epKey} status=${e?.status}(reason=${reason})`)
          if (e.status === 'downloading') {
            if (reason === 'user') {
              // 用户取消:中断当前集段下载 + 标 partial+user
              // reason='wifi' 时 downloading 交给 pauseAllForWifi 统一处理(避免 interruptReason 冲突),这里跳过
              downloadQueue.cancel(e.key)
              e.status = 'partial'
              e.interruptReason = 'user'
              const metaPath = episodeMetaPath(e.videoName, e.videoId, e.epIndex, e.epName)
              patchEpisodeMeta(metaPath, { status: 'partial', interruptReason: 'user' })
                .catch((err: unknown) => console.warn(`[batch] cancel 写盘失败 ${e.key}:`, err))
            }
          }
          else if (e.status === 'queued') {
            // 排队的没下任何东西,直接移除
            store.remove(e.siteId, e.videoId, e.key)
          }
          // completed / partial 不动
        }
      },
    }
    batchStates.value.set(opts.showKey, ctrl)
    console.log(`[batch] 注册 controller showKey=${opts.showKey}(当前共 ${batchStates.value.size} 个批量)`)

    // ③ worker pool（批次 E 收敛到 parallelWithLimit）：shouldContinue 拉取门 =
    // 原 while(!ctrl.cancelled) 语义——取消后不再派发新集，in-flight 集自然完成。
    // worker 返回结果对象，收集到的数组按输入位序（原实现按完成序 push，消费方
    // 只做计数/过滤，位序更对齐）。
    const results = await parallelWithLimit(
      inputs,
      concurrency,
      async (input) => {
        console.log(`[batch] worker 取集 epKey=${input.epKey}`)
        // 已缓存集(之前单集下过 / 别处在下)→ 幂等跳过,不计失败(避免 toast「失败 N 集」误导)
        const existing = store.lookup(input.siteId, input.videoId, input.epKey)
        if (existing && (existing.status === 'downloading' || existing.status === 'completed')) {
          console.log(`[batch] worker 跳过已缓存 epKey=${input.epKey} status=${existing.status}`)
          return { key: input.epKey, ok: true, reason: '已在缓存中' }
        }
        const r = await download(input, { skipNetworkCheck: true, skipWifiCheck: opts.skipWifiCheck })
        console.log(`[batch] 集完成 epKey=${input.epKey} ok=${r.ok}${r.ok ? '' : ` reason=${r.reason}`}`)
        if (!r.ok) {
          // 行为修复②（desktop→mobile）：download() early return（磁盘不足/源不支持）不改
          // entry 状态，上面预创建的 queued 占位会残留成"排队中"僵尸，清掉它。
          const zombie = store.lookup(input.siteId, input.videoId, input.epKey)
          if (zombie && zombie.status === 'queued') {
            store.remove(input.siteId, input.videoId, input.epKey)
          }
          // 磁盘不足 → 停整批(后续集也会失败,无谓重试)
          if (r.reason && r.reason.includes('磁盘')) ctrl.cancelled = true
        }
        return { key: input.epKey, ok: r.ok, reason: r.ok ? undefined : r.reason }
      },
      { shouldContinue: () => !ctrl.cancelled },
    ).then(rs => rs.filter(r => r !== undefined))
    // ↑ shouldContinue 早停时 parallelWithLimit 返回稀疏数组（未派发项是运行时洞，
    //   类型上不可见）——过滤成与原实现等价的「仅已执行项」列表：for...of 对洞
    //   yield undefined 会炸，length 会把未派发项算进失败数（审核修复，2026-10-14）

    batchStates.value.delete(opts.showKey)

    // 被取消(用户点「取消下载」/ 流量保护)时,in-flight 集会带着 queue 抛的英文
    // 'cancelled' / 'cancelled by abort' 返回 —— 归一成 CANCELLED_REASON,调用方据此静默,
    // 不把内部错误文案 toast 给用户。
    if (ctrl.cancelReason) {
      for (const r of results) {
        if (!r.ok) r.reason = CANCELLED_REASON
      }
    }

    const okCount = results.filter(r => r.ok).length
    console.log(`[batch] 完成 showKey=${opts.showKey} ok=${okCount} 失败=${results.length - okCount} cancelled=${ctrl.cancelled}`)
    return results
  }

  /** ShowCard「取消下载」调（reason 参数随 mobile 收编，desktop 调用点缺省 'user' 兼容）。 */
  function cancelBatch(siteId: string, videoId: string, reason: 'user' | 'wifi' = 'user'): void {
    const key = showKeyOf(siteId, videoId)
    const ctrl = batchStates.value.get(key)
    console.log(`[batch] cancelBatch showKey=${key} reason=${reason} found=${!!ctrl}`)
    ctrl?.cancel(reason)
  }

  /** scope B 触发时调:停所有批量(worker + queued)。downloading 交给 pauseAllForWifi 统一标 wifi。 */
  function cancelAllBatches(reason: 'user' | 'wifi' = 'user'): void {
    console.log(`[batch] cancelAllBatches reason=${reason} 共 ${batchStates.value.size} 个批量)`)
    for (const ctrl of batchStates.value.values()) {
      ctrl.cancel(reason)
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

  /**
   * 批量续下整剧所有 partial 状态 entries —— ShowCard「继续下载」按钮专用。
   * 改用 batchDownload(集级 3 并发),与详情页批量下载体验一致。
   * @returns 各 entry 的 ok/reason 数组(便于 UI 显示"已续下 N 集 / 失败 M 集")
   */
  async function resumeShow(
    siteId: string,
    videoId: string,
  ): Promise<Array<{ key: string, ok: boolean, reason?: string }>> {
    const eps = store.lookupShow(siteId, videoId).filter(e => e.status === 'partial')
    console.log(`[cache-resume-show] ${siteId}::${videoId} 批量续下 ${eps.length} 集`)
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
    // 续下不走 scope A(由 ShowCard 入口 ensureWifiConfirmed 兜一次);集级 3 并发
    return batchDownload(inputs, {
      concurrency: 3,
      skipWifiCheck: true,
      showKey: showKeyOf(siteId, videoId),
    })
  }

  /** 删整剧:cancel 所有下载 + 删整个剧目录(含所有集/线路)+ store entries。
   *  同 (siteId, videoId) 的所有 entries 共享 showDir,一次删除搞定。 */
  function removeShow(siteId: string, videoId: string): void {
    // 若该剧有批量在跑,先停 worker + 清 queued,否则 worker 会继续取 inputs 新集 →
    // download → ensureDir 重建刚删的目录,删剧后部分集又出现。
    cancelBatch(siteId, videoId, 'user')
    console.log(`[batch] removeShow 触发 cancelBatch ${siteId}::${videoId}`)
    const eps = store.lookupShow(siteId, videoId)
    if (!eps.length) return
    eps.forEach(e => downloadQueue.cancel(e.key))
    const videoName = eps[0].videoName
    removeDirRecursively(showDir(videoName, videoId))
    store.removeShow(siteId, videoId)
  }

  /**
   * 清空视频缓存 —— 行为修复③（desktop→mobile）：只删视频 show 目录 + 停批量，
   * 不动 music/novel/comic 等其他类型子根。（mobile 旧版 removeDirRecursively(cacheRoot())
   * 整根删会连带删掉音乐/小说/漫画缓存；desktop 版逐剧删随收编归一。）
   */
  async function clearAll(): Promise<void> {
    cancelAllBatches()
    const all = store.lookupAll()
    for (const e of all) downloadQueue.cancel(e.key)
    const dirs = new Set<string>()
    for (const e of all) dirs.add(showDir(e.videoName, e.videoId))
    await Promise.all(Array.from(dirs).map(dir => removeDirRecursively(dir)))
    store.clearAll()
  }

  /**
   * 清理 v1 旧缓存目录（platform.legacyCacheDirs：desktop 空数组恒 no-op /
   * mobile ['_doc/zplayer-cache-video']）。幂等：removeDirRecursively 对不存在的目录
   * no-op，首次删掉后再调只是一次快速失败的 FS 查询，无需持久化标记。
   */
  function cleanupLegacyCache(): void {
    if (!isSupported()) return
    for (const dir of getVideoCachePlatform().legacyCacheDirs()) removeDirRecursively(dir)
  }

  /** 全部缓存条目（数组），供列表页消费，避免页面直接摸 store。 */
  const entries = computed(() => store.lookupAll())

  /** 剧聚合列表（供缓存主页 ShowCard 用）。按 (siteId, videoId) 分组,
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
    pauseAllForWifi,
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
  /** 该剧已缓存的集数(所有状态合计) */
  totalEpisodes: number
  completedEpisodes: number
  downloadingEpisodes: number
  partialEpisodes: number
  queuedEpisodes: number
  /** 该剧总占用字节(所有集 cachedBytes 之和) */
  totalBytes: number
  lastAccessedAt: number
}

/** 扫盘：返回已完成段 index 列表。读 segments/ 目录 + parseSegmentIndices 归一
 *  （mobile 的 Android java.io / iOS seen-tracking 平台分支在 fsIo.listDir adapter）。 */
async function scanDownloadedSegments(dir: string): Promise<number[]> {
  const names = await listDir(`${dir}/segments`).catch(() => [])
  return parseSegmentIndices(names)
}
