// usePlayerCapture —— 桌面播放页「capture 簇」composable（候选 7 出壳，2026-10-03）。
//
// 截图 / GIF 录制 / 视频录屏 / 微信分享面板 + DPlayer 工具栏按钮注入的唯一编排。
// 从 views/Player.vue 纯位移收编（2026-10-03 候选 7）。「utils 五叶子零改动」是那次出壳
// 重构的验收基准，非永久禁令——gif-recorder.ts 自 2026-10-12 起承载抓帧期画面处理（现为
// 去水印逐帧补丁，见 GLOSSARY「一键去水印」词条），video-recorder.ts 亦于同日被录屏掉帧
// 修复（501ef8f5e）动过；gif-encode / share-poster / gif-encode.worker 自出壳零改动。
// 海报分享（2026-10-04）收编为全局分享桥 useSharePoster 的委托实现——生成/弹窗/手机点播
// 解析分派都在桥里（与首页卡片等入口共享同一弹窗），本文件只留播放页语境的入口守卫、
// 退全屏、集数条目与解析闭包组装。
//
// 关键链序（注释原样随行，勿动）：
//   ① takeoverToolbar 必须在 DPlayer 构造完成后执行（其「下载 DPlayer.png」监听注册在构造期
//      原节点，clone-replace 才摘得掉），且每次 initPlayer 重建都执行；
//   ② clone 链序「clone 截图按钮（摘自带监听）→ deps.extendToolbar(clone)（cache）→
//      injectPosterShareButton(clone)」（cache 先 poster 后）；
//   ③ template.camareButton 在 replaceWith 后指向游离节点，cache/poster 注入必须复用 clone
//      参数不得重查 template（磁力/无锚点时防御性 return，海报入口走右键菜单）；
//   ④ reset 必须走 closeSharePanel 路径回收 blobUrl（百 MB 级录制内容不回收会钉在内存），
//      不得直接置 null；openSharePanel 前置 closeSharePanel、openPosterShare 前置 closeSharePanel
//      的双面板互斥保持（并存会泄漏）。
//   ⑤ session() 快照守卫三调用点（海报生成 / GIF 编码 / 录屏收尾）：耗时数秒的操作在入口取
//      deps.session() 快照，完成时比对，换集后旧产物不再弹面板（海报经 entry.isStale 传给桥）。
import { ref } from 'vue'
import type { WatermarkPatchMode, WatermarkRegion } from '@zplayer/shared/video'
import { getDesktopPlatform } from '@/platform/current'
import { GifRecorder } from '@/utils/gif-recorder'
import { encodeGifInWorker } from '@/utils/gif-encode'
import { VideoRecorder } from '@/utils/video-recorder'
import { applyWatermarkPatch } from '@/utils/watermark-geometry'
import { useSharePoster, type ShareEntry } from './useSharePoster'
import { usePlaybackSourceResolver } from './usePlaybackSource'

/** DPlayer 实例的最小使用面（工具栏注入锚点 + 海报弹层前的 web 全屏退出）。 */
export interface CapturePlayer {
  template?: { camareButton?: HTMLElement }
  fullScreen?: {
    isFullScreen?: (t: string) => boolean
    cancel?: (t: string) => void
  }
}

/** 手机遥控命令载荷（/api/remote cmd 参数；progress 附加 t/dur 秒） */
export interface ShareRemoteCommand {
  type: 'state' | 'toggle' | 'seek' | 'seekBy' | 'volume' | 'episode' | 'progress' | 'dlna-search' | 'dlna-cast'
  value?: number
  ep?: number
  t?: number
  dur?: number
}

export type CaptureNotifyKind = 'info' | 'warning' | 'success' | 'error'

export interface PlayerCaptureDeps {
  getVideo: () => HTMLVideoElement | null
  getPlayer: () => CapturePlayer | null
  /** skipSession 入口快照（页面 initPlayer 时 ++） */
  session: () => number
  filmId: () => string
  filmName: () => string
  filmPic: () => string
  episodeIndex: () => number
  episodeCount: () => number
  playUrl: () => string
  siteName: () => string
  /** 整剧集数列表（仅 http 源，与播放列表同序；index = playUrls 原始列表位次）——
   * 海报局域网选集页的数据源。混播列表（本地/磁力集被滤掉）里 currentIndex 映射到
   * 过滤后位次、resolver 的缓存 key 都靠 index 还原 */
  shareEpisodes: () => Array<{ name: string, url: string, index: number }>
  /** 海报分享解析上下文（resolver 闭包携带 siteId/videoId/playFlag，手机点播按 epIndex 直取）。
   * 缺省 → 海报仍可生成，但局域网选集页的播放页形态点播解析不可用 */
  shareResolveContext?: () => { siteId: string, videoId: string, playFlag: string }
  /** 手机遥控命令执行器（share-server /api/remote → 渲染层桥执行）：播放/暂停/seek/音量/
   * 换集/进度回写/投 DLNA。缺省 → 遥控页提示「未接入遥控」 */
  shareCommandHandler?: (cmd: ShareRemoteCommand) => Promise<{
    playing?: boolean, currentTime?: number, duration?: number, volume?: number,
    episodeIndex?: number, episodeCount?: number, episodeName?: string,
    devices?: Array<{ name: string, controlURL: string }>,
  } | void>
  notify: (kind: CaptureNotifyKind, msg: string) => void
  /** naive-ui message.loading 返回可 destroy 对象（海报生成 loading toast） */
  notifyLoading: (msg: string) => { destroy: () => void }
  /** 去水印区域（归一化，与显示层 usePlayerWatermark 同源）：截图/GIF 同步打补丁（默认
   *  擦除，可切模糊），缺省空。录制成片始终为原始画面（captureStream 抓原始解码帧——
   *  录屏掉帧刚修完，不引入 canvas 中转风险） */
  watermarkRegions?: () => WatermarkRegion[]
  /** 去水印处理方式（全局偏好，与显示层同源），缺省 inpaint */
  watermarkPatchMode?: () => WatermarkPatchMode
  /** 缓存按钮注入（video-cache 域留页面，经此钩子挂进同一条 clone 链） */
  extendToolbar?: (camareClone: HTMLElement) => void
}

// ─── 截图/GIF/录屏 分享面板（微信 PC 无第三方发送 API，一键分享 = 进剪贴板 + 拉起微信 + Ctrl+V）───
type SharePanelState =
  | { kind: 'image', dataUrl: string, filename: string, busy: boolean }
  | { kind: 'gif', blobUrl: string, bytes: Uint8Array, filename: string, busy: boolean }
  | { kind: 'video', blobUrl: string, blob: Blob, filename: string, busy: boolean }

// ─── 海报分享（海报墙：封面装裱 + 双形态二维码，复用 zplayer:share 链路）───
// 二维码两种指向：lan = 局域网选集页（share-server.js，手机同 Wi-Fi 扫码可整剧选集
// 播放）；raw = 当前剧集裸播放地址（原行为，局域网服务不可用时的兜底）。局域网服务
// 不可用时回退 raw 并 toast 原因（回退必须可观察，真机排查靠它），海报弹窗内可随时
// 切换（切换即重新生成海报）。
// （2026-10-04 起：状态与生成/弹窗在全局分享桥 useSharePoster，见文件头与 openPosterShare。）

export function usePlayerCapture(deps: PlayerCaptureDeps) {
  // 全局分享桥单例（弹窗四态与 resolver 注册表在其模块作用域，与其它入口共享）
  const poster = useSharePoster()

  // ─── 截图：当前帧 → PNG 自动保存 + 弹出一键分享面板（canvas 自实现，不依赖播放器内部 API） ───
  function screenshotVideo() {
    const video = deps.getVideo()
    if (!video || !video.videoWidth) {
      deps.notify('warning', '视频尚未就绪，无法截图')
      return
    }
    // 基底画完整帧 + 逐区域按 mode 擦除/模糊补丁（与显示层同一份归一化区域，canvas 按内在分辨率换算）
    const canvas = document.createElement('canvas')
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      deps.notify('error', '截图失败：画布不可用')
      return
    }
    ctx.drawImage(video, 0, 0)
    applyWatermarkPatch(ctx, video, deps.watermarkRegions?.() ?? [], canvas.width, canvas.height, deps.watermarkPatchMode?.() ?? 'inpaint')
    let dataUrl: string
    try {
      dataUrl = canvas.toDataURL('image/png')
    }
    catch {
      // 跨域污染兜底：正常链路不会发生（DPlayer 恒设 crossorigin，能播即 CORS 已过）
      deps.notify('error', '截图失败：视频源不允许画布读取')
      return
    }
    const filename = `${deps.filmId() || 'screenshot'}-${Math.round(video.currentTime)}s.png`
    openSharePanel({ kind: 'image', dataUrl, filename, busy: false })
    // 落盘/剪贴板走主进程 share 通道（P4 第三轮审核 P1：Tauri 未接线必报错 toast——按
    // capability 门控并给诚实文案，P5 接线后自动恢复）
    if (getDesktopPlatform().capabilities.legacyServices) {
      // 落盘走主进程直写下载目录：<a download> 在 Electron 里没人 setSavePath 时默认弹「另存为」对话框
      void getDesktopPlatform().legacy.invoke<{ ok: boolean, error?: string } | undefined>('zplayer:share:save-file', { dataUrl, filename })
        .then((res: { ok: boolean, error?: string } | undefined) => {
          if (res?.ok) deps.notify('success', '截图已保存到下载目录')
          else deps.notify('error', res?.error || '截图保存失败')
        })
        .catch(() => deps.notify('error', '截图保存失败'))
      // 截图即进剪贴板（不依赖「分享到微信」按钮），失败才提示不打扰
      void getDesktopPlatform().legacy.invoke<{ ok: boolean, error?: string } | undefined>('zplayer:share:copy-image', { dataUrl })
        .then((res: { ok: boolean, error?: string } | undefined) => {
          if (!res?.ok) deps.notify('error', res?.error || '剪贴板写入失败')
        })
        .catch(() => deps.notify('error', '剪贴板写入失败'))
    }
    else {
      deps.notify('info', '截图已生成（保存/剪贴板此版本暂未开放）')
    }
  }

  const sharePanel = ref<SharePanelState | null>(null)

  /** 分享/保存用字节：GIF 编码完就有，视频在用户真点了按钮才从 Blob 提取（录屏文件大，别提前复制一份） */
  async function panelShareBytes(panel: SharePanelState): Promise<Uint8Array | null> {
    if (panel.kind === 'image') return null
    if (panel.kind === 'gif') return panel.bytes
    return new Uint8Array(await panel.blob.arrayBuffer())
  }

  async function sharePanelToWeixin() {
    const panel = sharePanel.value
    if (!panel || panel.busy) return
    // P4 审核 P1：分享到微信走 zplayer:share:* 未接通道——Tauri 诚实文案（P5 接线）
    if (!getDesktopPlatform().capabilities.legacyServices) {
      deps.notify('error', '分享到微信此版本暂未开放')
      return
    }
    panel.busy = true
    try {
      const payload = panel.kind === 'image'
        ? { dataUrl: panel.dataUrl }
        : { bytes: await panelShareBytes(panel), filename: panel.filename }
      const res = await getDesktopPlatform().legacy.invoke(
        panel.kind === 'image' ? 'zplayer:share:weixin-image' : 'zplayer:share:weixin-file',
        payload,
      ) as { ok: boolean, launched?: boolean, error?: string } | undefined
      if (res?.ok) {
        deps.notify('success', res.launched
          ? '已复制并打开微信，在聊天窗口按 Ctrl+V 粘贴发送'
          : '已复制到剪贴板（微信未自动打开），打开微信后按 Ctrl+V 粘贴发送')
        closeSharePanel()
      }
      else {
        deps.notify('error', res?.error || '分享失败')
        panel.busy = false
      }
    }
    catch (e: any) {
      deps.notify('error', `分享失败：${e?.message || '未知原因'}`)
      panel.busy = false
    }
  }

  async function saveShareFile() {
    const panel = sharePanel.value
    if (!panel || panel.kind === 'image' || panel.busy) return
    // P4 审核 P1：GIF/录屏落盘走未接通道——Tauri 诚实文案（P5 接线）
    if (!getDesktopPlatform().capabilities.legacyServices) {
      deps.notify('error', '保存此版本暂未开放')
      return
    }
    panel.busy = true
    try {
      const bytes = await panelShareBytes(panel)
      const res = (await getDesktopPlatform().legacy.invoke('zplayer:share:save-file', { bytes, filename: panel.filename })) as { ok: boolean, error?: string } | undefined
      if (res?.ok) deps.notify('success', panel.kind === 'gif' ? 'GIF 已保存到下载目录' : '视频已保存到下载目录')
      else deps.notify('error', res?.error || (panel.kind === 'gif' ? 'GIF 保存失败' : '视频保存失败'))
    }
    catch (e: any) {
      deps.notify('error', `保存失败：${e?.message || '未知原因'}`)
    }
    finally {
      if (sharePanel.value === panel) panel.busy = false
    }
  }

  function closeSharePanel() {
    const p = sharePanel.value
    // gif/video 的 blobUrl 不回收会把整段录制内容钉在内存里（长录屏可达百 MB 级）
    if (p && (p.kind === 'gif' || p.kind === 'video')) URL.revokeObjectURL(p.blobUrl)
    sharePanel.value = null
  }

  /** 开新面板前先关旧的（防止直接赋值覆盖时泄漏上一个面板的 blobUrl）；
   * 顺手关全局海报弹层（原双面板互斥语义，海报弹窗现为全局单例） */
  function openSharePanel(state: SharePanelState) {
    closeSharePanel()
    poster.closePosterModal()
    sharePanel.value = state
  }

  // ─── 海报分享（委托全局分享桥 useSharePoster，2026-10-04 收编）───
  // 弹窗四态（posterModal/posterAction/posterGenerating/posterQrMode）与弹窗操作
  // （切形态/微信/保存/复制/关闭）全部来自桥的模块级单例；这里只留播放页语境：
  // 本地/磁力源守卫、双面板互斥、退全屏、集数条目与手机点播解析闭包的组装。

  /**
   * 手机点播解析闭包：携带 siteId/videoId/playFlag/集列表，按 epIndex 直取
   * （resolve-request 契约已不携带 rawUrl，不再按 rawUrl 反查集数）。走
   * usePlaybackSource 解析链（含 jisu 播放页形态抓页提取），回传在线地址供 /stream 代理
   * （preferCache 命中时 onlineUrl 取缓存条目里存的下载前直链，同样是可代理的在线 URL）。
   */
  function buildShareResolver(
    ctx: { siteId: string, videoId: string, playFlag: string },
    episodes: Array<{ name: string, url: string, index: number }>,
  ): NonNullable<ShareEntry['resolver']> {
    const resolveSource = usePlaybackSourceResolver()
    return async (epIndex) => {
      const ep = episodes[epIndex]
      if (!ep) throw new Error('集数不存在')
      const source = await resolveSource({
        siteId: ctx.siteId,
        videoId: ctx.videoId,
        // 传原始位次（playUrls 列表）：缓存 key = `${playFlag}#${epIndex}` 与播放页
        // 口径一致——混播列表被滤集让位次前移，按过滤位次会撞错集的本地缓存
        epIndex: ep.index,
        playFlag: ctx.playFlag,
        rawUrl: ep.url,
      })
      if (!source.onlineUrl) throw new Error('播放地址解析失败')
      return { url: source.onlineUrl }
    }
  }

  async function openPosterShare() {
    if (!/^https?:\/\//i.test(deps.playUrl())) {
      deps.notify('warning', '当前播放源（本地/磁力）没有可扫码的播放地址')
      return
    }
    if (poster.posterModal.value || poster.posterGenerating.value) return
    closeSharePanel()
    // 海报弹层 teleport 到 body（全窗口），网页全屏(z-index 100000)与原生全屏下都不可见，先退出
    try {
      const dp = deps.getPlayer()
      if (dp?.fullScreen?.isFullScreen?.('web')) dp.fullScreen.cancel?.('web')
      else if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    }
    catch { /* 全屏状态检测失败不阻塞分享 */ }
    const episodes = deps.shareEpisodes()
    // deps.episodeIndex() 指向 playUrls 原始列表，episodes 已滤成仅 http 集——本地/磁力
    // 混播时被滤掉的集会让位次前移，必须映射到过滤后列表的位置（rawPayloadOf 与服务端
    // cfg.current 都按此位次取集）；映射不到（异常态）给 undefined，两侧统一回退 0
    const shareIndex = episodes.findIndex(ep => ep.index === deps.episodeIndex())
    const ctx = deps.shareResolveContext?.()
    const commandHandler = deps.shareCommandHandler
      ? (cmd: ShareRemoteCommand) => deps.shareCommandHandler!(cmd)
      : undefined
    const sessionAtOpen = deps.session() // 生成耗时数秒，期间换集/换源后旧海报不再弹出（entry.isStale → 桥）
    await poster.openShare({
      kind: 'video',
      title: deps.filmName() || 'zplayer',
      sourceName: deps.siteName(),
      coverUrl: deps.filmPic(),
      currentIndex: shareIndex >= 0 ? shareIndex : undefined,
      episodeLabel: `第 ${deps.episodeIndex() + 1} 集 / 共 ${deps.episodeCount()} 集`,
      items: episodes,
      resolver: ctx ? buildShareResolver(ctx, episodes) : undefined,
      commandHandler,
      isStale: () => sessionAtOpen !== deps.session(),
    })
  }

  // ─── GIF 录制（滚动缓冲保留"刚刚过去"的画面，右键菜单/G 键开关）───
  const GIF_FPS = 10
  const GIF_MAX_SECONDS = 12
  const gifRecorder = new GifRecorder()
  const gifStatus = ref<{ phase: 'recording', elapsedMs: number } | { phase: 'encoding', progress: number } | null>(null)

  function toggleGifRecord() {
    if (gifStatus.value?.phase === 'recording') {
      void finishGifRecord()
      return
    }
    if (gifStatus.value) return // 编码中忽略重复触发
    if (recStatus.value) {
      deps.notify('warning', '请先结束正在进行的视频录制')
      return
    }
    const video = deps.getVideo()
    if (!video || !video.videoWidth) {
      deps.notify('warning', '视频尚未就绪，无法录制 GIF')
      return
    }
    gifRecorder.start(video, {
      fps: GIF_FPS,
      maxSeconds: GIF_MAX_SECONDS,
      regions: deps.watermarkRegions?.() ?? [],
      patchMode: deps.watermarkPatchMode?.() ?? 'inpaint',
      onTick: (ms) => {
        if (gifStatus.value?.phase === 'recording') gifStatus.value.elapsedMs = ms
      },
    })
    gifStatus.value = { phase: 'recording', elapsedMs: 0 }
    deps.notify('info', `开始录制 GIF（保存最近最多 ${GIF_MAX_SECONDS} 秒），再次按 G 或右键菜单结束`)
  }

  async function finishGifRecord() {
    // 换集守卫：编码耗时数秒，期间切集后旧内容不再弹面板（skipSession 随 initPlayer 递增）
    const session = deps.session()
    const captured = gifRecorder.stop()
    if (!captured?.frames.length) {
      gifStatus.value = null
      deps.notify('warning', '没有录制到画面')
      return
    }
    gifStatus.value = { phase: 'encoding', progress: 0 }
    try {
      const bytes = await encodeGifInWorker(captured.frames, captured.fps, (p) => {
        if (gifStatus.value?.phase === 'encoding') gifStatus.value.progress = p
      })
      if (session !== deps.session()) return
      const filename = `${deps.filmId() || 'gif'}-${Math.round(deps.getVideo()?.currentTime ?? 0)}s.gif`
      const blobUrl = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'image/gif' }))
      gifStatus.value = null
      openSharePanel({ kind: 'gif', blobUrl, bytes, filename, busy: false })
    }
    catch (e: unknown) {
      gifStatus.value = null
      deps.notify('error', `GIF 生成失败：${e instanceof Error ? e.message : String(e)}`)
    }
  }

  // ─── 视频录制（MediaRecorder 实时录制：右键菜单/R 键开始，再按结束）───
  const VIDEO_MAX_SECONDS = 600
  const videoRecorder = new VideoRecorder()
  const recStatus = ref<{ elapsedMs: number, ext: string } | null>(null)

  function toggleVideoRecord() {
    if (recStatus.value) {
      void finishVideoRecord()
      return
    }
    if (gifStatus.value) {
      deps.notify('warning', '请先结束正在进行的 GIF 录制')
      return
    }
    const video = deps.getVideo()
    if (!video || !video.videoWidth) {
      deps.notify('warning', '视频尚未就绪，无法录制')
      return
    }
    const ext = videoRecorder.start(video, {
      onTick: (ms) => {
        if (!recStatus.value) return
        recStatus.value.elapsedMs = ms
        if (ms >= VIDEO_MAX_SECONDS * 1000) void finishVideoRecord()
      },
    })
    if (!ext) {
      deps.notify('error', '当前环境不支持视频录制')
      return
    }
    recStatus.value = { elapsedMs: 0, ext }
    deps.notify('info', '开始录制视频，再次按 R 或右键菜单结束')
  }

  let finishingVideoRecord = false
  async function finishVideoRecord() {
    if (finishingVideoRecord) return // 时长到点自动结束与手动按 R 的竞态守卫
    finishingVideoRecord = true
    try {
      const session = deps.session()
      const result = await videoRecorder.stop()
      recStatus.value = null
      if (!result) {
        deps.notify('warning', '没有录制到内容')
        return
      }
      if (session !== deps.session()) return // 已换集，旧内容不再弹面板
      const filename = `${deps.filmId() || 'record'}-${Math.round(deps.getVideo()?.currentTime ?? 0)}s.${result.ext}`
      const blobUrl = URL.createObjectURL(result.blob)
      openSharePanel({ kind: 'video', blobUrl, blob: result.blob, filename, busy: false })
    }
    finally {
      finishingVideoRecord = false
    }
  }

  // Material「share」节点图标：DPlayer 图标全是无 fill 属性的单 path（颜色由 .dplayer svg path{fill:#fff} 接管）
  const POSTER_SHARE_SVG
    = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">'
      + '<path d="M18 16.08c-.76 0-1.44.3-1.96.77L8.91 12.7c.05-.23.09-.46.09-.7s-.04-.47-.09-.7l7.05-4.11'
      + 'c.54.5 1.25.81 2.04.81 1.66 0 3-1.34 3-3s-1.34-3-3-3-3 1.34-3 3c0 .24.04.47.09.7L8.04 9.81'
      + 'C7.5 9.31 6.79 9 6 9c-1.66 0-3 1.34-3 3s1.34 3 3 3c.79 0 1.5-.31 2.04-.81l7.12 4.16'
      + 'c-.05.21-.08.43-.08.65 0 1.61 1.31 2.92 2.92 2.92 1.61 0 2.92-1.31 2.92-2.92s-1.31-2.92-2.92-2.92z"/>'
      + '</svg>'

  /** DPlayer 内置截图按钮接管：clone 换节点移除 DPlayer 自带的「下载 DPlayer.png」监听，
   * 换成本地截图（片名命名 + 自动保存 + 分享面板）。节点克隆保留图标/气泡样式，
   * 且必须在 DPlayer 构造完成后做（其监听在构造期注册在原节点上）。 */
  function takeoverToolbar() {
    const btn = deps.getPlayer()?.template?.camareButton
    if (!btn) return
    const clone = btn.cloneNode(true) as HTMLElement
    btn.replaceWith(clone)
    clone.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      screenshotVideo()
    })
    deps.extendToolbar?.(clone)
    injectPosterShareButton(clone)
  }

  /** 海报分享按钮：clone 截图按钮插到它旁边（同组同款渲染，气泡/悬停/图标尺寸零成本对齐），
   * 只换分享图标与气泡文案。磁力模式无截图按钮时没有注入锚点，海报入口走右键菜单。 */
  function injectPosterShareButton(camare: HTMLElement) {
    if (!camare.parentElement) return
    const btn = camare.cloneNode(true) as HTMLElement
    btn.classList.add('dplayer-poster-icon')
    btn.setAttribute('data-balloon', '分享海报')
    const content = btn.querySelector('.dplayer-icon-content')
    if (content) content.innerHTML = POSTER_SHARE_SVG
    btn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      openPosterShare()
    })
    camare.parentElement.insertBefore(btn, camare.nextSibling)
  }

  /** 换集/关播放器：丢弃未完成的录制与分享面板（GIF/视频 blob 一并回收，走 closeSharePanel 路径），
   * 并关全局海报弹层（本页打开的分享会话随播放页终止） */
  function reset() {
    gifRecorder.dispose()
    videoRecorder.dispose()
    gifStatus.value = null
    recStatus.value = null
    if (sharePanel.value) closeSharePanel()
    poster.closePosterModal()
  }

  /** 页面卸载终局清理 */
  function dispose() {
    reset()
  }

  return {
    // 六 ref（海报四 ref 为全局分享桥的模块级单例，原样透出保持导出形状兼容）
    gifStatus,
    recStatus,
    sharePanel,
    posterModal: poster.posterModal,
    posterAction: poster.posterAction,
    posterGenerating: poster.posterGenerating,
    posterQrMode: poster.posterQrMode,
    // 方法
    screenshotVideo,
    toggleGifRecord,
    toggleVideoRecord,
    openPosterShare,
    switchPosterQrMode: poster.switchPosterQrMode,
    sharePanelToWeixin,
    saveShareFile,
    closeSharePanel,
    panelShareBytes,
    posterShareToWeixin: poster.posterShareToWeixin,
    posterSave: poster.posterSave,
    posterCopy: poster.posterCopy,
    closePosterModal: poster.closePosterModal,
    takeoverToolbar,
    reset,
    dispose,
  }
}

export type PlayerCapture = ReturnType<typeof usePlayerCapture>
