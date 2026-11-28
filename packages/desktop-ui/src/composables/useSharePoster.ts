// useSharePoster —— 全局海报分享桥（2026-10-04 从 usePlayerCapture 海报段收编）。
//
// 海报墙分享的唯一编排：prepare IPC（整剧条目推主进程换局域网选集页链接）→ 双形态二维码
// （lan/raw）海报生成 → 全局弹窗。弹窗状态与 resolver 注册表都放模块作用域（全局单例），
// 播放页、首页卡片等任何入口 openShare 共享同一弹窗；弹层本体是 SharePosterModal.vue
// （App.vue 全局挂载）。
//
// 手机点播解析链（watch/音乐/小说页点某项 → share-server /api/resolve|/api/content →
// 主进程转发渲染层）：onShareResolve({ reqId, shareId, epIndex }) → 按 shareId 查注册表
// → resolver(epIndex) → invoke('zplayer:share:resolve-reply', { reqId, url } |
// { reqId, content } | { reqId, error })。resolver 在 openShare 时随 entry 注册
// （FIFO ≤16 超出淘汰最旧；主进程 shares LRU ≤8，渲染层余量放宽避免先于服务端过期）。
// 全局监听惰性安装一次，不随页面卸载退订（注册表是模块级单例，监听与之同生命周期）。
//
// 安全与回退边界（继承原 usePlayerCapture 海报段行为）：
//   - 局域网服务不可用时回退 raw 二维码并 toast 原因（回退必须可观察，真机排查靠它），
//     海报生成永不被分享服务阻塞；连裸地址都没有的条目（音乐 url 缺省）只能报错；
//   - 二维码形态偏好 localStorage 记忆（zplayer:poster-qr-mode），弹窗内可切换（切换即重生成）；
//   - 海报生成复用 utils/share-poster.ts（候选 7 叶子文件零改动）。
import { ref } from 'vue'
import { getDesktopPlatform } from '@/platform/current'
import { generateQrDataUrl, generateSharePoster } from '@/utils/share-poster'
import { parseEpisodeUrl, usePlaybackSourceResolver } from './usePlaybackSource'
import { useSiteStore, useSource } from '@zplayer/shared/video'
import { getNovelAdapter, getNovelBookDetail, getNovelChapterContent, preloadNovelAllChapters } from '@zplayer/shared/novel'
import { getComicAdapter, getComicBookDetail, getComicChapters, getComicChapterContent } from '@zplayer/shared/comic'
import type { CmsVideo, CmsVideoDetail } from '@zplayer/shared/video'

export type ShareKind = 'video' | 'music' | 'novel' | 'comic'

/** 一次海报分享的完整入参（openShare 消费；items 同步进 prepare IPC，其余为渲染层自用） */
export interface ShareEntry {
  kind: ShareKind
  title: string
  sourceName?: string
  coverUrl?: string
  currentIndex?: number
  /** 海报标签「第 N 集 / 共 M 集」；缺省用「共 N 项」 */
  episodeLabel?: string
  items: Array<{ name: string, url?: string }>
  /** 手机点播按 epIndex 解析真实内容（video/music 回 url 可带 lyric、novel 回 content、comic 回 pages）；缺省 → 点播解析不可用 */
  resolver?: (epIndex: number) => Promise<{ url: string, lyric?: string } | { content: string } | { pages: string[] }>
  /** 手机遥控命令执行器（仅视频分享；返回桌面播放状态快照。progress 类命令只需执行不需回执） */
  commandHandler?: (cmd: {
    type: 'state' | 'toggle' | 'seek' | 'seekBy' | 'volume' | 'episode' | 'progress' | 'dlna-search' | 'dlna-cast'
    value?: number
    ep?: number
    t?: number
    dur?: number
  }) => Promise<{
    playing?: boolean, currentTime?: number, duration?: number, volume?: number,
    episodeIndex?: number, episodeCount?: number, episodeName?: string, devices?: Array<{ name: string, controlURL: string }>,
  } | void>
  /** 陈旧守卫（渲染层自用，不进 IPC payload）：海报生成耗时数秒，返回 true 时丢弃成品不弹窗 */
  isStale?: () => boolean
}

interface PosterModalState {
  /** 分享条目类型（弹窗文案按 kind 分流） */
  kind: ShareKind
  dataUrl: string
  filename: string
  /** 二维码实际内容（复制播放链接用；lan 回退 raw 时以实际生成为准） */
  qrPayload: string
  /** 二维码图片 dataURL：弹窗实时卡正/背面绘制，与 PNG 里烧录的同一 payload */
  qrDataUrl: string
  title: string
  coverUrl: string
  /** 「第 N 集 / 共 M 集」等；缺省「共 N 项」 */
  episodeLabel: string
  sourceName: string
}
type PosterQrMode = 'lan' | 'raw'
const POSTER_QR_MODE_KEY = 'zplayer:poster-qr-mode'
const MAX_REGISTERED_RESOLVERS = 16

function readPosterQrModePreference(): PosterQrMode {
  try {
    return localStorage.getItem(POSTER_QR_MODE_KEY) === 'raw' ? 'raw' : 'lan'
  }
  catch {
    return 'lan'
  }
}

// ─── 全局单例状态（module-level refs：多个页面/组件调用共享同一弹窗）───
const posterModal = ref<PosterModalState | null>(null)
const posterAction = ref<'' | 'weixin' | 'save' | 'copy' | 'copy-link'>('')
const posterGenerating = ref(false) // 生成中重入守卫：弹窗未开时连点按钮会叠出多个生成任务和 loading toast
/** 二维码实际指向（lan 请求失败会静默回退 raw，以实际生成为准） */
const posterQrMode = ref<PosterQrMode>('raw')

// ─── naive-ui message 注入：useMessage 依赖 n-message-provider 的组件上下文，模块顶层
// 拿不到；SharePosterModal（位于 provider 树内）setup 时注册进来。未注册时降级 console，
// 不阻塞生成链路（正常时序里弹层挂载远早于任何分享入口可被点击）。───
interface SharePosterMessageApi {
  success: (msg: string) => void
  error: (msg: string) => void
  warning: (msg: string) => void
  info: (msg: string) => void
  loading: (msg: string, options?: { duration?: number }) => { destroy: () => void }
}
let messageApi: SharePosterMessageApi | null = null

export function registerSharePosterMessageApi(api: SharePosterMessageApi | null) {
  messageApi = api
}

function notify(kind: 'success' | 'error' | 'warning' | 'info', msg: string) {
  if (messageApi) messageApi[kind](msg)
  else console.warn(`[share-poster] ${kind}: ${msg}`)
}

function notifyLoading(msg: string): { destroy: () => void } {
  return messageApi ? messageApi.loading(msg, { duration: 0 }) : { destroy: () => {} }
}

// ─── resolver 注册表（shareId → resolver + 可选命令执行器，Map 保序 = FIFO LRU）───
type ShareResolver = NonNullable<ShareEntry['resolver']>
type ShareCommandHandler = NonNullable<ShareEntry['commandHandler']>
const resolvers = new Map<string, { resolver: ShareResolver, commandHandler?: ShareCommandHandler }>()

function registerResolver(shareId: string, resolver: ShareResolver, commandHandler?: ShareCommandHandler) {
  if (!shareId) {
    // 老主进程 prepare 响应不带 id：海报仍可生成，但手机点播解析无从分派
    console.warn('[share-poster] prepare 响应缺 shareId，手机点播解析不可用')
    return
  }
  resolvers.delete(shareId) // 重注册先删再插 = 刷新为最新
  resolvers.set(shareId, { resolver, commandHandler })
  while (resolvers.size > MAX_REGISTERED_RESOLVERS) {
    const oldest = resolvers.keys().next().value
    if (oldest === undefined) break
    resolvers.delete(oldest)
  }
}

/** onShareResolve 载荷：{reqId, shareId, epIndex} 解析分支；{reqId, shareId, cmd} 遥控命令分支 */
interface ShareResolveRequestPayload {
  reqId: string
  shareId: string
  epIndex?: number
  cmd?: Parameters<NonNullable<ShareEntry['commandHandler']>>[0]
}

async function dispatchResolveRequest(payload: ShareResolveRequestPayload) {
  const reqId = payload?.reqId
  if (!reqId) return
  const registered = resolvers.get(String(payload.shareId || ''))
  // 命令分支：遥控/进度/投屏（progress 是 fire-and-forget，桌面无挂起等待回执）
  const cmd = payload.cmd
  if (cmd) {
    const handler = registered?.commandHandler
    if (!handler) {
      if (cmd.type !== 'progress') {
        await getDesktopPlatform().legacy.invoke('zplayer:share:resolve-reply', { reqId, error: '桌面端未接入遥控' }).catch(() => {})
      }
      return
    }
    try {
      const state = await handler(cmd)
      // progress 无挂起等待（回执被丢弃也无碍），其余命令必须回执
      await getDesktopPlatform().legacy.invoke('zplayer:share:resolve-reply', { reqId, state: state || {} })
    }
    catch (e: any) {
      await getDesktopPlatform().legacy.invoke('zplayer:share:resolve-reply', { reqId, error: e?.message || '命令执行失败' }).catch(() => {})
    }
    return
  }
  try {
    if (!registered) throw new Error('分享不存在或已过期，请在电脑上重新生成海报')
    const result = await registered.resolver(Number(payload.epIndex) || 0)
    if ('url' in result && result.url) {
      await getDesktopPlatform().legacy.invoke('zplayer:share:resolve-reply', { reqId, url: result.url, lyric: result.lyric })
    }
    else if ('content' in result && result.content) {
      await getDesktopPlatform().legacy.invoke('zplayer:share:resolve-reply', { reqId, content: result.content })
    }
    else if ('pages' in result && result.pages?.length) {
      await getDesktopPlatform().legacy.invoke('zplayer:share:resolve-reply', { reqId, pages: result.pages })
    }
    else {
      throw new Error('解析结果为空')
    }
  }
  catch (e: any) {
    await getDesktopPlatform().legacy.invoke('zplayer:share:resolve-reply', { reqId, error: e?.message || '解析失败' }).catch(() => {})
  }
}

let resolveListenerInstalled = false

/** 全局解析监听惰性安装一次（首个 openShare 时）；持续存活，与模块级注册表同生命周期 */
function ensureResolveListener() {
  if (resolveListenerInstalled) return
  resolveListenerInstalled = true
  getDesktopPlatform().legacy.on('zplayer:share:resolve-request', (payload) => {
    void dispatchResolveRequest(payload as ShareResolveRequestPayload)
  })
}

/** raw 二维码内容：当前指向条目的裸地址（非 http 或缺省 → 空串，由生成侧报错/回退） */
function rawPayloadOf(entry: ShareEntry): string {
  const idx = Math.min(Math.max(entry.currentIndex ?? 0, 0), Math.max(entry.items.length - 1, 0))
  const url = entry.items[idx]?.url || ''
  return /^https?:\/\//i.test(url) ? url : ''
}

/**
 * 按请求形态解析二维码 payload，返回实际生效形态、链接与回退原因。
 * lan：调 zplayer:share:prepare 换局域网选集页链接（服务按需拉起，首次数秒）并注册 resolver；
 * 失败（主进程无新 IPC / 未联网 / 端口占尽 / 服务起不来）回退 raw 但带回原因——
 * 海报生成永不被分享服务阻塞，但回退必须可观察（真机排查靠它）。
 */
async function resolveQrPayload(mode: PosterQrMode, entry: ShareEntry): Promise<{ mode: PosterQrMode, payload: string, fallbackReason?: string }> {
  const raw = rawPayloadOf(entry)
  // 没有条目就没有可推给主进程的数据（prepare 必拒），直接按 raw 形态走
  if (mode === 'raw' || !entry.items.length) return { mode: 'raw', payload: raw }
  try {
    const res = (await getDesktopPlatform().legacy.invoke('zplayer:share:prepare', {
      kind: entry.kind,
      title: entry.title || 'zplayer',
      sourceName: entry.sourceName || '',
      coverUrl: entry.coverUrl || '',
      currentIndex: entry.currentIndex ?? 0,
      items: entry.items,
    })) as { ok: boolean, url?: string, id?: string, error?: string } | undefined
    if (res?.ok && res.url) {
      if (entry.resolver) registerResolver(res.id || '', entry.resolver, entry.commandHandler)
      return { mode: 'lan', payload: res.url }
    }
    const reason = res?.error || '局域网选集服务未响应'
    console.warn(`[share-poster] 局域网选集链接获取失败，二维码回退裸播放地址: ${reason}`)
    return { mode: 'raw', payload: raw, fallbackReason: reason }
  }
  catch (e: any) {
    // 主进程没注册新 handler（老实例 / 打包态未更新）时 invoke 直接 reject，是最高频回退原因
    const reason = e?.message || '局域网选集服务调用失败'
    console.warn(`[share-poster] 局域网选集链接获取失败，二维码回退裸播放地址: ${reason}`)
    return { mode: 'raw', payload: raw, fallbackReason: reason }
  }
}

async function generatePoster(requested: PosterQrMode, entry: ShareEntry) {
  posterGenerating.value = true
  // 生成过程用轻量 loading toast 反馈，弹窗等成品就绪才打开（没有生成中的空卡片和布局跳动）
  const loadingMsg = notifyLoading('海报生成中…')
  try {
    const qr = await resolveQrPayload(requested, entry)
    if (qr.fallbackReason) {
      // lan 失败且连裸地址都没有（音乐等 url 缺省条目）：无法出码，只能带着原因报错
      if (!qr.payload) throw new Error(qr.fallbackReason)
      notify('warning', `局域网选集不可用，二维码已回退为播放地址（${qr.fallbackReason}）`)
    }
    if (!qr.payload) throw new Error('没有可扫码的内容')
    const episodeLabel = entry.episodeLabel || `共 ${entry.items.length} 项`
    const title = entry.title || 'zplayer'
    const [result, qrDataUrl] = await Promise.all([
      generateSharePoster({
        title,
        episodeLabel,
        sourceName: entry.sourceName || '',
        coverUrl: entry.coverUrl || '',
        qrPayload: qr.payload,
      }),
      generateQrDataUrl(qr.payload),
    ])
    loadingMsg.destroy()
    if (entry.isStale?.()) return // 生成耗时数秒，期间上下文已切换（如播放页换集）则旧成品不弹
    posterQrMode.value = qr.mode
    posterModal.value = {
      kind: entry.kind,
      dataUrl: result.dataUrl,
      filename: `${title}-海报.png`,
      qrPayload: qr.payload,
      qrDataUrl,
      title,
      coverUrl: entry.coverUrl || '',
      episodeLabel,
      sourceName: entry.sourceName || '',
    }
  }
  catch (e: any) {
    loadingMsg.destroy()
    // 上下文已切换（如播放页换集）的旧任务静默收场，同原 session 守卫口径
    if (!entry.isStale?.()) notify('error', `海报生成失败：${e?.message || '未知原因'}`)
  }
  finally {
    posterGenerating.value = false
  }
}

function closePosterModal() {
  posterModal.value = null
}

/** 最近一次 openShare 的 entry 快照（弹窗内切形态重新生成时复用同一份条目与 resolver） */
let lastEntry: ShareEntry | null = null

/** 全局分享入口：prepare IPC → 注册 resolver → 生成海报 → 弹窗（lan 失败回退 raw 并 toast 原因） */
async function openShare(entry: ShareEntry) {
  if (posterModal.value || posterGenerating.value) return
  lastEntry = entry
  posterAction.value = ''
  ensureResolveListener()
  await generatePoster(readPosterQrModePreference(), entry)
}

/** 海报弹窗内切换二维码形态：lan ↔ raw，切换即重新生成（海报保留到新成品替换） */
async function switchPosterQrMode() {
  if (!posterModal.value || posterGenerating.value) return
  const next: PosterQrMode = posterQrMode.value === 'lan' ? 'raw' : 'lan'
  try {
    localStorage.setItem(POSTER_QR_MODE_KEY, next)
  }
  catch { /* 隐私模式存不住就只影响本次会话后的默认值 */ }
  posterAction.value = ''
  if (lastEntry) await generatePoster(next, lastEntry)
}

/** 刷新二维码：同一 entry 重新 prepare（新 shareId 挪到 LRU 最新位 + 重注册 resolver），
 * 二维码/选集页立即恢复可用。老海报被 LRU 淘汰或手动失效后用它救回 */
async function refreshPosterQr() {
  if (!posterModal.value || posterGenerating.value || !lastEntry) return
  posterAction.value = ''
  await generatePoster(posterQrMode.value, lastEntry)
}

async function posterShareToWeixin(): Promise<boolean> {
  const modal = posterModal.value
  if (!modal || posterAction.value) return false
  posterAction.value = 'weixin'
  try {
    const res = (await getDesktopPlatform().legacy.invoke('zplayer:share:weixin-image', { dataUrl: modal.dataUrl })) as { ok: boolean, launched?: boolean, error?: string } | undefined
    if (res?.ok) {
      notify('success', res.launched
        ? '海报已复制并打开微信，在聊天窗口按 Ctrl+V 粘贴发送'
        : '海报已复制到剪贴板（微信未自动打开），打开微信后按 Ctrl+V 粘贴发送')
      closePosterModal()
      return true
    }
    notify('error', res?.error || '分享失败')
    return false
  }
  catch (e: any) {
    notify('error', `分享失败：${e?.message || '未知原因'}`)
    return false
  }
  finally {
    posterAction.value = ''
  }
}

/** 返回 true=保存成功（弹窗行内完成态闪烁依据） */
async function posterSave(): Promise<boolean> {
  const modal = posterModal.value
  if (!modal || posterAction.value) return false
  posterAction.value = 'save'
  try {
    const res = (await getDesktopPlatform().legacy.invoke('zplayer:share:save-file', { dataUrl: modal.dataUrl, filename: modal.filename })) as { ok: boolean, error?: string } | undefined
    const ok = res?.ok === true
    if (ok) notify('success', '海报已保存到下载目录')
    else notify('error', res?.error || '海报保存失败')
    return ok
  }
  catch (e: any) {
    notify('error', `保存失败：${e?.message || '未知原因'}`)
    return false
  }
  finally {
    posterAction.value = ''
  }
}

async function posterCopy() {
  const modal = posterModal.value
  if (!modal || posterAction.value) return
  posterAction.value = 'copy'
  try {
    const res = (await getDesktopPlatform().legacy.invoke('zplayer:share:copy-image', { dataUrl: modal.dataUrl })) as { ok: boolean, error?: string } | undefined
    if (res?.ok) notify('success', '海报已复制到剪贴板')
    else notify('error', res?.error || '剪贴板写入失败')
  }
  catch (e: any) {
    notify('error', `复制失败：${e?.message || '未知原因'}`)
  }
  finally {
    posterAction.value = ''
  }
}

/** 复制播放链接：二维码实际指向的 URL（lan 选集页/raw 裸地址，含回退后的实际态）。返回 true=复制成功 */
async function posterCopyLink(): Promise<boolean> {
  const modal = posterModal.value
  if (!modal || posterAction.value) return false
  posterAction.value = 'copy-link'
  try {
    await navigator.clipboard.writeText(modal.qrPayload)
    notify('success', '播放链接已复制')
    return true
  }
  catch (e: any) {
    notify('error', `复制失败：${e?.message || '未知原因'}`)
    return false
  }
  finally {
    posterAction.value = ''
  }
}

// ─── 首页/列表卡片悬浮分享入口（desktop main.js 注入 platform.cardShare 时调用）───

/**
 * 卡片分享：详情拉取 → 第一个非空 playUrls 线路 → parseEpisodeUrl 拆集 → openShare。
 * resolver 闭包携带 siteId/videoId/playFlag/集列表，手机点播按 epIndex 直取解析
 * （同 Player 海报链，参考 resolveAndPlay / usePlaybackSource）；详情拉取期间 loading toast。
 * opts.siteId：收藏/历史条目属于各自来源站（不一定是当前站），传入后用该站 adapter 解析。
 */
export async function openVideoCardShare(film: CmsVideo, opts?: { siteId?: string }): Promise<void> {
  const siteId = opts?.siteId || useSiteStore().currentSiteId || ''
  const adapter = useSource().getAdapter(siteId)
  if (!adapter?.capabilities.detail || !adapter.getVideoDetail) {
    notify('warning', '当前源不支持详情拉取，无法分享')
    return
  }
  const loadingMsg = notifyLoading('正在获取剧集信息…')
  let detail: CmsVideoDetail | null = null
  try {
    detail = await adapter.getVideoDetail(film.id)
  }
  catch (e: any) {
    loadingMsg.destroy()
    notify('error', `获取剧集信息失败：${e?.message || '未知原因'}`)
    return
  }
  loadingMsg.destroy()
  const flagIndex = (detail?.playUrls || []).findIndex(urls => (urls || []).length > 0)
  if (!detail || flagIndex < 0) {
    notify('warning', '该影片没有可分享的剧集')
    return
  }
  const playFlag = detail.playFlags[flagIndex] || ''
  // 集数 url 必须经 parseEpisodeUrl 拆「第N集$url」复合串（CMS MAC 格式集名在 $ 前）；
  // 非 http 集（本地/磁力混播）直接不进分享，同 Player 海报链口径。
  // index 保留原始位次：混播列表被滤集让位次前移，resolver 缓存 key（playFlag#epIndex）
  // 必须按原始位次派生，否则 preferCache 会撞错集的本地缓存
  const episodes = (detail.playUrls[flagIndex] || []).map((raw, i) => {
    const parsed = parseEpisodeUrl(raw, i)
    return { name: parsed.name, url: parsed.url, index: i }
  })
  const items = episodes.filter(ep => /^https?:\/\//i.test(ep.url))
  if (!items.length) {
    notify('warning', '该影片没有可分享的剧集')
    return
  }
  const resolveSource = usePlaybackSourceResolver()
  await openShare({
    kind: 'video',
    title: film.name || 'zplayer',
    sourceName: useSiteStore().sites.find(s => s.id === siteId)?.name || useSiteStore().currentSite?.name || '',
    coverUrl: film.pic || detail.pic || '',
    currentIndex: 0,
    items,
    resolver: async (epIndex) => {
      const ep = items[epIndex]
      if (!ep) throw new Error('集数不存在')
      const source = await resolveSource({
        siteId,
        videoId: film.id,
        epIndex: ep.index,
        playFlag,
        rawUrl: ep.url,
      })
      if (!source.onlineUrl) throw new Error('播放地址解析失败')
      return { url: source.onlineUrl }
    },
  })
}

/**
 * 小说卡片/详情页共用分享入口：拉取整本书章节 → openShare（kind novel）。
 * resolver 闭包携带 site/bookId/章节快照，手机点播按 epIndex 取正文（novel 回 content）。
 */
export async function openNovelBookShare(info: { site: string, bookId: string, title?: string, coverUrl?: string }): Promise<void> {
  const loadingMsg = notifyLoading('正在获取章节目录…')
  let book: Awaited<ReturnType<typeof getNovelBookDetail>> | null = null
  let chapters: Awaited<ReturnType<typeof getNovelBookDetail>>['chapters'] = []
  try {
    book = await getNovelBookDetail(info.site, info.bookId)
    if (book?.chapters?.length) {
      chapters = book.chapters
      // 分页源详情接口只给首页 ~100 章（同 NovelDetail::prepareFullChapters 口径）：
      // totalPages > 1 时并发补齐全部分页取较长者；超服务端 500 上限由服务端截断
      if ((book.totalPages || 1) > 1) {
        const all = await preloadNovelAllChapters(info.site, info.bookId)
        if (all.length > chapters.length) chapters = all
      }
    }
  }
  catch (e: any) {
    loadingMsg.destroy()
    notify('error', `获取章节目录失败：${e?.message || '未知原因'}`)
    return
  }
  loadingMsg.destroy()
  if (!chapters.length) {
    notify('warning', '该书没有可分享的章节')
    return
  }
  await openShare({
    kind: 'novel',
    title: info.title || book.title || 'zplayer',
    sourceName: getNovelAdapter(info.site)?.name || info.site,
    coverUrl: info.coverUrl || book.coverUrl || '',
    episodeLabel: `共 ${chapters.length} 章`,
    items: chapters.map(c => ({ name: c.title, url: c.url || c.id })),
    resolver: async (epIndex) => {
      const chapter = chapters[epIndex]
      if (!chapter) throw new Error(`第 ${epIndex + 1} 章不存在`)
      const content = await getNovelChapterContent(info.site, info.bookId, chapter.id, chapter.url)
      if (!content) throw new Error(`第 ${epIndex + 1} 章正文为空`)
      return { content }
    },
  })
}

/**
 * 漫画卡片/详情页共用分享入口：拉取整本书章节目录（跨卷分组扁平化，≤500 话服务端同上限）
 * → openShare（kind comic）。resolver 闭包携带 site/bookId/章节快照，手机点播按 epIndex
 * 取章节图片页（comic 回 pages，图片经 /stream 代理带 UA/Referer 与门禁）。
 */
export async function openComicCardShare(item: { site: string, bookId: string, title?: string, coverUrl?: string }): Promise<void> {
  const loadingMsg = notifyLoading('正在获取章节目录…')
  const chapters: Array<{ id: string, title: string, groupId?: string }> = []
  try {
    const book = await getComicBookDetail(item.site, item.bookId)
    // 组间并行（每组内保持串行翻页）：多卷漫画目录拉取耗时 = 最慢组而非各组之和；
    // 组内去重后跨组再按 id 去重（部分源不同卷可能返回重复章节）
    const perGroup = await Promise.all((book.groups || []).map(async (group) => {
      const list: Array<{ id: string, title: string, groupId?: string }> = []
      const seenInGroup = new Set<string>()
      for (let page = 1; page <= 100; page++) {
        const batch = await getComicChapters(item.site, item.bookId, group.id, page)
        if (!batch.length) break
        for (const ch of batch) {
          if (seenInGroup.has(ch.id)) continue
          seenInGroup.add(ch.id)
          list.push(ch)
        }
      }
      return list
    }))
    const seen = new Set<string>()
    outer: for (const list of perGroup) {
      for (const ch of list) {
        if (seen.has(ch.id)) continue
        seen.add(ch.id)
        chapters.push(ch)
        if (chapters.length >= 500) break outer
      }
    }
  }
  catch (e: any) {
    loadingMsg.destroy()
    notify('error', `获取章节目录失败：${e?.message || '未知原因'}`)
    return
  }
  loadingMsg.destroy()
  if (!chapters.length) {
    notify('warning', '该漫画没有可分享的章节')
    return
  }
  await openShare({
    kind: 'comic',
    title: item.title || 'zplayer',
    sourceName: getComicAdapter(item.site)?.name || item.site,
    coverUrl: item.coverUrl || '',
    episodeLabel: `共 ${chapters.length} 话`,
    items: chapters.map(c => ({ name: c.title, url: c.id })),
    resolver: async (epIndex) => {
      const chapter = chapters[epIndex]
      if (!chapter) throw new Error(`第 ${epIndex + 1} 话不存在`)
      const content = await getComicChapterContent(item.site, item.bookId, chapter.id)
      const pages = (content.pages || []).map(p => p.url).filter(u => /^https?:\/\//i.test(u))
      if (!pages.length) throw new Error(`第 ${epIndex + 1} 话图片为空`)
      return { pages }
    },
  })
}

/** 全局分享桥：弹窗四态 + 操作方法（SharePosterModal 直接消费）+ 各入口的 openShare */
export function useSharePoster(): {
  posterModal: typeof posterModal
  posterAction: typeof posterAction
  posterGenerating: typeof posterGenerating
  posterQrMode: typeof posterQrMode
  openShare: typeof openShare
  switchPosterQrMode: typeof switchPosterQrMode
  refreshPosterQr: typeof refreshPosterQr
  posterShareToWeixin: typeof posterShareToWeixin
  posterSave: typeof posterSave
  posterCopy: typeof posterCopy
  posterCopyLink: typeof posterCopyLink
  closePosterModal: typeof closePosterModal
} {
  return {
    posterModal,
    posterAction,
    posterGenerating,
    posterQrMode,
    openShare,
    switchPosterQrMode,
    refreshPosterQr,
    posterShareToWeixin,
    posterSave,
    posterCopy,
    posterCopyLink,
    closePosterModal,
  }
}
