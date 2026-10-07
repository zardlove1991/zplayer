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

import type { CachedEpisode, EpisodeMeta } from '@zplayer/shared/video-cache'
import { useSettingStore } from '@zplayer/shared/video'
import { useVideoCacheStore } from '@zplayer/shared/video-cache'
import {
  assetHashForUrl,
  cacheRoot,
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
} from '@/utils/cache-video'
// patchEpisodeMeta 不在 cache-video barrel（C11 收编后只落在 persist），App.vue 同款直接路径导入
import { patchEpisodeMeta } from '@/utils/cache-video/persist'
import { ensureShowCover } from '@/utils/cache-video/cover'
import { getCurrentNetworkType, isMetered } from '../utils/cache-video/network'
import { EPISODE_META_SCHEMA_VERSION } from '@zplayer/shared/video-cache'

// #ifdef APP-PLUS
declare const plus: any
declare const uni: any
// #endif

interface DownloadInput {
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

  /**
   * scope A 流量保护一次确认。返回 true=允许下载(WiFi / 开关 OFF / 移动网络已确认);
   * false=用户取消。批量入口(详情页 / ShowCard)调一次,之后逐集 download 走 skipWifiCheck。
   */
  async function ensureWifiConfirmed(): Promise<boolean> {
    const settingStore = useSettingStore()
    if (!settingStore.wifiOnlyDownload) return true
    const networkType = await getCurrentNetworkType()
    if (!isMetered(networkType)) return true
    const { confirm } = await uni.showModal({
      title: '当前使用移动网络',
      content: '下载将消耗较多流量,是否继续?',
      confirmText: '继续下载',
      cancelText: '取消',
    })
    return confirm
  }

  /**
   * 入口网络 guard:`networkType === 'none'` 直接 reject 避免穿透到 HEAD 失败 →
   * "当前源不支持缓存" 误导文案。返回 ok=true 继续走,ok=false 带 reason 让调用方
   * 直接 toast。
   *
   * - 移动网络(4g/5g)不归这里管,scope A 的 ensureWifiConfirmed 单独走流量保护弹窗
   * - unknown 视作通(让 HEAD 自己报错,避免误伤网络探测偶发抖动)
   */
  async function networkGuard(): Promise<{ ok: true } | { ok: false; reason: string }> {
    const networkType = await getCurrentNetworkType()
    if (networkType === 'none') {
      return { ok: false, reason: '无网络,请检查网络后重试' }
    }
    return { ok: true }
  }

  async function download(
    input: DownloadInput,
    opts?: { skipWifiCheck?: boolean; skipNetworkCheck?: boolean },
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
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
    // === scope A 结束 ===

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
      // 主动中断(cancel() 写 interruptReason='user',流量保护写 'wifi';queue 抛的是英文
      // 'cancelled')→ 归一成 CANCELLED_REASON,UI 层见到它就静默,不把内部错误文案 toast 出来。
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
    // 否则在 ensureDir / readEpisodeMeta / scanDownloadedSegments 这几步(可能慢/卡顿),
    // cacheProgress computed 因 total=0 返回 null,进度条不出现。
    const e0 = store.lookup(input.siteId, input.videoId, input.epKey)
    if (e0) e0.segmentCount = parsed.segments.length

    const dir = episodeDir(input.videoName, input.videoId, input.epIndex, input.epName)
    const metaPath = episodeMetaPath(input.videoName, input.videoId, input.epIndex, input.epName)
    console.log(`[cache-dl] ${input.epKey} ensureDir start`)
    await ensureDir(dir)
    await ensureDir(`${dir}/segments`)
    console.log(`[cache-dl] ${input.epKey} ensureDir done`)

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
    // 3. 续下判定:对比新 m3u8 与 _meta.json 里的 segmentUris。
    //    远端段数组如果变了(插广告/重编码),强行按数组下标续下会导致播放错位。
    //    不一致 → 整个 episode 目录全删,从新 m3u8 重下。
    //    顺序：先读旧 meta 做判定，再写新 meta。先写后读会读到刚写入的自己 → resume 恒 true。
    console.log(`[cache-dl] ${input.epKey} readEpisodeMeta start`)
    const prevMeta = await readEpisodeMeta(metaPath)
    console.log(`[cache-dl] ${input.epKey} readEpisodeMeta done: ${prevMeta ? `status=${prevMeta.status} segUris=${prevMeta.segmentUris?.length ?? 0}` : 'null'}`)
    await writeEpisodeMeta(metaPath, meta)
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
    console.log(`[cache-dl] ${input.epKey} scanSegments start`)
    const existing = await scanDownloadedSegments(dir)
    const skipSet = new Set(existing)
    const todo = parsed.segments.filter(seg => !skipSet.has(seg.index))
    console.log(`[cache-dl] ${input.epKey} 总 ${parsed.segments.length} 段,已下 ${skipSet.size} 段,需下 ${todo.length} 段`)

    // 触发封面下载(并行,不阻塞视频分片下载) —— 封面图就 1 张,比 N 段分片快得多,
    // 跟分片下载同时进行,等视频下完时封面大概率已落盘。完成后用 coverPromise 兜底 await,
    // 确保 coverPromise resolve 时才算整集完成(失败 swallow,不阻塞 status=completed 写入)。
    console.log(`[cache-dl] ${input.epKey} 启动封面下载(并行,pic=${input.pic ? '有' : '空'})`)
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
      const resumeBaseBytes = store.lookup(input.siteId, input.videoId, input.epKey)?.cachedBytes ?? 0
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
            // 速率采样(EMA):dt 至少 0.3s 才算瞬时速率,避免段频次抖动;
            // α=0.4 让最近 1-2 秒的权重更高,响应延时不卡。
            sampleRateBps(e)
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

    // 7. 等封面下载完成(并行已启动,这里只是兜底 await —— 视频分片下完时封面大概率已落盘)
    console.log(`[cache-dl] ${input.epKey} 进入第 7 步:等待 coverPromise 完成`)
    await coverPromise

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

    // 触发封面下载(并行,不阻塞视频资源抓取)
    const coverPromise = ensureShowCover(input.siteId, input.videoId, input.videoName, input.pic)
      .catch((coverErr) => {
        console.warn(`[cache-cover] ${input.epKey} ensureShowCover 异常(不影响整集): ${(coverErr as Error).message}`)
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
    // 决策 D：fire-and-forget 写盘。cancel 同步语义，UI 不等 IO；启动校准兜底。
    const metaPath = episodeMetaPath(e.videoName, e.videoId, e.epIndex, e.epName)
    patchEpisodeMeta(metaPath, { status: 'partial', interruptReason: 'user' })
      .then(() => console.log(`[cache-dl] cancel 写盘 ${epKey}`))
      .catch(err => console.warn(`[cache-dl] cancel 写盘失败（启动校准兜底）: ${err}`))
  }

  /**
   * scope B 触发时调用：取消所有下载 + 标记 entries。
   * - 只在有 downloading entries 时执行（避免无谓 cancel）
   * - 用 cancel（非 pause）：清 queue 里该 ep 的 pending/running job + 设 cancelledKeys。
   *   若只 pause 不清 job，续下时 resume() 会拉起旧 pending job + 新 enqueueEpisode 又入队
   *   → 重复下载同段 + 两个 downloadM3U8 async 竞争。cancel 跟 onPause 一致，
   *   续下时 enqueueEpisode 内部 clearCancellation 清标记后干净入队。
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
        .catch(err => console.warn(`[wifi-only] 写盘失败 ${e.key}:`, err))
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
    opts: { concurrency?: number; skipWifiCheck?: boolean; showKey: string },
  ): Promise<Array<{ key: string; ok: boolean; reason?: string }>> {
    const concurrency = Math.min(opts.concurrency ?? 3, inputs.length || 1)
    console.log(`[batch] 开始 showKey=${opts.showKey} inputs=${inputs.length} concurrency=${concurrency} skipWifiCheck=${opts.skipWifiCheck}`)

    // 入口网络 guard: 一次探测覆盖整批,避免每集 download 重复调 uni.getNetworkType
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
        console.log(`[batch] 预创建 queued epKey=${input.epKey}`)
      }
    }

    // ② controller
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
                .catch((err: any) => console.warn(`[batch] cancel 写盘失败 ${e.key}:`, err))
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

    // ③ worker pool
    const results: Array<{ key: string; ok: boolean; reason?: string }> = []
    let idx = 0
    async function worker() {
      while (!ctrl.cancelled && idx < inputs.length) {
        const input = inputs[idx++]
        console.log(`[batch] worker 取集 epKey=${input.epKey} idx=${idx - 1}/${inputs.length}`)
        // 已缓存集(之前单集下过 / 别处在下)→ 幂等跳过,不计失败(避免 toast「失败 N 集」误导)
        const existing = store.lookup(input.siteId, input.videoId, input.epKey)
        if (existing && (existing.status === 'downloading' || existing.status === 'completed')) {
          console.log(`[batch] worker 跳过已缓存 epKey=${input.epKey} status=${existing!.status}`)
          results.push({ key: input.epKey, ok: true, reason: '已在缓存中' })
          continue
        }
        const r = await download(input, { skipNetworkCheck: true, skipWifiCheck: opts.skipWifiCheck })
        console.log(`[batch] 集完成 epKey=${input.epKey} ok=${r.ok}${r.ok ? '' : ` reason=${r.reason}`}`)
        results.push({ key: input.epKey, ok: r.ok, reason: r.ok ? undefined : r.reason })
        // 磁盘不足 → 停整批(后续集也会失败,无谓重试)
        if (!r.ok && r.reason && r.reason.includes('磁盘')) {
          console.warn(`[batch] 磁盘不足,停整批 epKey=${input.epKey} reason=${r.reason}`)
          ctrl.cancelled = true
        }
      }
    }
    await Promise.all(Array.from({ length: concurrency }, () => worker()))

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
    const failCount = results.length - okCount
    console.log(`[batch] 完成 showKey=${opts.showKey} ok=${okCount} 失败=${failCount} cancelled=${ctrl.cancelled}`)
    return results
  }

  /** ShowCard「取消下载」调。 */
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
  ): Promise<Array<{ key: string; ok: boolean; reason?: string }>> {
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
  const entries = computed(() => store.lookupAll())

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

/** per-show 批量任务控制器。 */
interface BatchController {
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
 */
export const CANCELLED_REASON = '用户已取消'

/**
 * per-show 批量任务控制器。showKey = `${siteId}::${videoId}`
 * ⚠️ 必须是模块级(useVideoCache 函数体外):App.vue / detail / ShowCard 各自调
 * useVideoCache() 拿到不同函数实例,但 batchStates 跨调用共享,才能让 cancelAllBatches
 * (App.vue 调)操作到 batchDownload(detail 注册)的 controller。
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

/**
 * 速率采样(EMA 平滑)。
 *
 * 每次 onProgress 调一次。dt 至少 0.3s 才重新算瞬时速率 —— 段下载频率 100-500ms 不等,
 * 短窗口内 cachedBytes delta 太小会产生抖动尖刺(几百 KB/s 跳到几 MB/s)。
 * α=0.4 让最近 1-2 秒权重更高(EMA 半衰期 ~1.4s),既能反映真实网络波动,也不会闪。
 *
 * entry 字段会被 reactive 化,CacheItem.vue 直接读 `entry.recentSpeedBps` 渲染。
 * 下载完成/失败时不需要清零,CacheItem 只在 status='downloading' 时显示。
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
 *  实现：读 segments/ 目录,匹配 00001.ts 文件名。
 *  续下时跳过这些已下段,只下 todo 段。
 *
 *  Android 走 java.io.File.list() 同步列目录 —— plus.io.DirectoryReader.readEntries() 在
 *  5+ runtime 上两个 bug(实测 2026-07-27):
 *    1) 空目录 / 不存在路径有时永不回调,timeout 兜底白白等 10s
 *    2) 有时反复返回同一批 entries 不返回 [],readBatch 死循环刷屏
 *  java.io.File.list() 同步、无回调链、HTML5 FileSystem API quirk 全部绕开,实测稳。
 *  iOS 没 Java bridge,降级 plus.io.DirectoryReader,但加 seen-tracking + MAX_ITERATIONS
 *  防死循环。
 */
async function scanDownloadedSegments(dir: string, timeoutMs = 10000): Promise<number[]> {
  // #ifdef APP-PLUS
  const segDirPath = `${dir}/segments`
  if (plus.os && plus.os.name === 'Android') {
    const names = (await listDirViaAndroidIO(segDirPath)) || []
    const indices = parseSegmentIndices(names)
    console.log(`[cache-dl] scanSegments (JavaIO) ${segDirPath} 扫到 ${names.length} 文件,匹配 ${indices.length} 段: names=[${names.slice(0, 5).join(', ')}${names.length > 5 ? '...' : ''}]`)
    return indices
  }
  // iOS 兜底：plus.io.DirectoryReader + seen-tracking 防 readEntries 死循环
  return new Promise<number[]>((resolve) => {
    let settled = false
    const finish = (v: number[]) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(v)
    }
    const timer = setTimeout(() => {
      console.warn(`[cache-dl] scanSegments (iOS fallback) ${segDirPath} timeout after ${timeoutMs}ms,当作空目录`)
      finish([])
    }, timeoutMs)
    plus.io.resolveLocalFileSystemURL(
      segDirPath,
      (segEntry: any) => {
        const reader = segEntry.createReader()
        const all: string[] = []
        const seen = new Set<string>()
        let iterations = 0
        const MAX_ITERATIONS = 100
        const readBatch = () => {
          if (++iterations > MAX_ITERATIONS) {
            console.warn(`[cache-dl] scanSegments (iOS fallback) 超过 ${MAX_ITERATIONS} 次迭代,终止`)
            return finish(parseSegmentIndices(all))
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
                const indices = parseSegmentIndices(all)
                console.log(`[cache-dl] scanSegments (iOS fallback) ${segDirPath} 扫到 ${all.length} 文件,匹配 ${indices.length} 段 (iter=${iterations})`)
                return finish(indices)
              }
              readBatch()
            },
            (err: any) => {
              console.warn(`[cache-dl] scanSegments (iOS fallback) readEntries err: ${err?.message || err}`)
              finish(parseSegmentIndices(all))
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

/**
 * Android 同步列目录 —— 用 plus.android bridge 调 java.io.File.list(),无回调链,绕开
 * plus.io.DirectoryReader 的 hang / 死循环 quirk(2026-07-27 实测 readEntries 反复返回
 * 同一批 entries 不返回 [],readBatch 死循环刷屏)。
 *
 * 失败返回 null,调用方降级 plus.io。绝对路径(以 / 开头)直接用,不走 convertLocalFileSystemURL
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
      console.warn(`[cache-dl] listDirViaAndroidIO 失败: ${(e as Error).message}`)
      resolve(null)
    }
  })
}

/** 段文件名 → index。匹配 segments00001.ts，partial 文件被过滤。 */
function parseSegmentIndices(names: string[]): number[] {
  const out: number[] = []
  // 段文件名格式 `00000.ts`(在 segments/ 子目录下,无前缀),跟 m3u8SegmentPath 一致。
  // 之前用 `^segments(\d{5})\.ts$` 匹配 `segments00000.ts` 永远扫不到 → 续下失效。
  const re = /^(\d{5})\.ts$/
  for (const n of names) {
    const m = re.exec(n)
    if (m) out.push(Number.parseInt(m[1], 10))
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
