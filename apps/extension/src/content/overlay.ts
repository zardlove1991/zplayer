// 覆盖层主编排（批2-批4）：站内播放器正上方盖 shadow DOM 容器——定位、header（状态/换源/
// 桌面端接力/关闭）、takeover Port 接线、同步桌面源动作、深链接力。
// 职责已拆分：播放器生命周期 → overlay-player.ts（DPlayer + hls + 广告剥离 + 样式镜像）；
// 换源侧栏渲染 → overlay-panel.ts（纯入参出参）；DOM 构造器 → dom.ts。
// 原播放器只 pause 不 remove（防站点 JS 异常）；关闭即拆 host 还原。
import type {
  BackgroundResponse,
  ResolvePlayEpisode,
  ScoredCandidate,
  TakeoverPortMessage,
} from '../shared/messages'
import type { Recognition } from '../recognition'
import { setAdStripEnabled } from './ad-strip-loader'
import { DEEP_LINK_SCHEME } from '@zplayer/shared/extension-bridge/contracts'
import { el, waveSvg } from './dom'
import { createOverlayPlayer, mirrorDPlayerCss } from './overlay-player'
import { renderPanel } from './overlay-panel'
import { isExtFavorite, scheduleCollectionPush, toggleExtFavorite, upsertWatchProgress } from '../shared/watch-state'

const HOST_ID = 'zplayer-ext-overlay-host'

function sendBg(msg: unknown): Promise<BackgroundResponse> {
  return chrome.runtime.sendMessage(msg)
}

interface OverlayHandle {
  destroy: () => void
}

export function mountTakeoverOverlay(rec: Recognition, opts: { onDestroyed?: () => void } = {}): OverlayHandle {
  // 广告过滤开关（chrome.storage 异步读好缓存进 loader 模块变量——load() 是同步热路径）
  chrome.storage.local.get('zplayer:ad-strip').then((got) => {
    if (typeof got?.['zplayer:ad-strip'] === 'boolean') setAdStripEnabled(got['zplayer:ad-strip'])
  }).catch(() => { /* 读不到按默认开 */ })

  // ---------- 定位：最大的 video 元素矩形；没有则居中盒子 ----------
  // shadow 内的 DPlayer video 不会被 document.querySelectorAll 捞到，无自我定位递归
  const host = document.createElement('div')
  host.id = HOST_ID
  host.style.cssText = 'position:fixed;z-index:2147483647;'
  // open 而非 closed：站点脚本本来就能 remove 整个 host（closed 防不了），closed 反而挡住
  // DevTools 调试与浏览器冒烟脚本（scripts/browser-smoke.mjs）经 shadowRoot 驱动断言
  const shadow = host.attachShadow({ mode: 'open' })

  const updatePos = () => {
    const v = pickLargestVideo()
    if (v) {
      const r = v.getBoundingClientRect()
      Object.assign(host.style, {
        left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`,
      })
    }
    else {
      const w = Math.min(960, window.innerWidth * 0.9)
      const h = Math.min(540, window.innerHeight * 0.6)
      Object.assign(host.style, {
        left: `${(window.innerWidth - w) / 2}px`, top: `${(window.innerHeight - h) / 2}px`,
        width: `${w}px`, height: `${h}px`,
      })
    }
  }
  updatePos()
  window.addEventListener('resize', updatePos)
  window.addEventListener('scroll', updatePos, true)

  // ---------- shadow DOM 结构 ----------
  shadow.innerHTML = `<style>${STYLES}</style>`
  mirrorDPlayerCss(shadow) // 此刻 head 里已有（content script 加载即注入），兜底失败在 playUrl 重试
  const root = el('div', 'zp-root')
  shadow.appendChild(root)

  const header = el('div', 'zp-header')
  const wave = el('span', 'zp-wave')
  wave.innerHTML = waveSvg(34, 10)
  const titleEl = el('span', 'zp-title', `zplayer 接管 ·《${rec.title}》`)
  const statusEl = el('span', 'zp-status', '准备中…')
  // 批3 按钮：换源（侧栏显隐）+ 收藏（同步到桌面端）+ 桌面端接力 + 关闭
  const switchBtn = el('button', 'zp-btn', '换源')
  const favBtn = el('button', 'zp-btn', '☆ 收藏')
  const relayBtn = el('button', 'zp-btn', '🖥 桌面端')
  const closeBtn = el('button', 'zp-btn zp-close', '✕ 关闭')
  header.append(wave, titleEl, statusEl, favBtn, switchBtn, relayBtn, closeBtn)

  const body = el('div', 'zp-body')
  const playerBox = el('div', 'zp-player')
  const side = el('div', 'zp-side')
  const sideTitle = el('div', 'zp-side-title', '换源')
  const sideList = el('div', 'zp-side-list')
  side.append(sideTitle, sideList)
  body.append(playerBox, side)

  root.append(header, body)

  // ---------- 编排状态 ----------
  let destroyed = false
  let currentUrl = ''
  let currentEpisodes: ResolvePlayEpisode[] = []
  let currentEpisodeIdx = 0
  let currentVideoName = ''
  let currentVideoPic = ''
  // 当前选中候选（供选集切换复用 siteId/videoId）
  let activeSiteId = ''
  let activeVideoId = ''
  let candidates: ScoredCandidate[] = []
  // takeover Port 生命周期归 overlay 管；「同步桌面源后重跑」= 断旧口重连新口（见 wireTakeoverPort），
  // 绝不走 destroy()——destroy 会触发 onDestroyed 清 handle、浮条闪回
  let port: chrome.runtime.Port | null = null
  // 首轮搜索完成前空态不显示按钮（区分「正在找」与「找完了没有」）
  let searched = false
  let syncing = false

  function setStatus(text: string) {
    if (destroyed) return
    statusEl.textContent = text
  }

  // ---------- 播放器（seam：overlay-player） ----------
  const player = createOverlayPlayer(playerBox, {
    shadow,
    onFatal: msg => setStatus(`⚠ 播放失败：${msg}`),
    // 观看进度节流（10s 一拍）→ 本地记录 + 5s 防抖经 SW 推送桌面端（随桌面 WebDAV 同步上传）
    onProgress: (progress, duration) => {
      if (destroyed || !activeSiteId || !activeVideoId || !currentUrl) return
      void upsertWatchProgress({
        id: activeVideoId,
        siteId: activeSiteId,
        name: currentVideoName || rec.title,
        ...(currentVideoPic ? { pic: currentVideoPic } : {}),
        episodeIndex: currentEpisodeIdx,
        episodeName: currentEpisodes[currentEpisodeIdx]?.name || '',
        url: currentUrl,
        progress,
        duration,
      })
      scheduleCollectionPush(() => { chrome.runtime.sendMessage({ type: 'sync-collection-push' }).catch(() => {}) })
    },
  })

  function renderSidePanel(currentIndex: number) {
    renderPanel(sideList, {
      candidates,
      episodes: currentEpisodes,
      currentIndex,
      activeSiteId,
      activeVideoId,
      searched,
    }, {
      onCandidate: (siteId, videoId) => { void resolveAndPlay(siteId, videoId, { episodeNumber: rec.episode }) },
      onEpisode: (index) => { if (activeSiteId && activeVideoId) void resolveAndPlay(activeSiteId, activeVideoId, { episodeIndex: index }) },
      onSyncDesktop: btn => { void runDesktopSync(btn) },
      onOpenOptions: () => {
        // 扩展重载瞬间 sendMessage 会同步 throw（context invalidated）——sync throw 也要接住
        Promise.resolve()
          .then(() => sendBg({ type: 'open-options' }))
          .catch(() => setStatus('⚠ 打开源管理失败'))
      },
    })
  }

  async function resolveAndPlay(siteId: string, videoId: string, episode: { episodeIndex?: number, episodeNumber?: number } = {}) {
    // 手动选源/选集 = 用户已做决定：掐断在途的自动选优 Port，迟到的 done 不再覆盖用户选择
    try { port?.disconnect() }
    catch { /* 已断 */ }
    setStatus('解析播放地址…')
    try {
      const resp = await sendBg({ type: 'resolve-play', siteId, videoId, episodeIndex: episode.episodeIndex, episodeNumber: episode.episodeNumber })
      if (destroyed) return
      if (!resp?.ok || !('kind' in resp) || resp.kind !== 'resolve-play') {
        setStatus(`⚠ ${resp?.ok === false ? resp.error : '解析失败'}`)
        return
      }
      activeSiteId = siteId
      activeVideoId = videoId
      currentEpisodes = resp.episodes
      currentEpisodeIdx = resp.currentIndex
      currentVideoName = resp.name || rec.title
      currentVideoPic = candidates.find(c => c.siteId === siteId && c.videoId === videoId)?.pic || ''
      titleEl.textContent = `zplayer 接管 ·《${resp.name || rec.title}》`
      setStatus(`播放中 · 第 ${resp.currentIndex + 1}/${resp.episodes.length} 集 · ${resp.resolvedVia === 'direct' ? '直链' : resp.resolvedVia === 'playUrl' ? '已解析' : '播放页提取'}`)
      renderSidePanel(resp.currentIndex)
      currentUrl = resp.url
      player.play(resp.url)
      void refreshFavBtn()
    }
    catch (err) {
      setStatus(`⚠ ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  // ---------- header 按钮事件 ----------
  switchBtn.addEventListener('click', () => {
    side.classList.toggle('zp-side-hidden')
  })

  async function refreshFavBtn() {
    if (!activeSiteId || !activeVideoId) { favBtn.textContent = '☆ 收藏'; return }
    const fav = await isExtFavorite(activeVideoId, activeSiteId).catch(() => false)
    if (!destroyed) favBtn.textContent = fav ? '★ 已收藏' : '☆ 收藏'
  }

  favBtn.addEventListener('click', () => {
    if (!activeSiteId || !activeVideoId) {
      setStatus('⚠ 播放开始后才能收藏')
      return
    }
    const name = currentVideoName || rec.title
    void toggleExtFavorite({
      id: activeVideoId,
      siteId: activeSiteId,
      name,
      ...(currentVideoPic ? { pic: currentVideoPic } : {}),
      addedAt: Date.now(),
    })
      .then(async (nowFav) => {
        void refreshFavBtn()
        // 单集收藏粒度：收藏动作同时落一条观看进度（当前集+已看进度）——桌面端收藏页
        // 点开时 Detail 读历史「继续播放第 N 集」直达收藏的那集，收藏条目本身零 schema 变更。
        if (nowFav && currentEpisodes[currentEpisodeIdx] && currentUrl) {
          await upsertWatchProgress({
            id: activeVideoId,
            siteId: activeSiteId,
            name,
            ...(currentVideoPic ? { pic: currentVideoPic } : {}),
            episodeIndex: currentEpisodeIdx,
            episodeName: currentEpisodes[currentEpisodeIdx].name || '',
            url: currentUrl,
            progress: player.currentProgress,
            duration: player.currentDuration,
          }).catch(() => {})
        }
        setStatus(nowFav ? '★ 已加入收藏（将同步到桌面端）' : '已取消收藏（将同步到桌面端）')
        scheduleCollectionPush(() => { chrome.runtime.sendMessage({ type: 'sync-collection-push' }).catch(() => {}) })
      })
      .catch(() => setStatus('⚠ 收藏失败'))
  })

  relayBtn.addEventListener('click', () => {
    if (!/^https?:\/\//i.test(currentUrl)) {
      setStatus('⚠ 当前无可接力地址（等播放开始后再试）')
      return
    }
    setStatus('发送到桌面端中…')
    // content script 直连本机桥会被 CORS 拦（host_permissions 不豁免 content script）——
    // 经 SW 代发：源桥 HTTP 直连优先（无原生确认框），桌面未运行回落协议冷启动
    sendBg({ type: 'relay-desktop-play', url: currentUrl, name: titleEl.textContent?.replace(/^zplayer 接管 ·《|》$/g, '') || rec.title })
      .then((resp) => {
        if (!resp?.ok || !('kind' in resp) || resp.kind !== 'relay-desktop-play') {
          setStatus(`⚠ 接力失败：${resp && resp.ok === false ? resp.error : '响应异常'}`)
          return
        }
        if (resp.via === 'bridge') setStatus('✓ 已发送到桌面端播放')
        else setStatus('已唤起桌面端（浏览器可能弹出系统确认框）')
      })
      .catch(err => setStatus(`⚠ 接力失败：${err instanceof Error ? err.message : String(err)}`))
  })

  // ---------- takeover Port 接线（自动选优 + 降级链，进度流式） ----------
  /**
   * 建立/重建 takeover Port 并发起自动选优。重跑场景（同步桌面源后）复用同一个 overlay：
   * 断旧口 → 重置候选/选集/当前源 → 连新口重发初始请求——不销毁不重建 DOM。
   * 监听器带 port 归属校验（port !== p 的迟到消息直接丢弃），旧口迟到的 done 不会污染新一轮。
   */
  function wireTakeoverPort() {
    try { port?.disconnect() }
    catch { /* 已断 */ }
    candidates = []
    currentEpisodes = []
    activeSiteId = ''
    activeVideoId = ''
    searched = false
    setStatus('自动寻找中…')
    renderSidePanel(-1)
    const p = chrome.runtime.connect({ name: 'takeover' })
    port = p
    // SW 被杀/5 分钟硬顶：Port 断开，状态行不能永远停在「自动寻找 · 第 k/N 源」
    p.onDisconnect.addListener(() => {
      if (destroyed || port !== p) return
      setStatus('⚠ 后台服务中断（浏览器回收），请重新接管或手动从候选选择')
    })
    p.onMessage.addListener((msg: TakeoverPortMessage) => {
      if (destroyed || port !== p) return
      if (msg.type === 'progress') {
        setStatus(`自动寻找 · 第 ${msg.tried}/${msg.total} 源 · ${msg.siteName}`)
      }
      else if (msg.type === 'candidates') {
        searched = true
        candidates = [...msg.candidates]
        renderSidePanel(-1)
      }
      else if (msg.type === 'done') {
        searched = true
        if (msg.ok) {
          candidates = [...msg.candidates]
          activeSiteId = msg.chosen.siteId
          activeVideoId = msg.chosen.videoId
          currentEpisodes = msg.episodes
          currentEpisodeIdx = msg.currentIndex
          currentVideoName = msg.name || rec.title
          currentVideoPic = msg.candidates.find(c => c.siteId === msg.chosen.siteId && c.videoId === msg.chosen.videoId)?.pic || ''
          titleEl.textContent = `zplayer 接管 ·《${msg.name || rec.title}》`
          setStatus(`播放中 · ${msg.chosen.siteName} · 第 ${msg.currentIndex + 1}/${msg.episodes.length} 集 · ${msg.resolvedVia === 'direct' ? '直链' : msg.resolvedVia === 'playUrl' ? '已解析' : '播放页提取'}`)
          renderSidePanel(msg.currentIndex)
          currentUrl = msg.url
          player.play(msg.url)
          void refreshFavBtn()
        }
        else {
          setStatus(`⚠ ${msg.error}`)
          candidates = [...msg.candidates]
          renderSidePanel(-1)
        }
      }
    })
    p.postMessage({ keyword: rec.title, episode: rec.episode })
  }

  /** 空态「同步桌面源」按钮：SW 拉取 → 有源则原地重跑接管，无源/失败如实显示 */
  async function runDesktopSync(btn: HTMLButtonElement) {
    if (syncing) return
    syncing = true
    btn.disabled = true
    btn.textContent = '同步中…'
    try {
      const resp = await sendBg({ type: 'sync-desktop-sites' })
      if (destroyed) return
      if (!resp?.ok || !('kind' in resp) || resp.kind !== 'sync-desktop-sites') {
        setStatus(`⚠ 同步失败：${resp && resp.ok === false ? resp.error : '响应异常'}`)
        return
      }
      if (!resp.count) {
        setStatus(`⚠ 桌面端没有可同步的源${resp.skipped.length ? `（跳过 ${resp.skipped.length} 个，如：${resp.skipped[0].name}——${resp.skipped[0].reason}）` : ''}`)
        return
      }
      setStatus(`已同步 ${resp.count} 个源，正在重试…`)
      wireTakeoverPort()
    }
    catch (err) {
      if (!destroyed) setStatus(`⚠ 同步失败：${err instanceof Error ? err.message : String(err)}`)
    }
    finally {
      syncing = false
      // wireTakeoverPort 已重渲染侧栏（按钮节点被替换），还原无害
      btn.disabled = false
      btn.textContent = '⟳ 同步桌面源'
    }
  }

  // ---------- 挂载 + takeover Port 接线 ----------
  document.documentElement.appendChild(host)
  // 原播放器全部暂停（不 remove，防站点脚本异常）
  document.querySelectorAll('video').forEach(v => v.pause())

  wireTakeoverPort()

  function destroy() {
    if (destroyed) return
    destroyed = true
    try { port?.disconnect() }
    catch { /* 已断 */ }
    player.destroy()
    window.removeEventListener('resize', updatePos)
    window.removeEventListener('scroll', updatePos, true)
    host.remove()
    // 收尾：有未推送的收藏/观看记录就立即冲洗一次（fire-and-forget，SW 唤醒代发）
    try { chrome.runtime.sendMessage({ type: 'sync-collection-push' }).catch(() => {}) } catch { /* 上下文已失效 */ }
    // 通知调用方（content 清 overlayHandle + 重识别）——不通知则插件在本 tab 永久失能
    opts.onDestroyed?.()
  }
  closeBtn.addEventListener('click', destroy)

  return { destroy }
}

function pickLargestVideo(): HTMLVideoElement | null {
  // document 级查询天然不含 shadow DOM 内的 DPlayer video，只会命中宿主页播放器
  const videos = Array.from(document.querySelectorAll('video'))
  let best: HTMLVideoElement | null = null
  let bestArea = 0
  for (const v of videos) {
    const r = v.getBoundingClientRect()
    const area = r.width * r.height
    if (area > bestArea) {
      bestArea = area
      best = v
    }
  }
  return bestArea >= 200 * 100 ? best : null
}

const STYLES = `
/* 午夜调谐台（与 options/popup 同一设计语言）：墨蓝黑 / 磷光青 / 等宽读数 / 取景框角标 */
.zp-root { all: initial; position: relative; display: flex; flex-direction: column; width: 100%; height: 100%;
  background: #0b0f14; color: #dde7f0; font: 13px/1.5 system-ui, -apple-system, 'Segoe UI', 'Microsoft YaHei UI', sans-serif;
  border-radius: 6px; overflow: hidden; box-shadow: 0 8px 32px rgba(0,0,0,.5); border: 1px solid #1b2836; }
.zp-root::before, .zp-root::after { content: ''; position: absolute; width: 14px; height: 14px;
  z-index: 3; pointer-events: none; opacity: .85; }
.zp-root::before { top: 0; left: 0; border-top: 2px solid #56d4ff; border-left: 2px solid #56d4ff; }
.zp-root::after { bottom: 0; right: 0; border-bottom: 2px solid #56d4ff; border-right: 2px solid #56d4ff; }
.zp-header { display: flex; align-items: center; gap: 8px; padding: 7px 12px; background: #0c131b;
  border-bottom: 1px solid #1b2836; }
.zp-wave { display: inline-flex; flex: none; }
.zp-wave svg { width: 34px; height: 10px; stroke: #56d4ff; stroke-width: 1.5; fill: none; opacity: .85; }
.zp-title { font-weight: 700; letter-spacing: .02em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.zp-status { color: #8fa1b3; font-family: 'Cascadia Mono', Consolas, 'Courier New', monospace; font-size: 11px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; text-align: right; }
.zp-btn { all: unset; cursor: pointer; padding: 3px 11px; border-radius: 4px; background: transparent;
  border: 1px solid #24344a; color: #dde7f0; font-size: 12px; font-weight: 600; flex: none; transition: all .15s; }
.zp-btn:hover { border-color: #56d4ff; color: #56d4ff; }
.zp-btn:active { transform: translateY(1px); }
.zp-close { color: #ff6b6b; border-color: transparent; }
.zp-close:hover { color: #ff6b6b; border-color: rgba(255,107,107,.4); }
.zp-body { flex: 1; display: flex; min-height: 0; }
.zp-player { flex: 1; min-width: 0; position: relative; background: #000; }
/* DPlayer 1.27.1 把 dplayer 类加在容器元素自身（非子元素）——选择器必须是同元素 */
.zp-player.dplayer { width: 100%; height: 100%; }
.zp-side { width: 264px; flex: none; background: #0a1017; border-left: 1px solid #1b2836; display: flex; flex-direction: column; min-height: 0; }
.zp-side-hidden { display: none; }
.zp-side-title { padding: 9px 11px 4px; font-size: 10.5px; color: #5c6f82; font-weight: 700; letter-spacing: .14em; }
.zp-side-title::before { content: '▍'; color: #56d4ff; margin-right: 2px; }
.zp-side-list { flex: 1; overflow-y: auto; padding: 0 6px 8px; }
.zp-hit { display: flex; gap: 8px; padding: 7px 8px; border-radius: 4px; cursor: pointer;
  border-left: 2px solid transparent; transition: background .12s, border-color .12s; }
.zp-hit:hover { background: rgba(86,212,255,.05); border-left-color: #56d4ff; }
.zp-hit-cur { background: rgba(86,212,255,.09); border-left-color: #56d4ff; }
.zp-hit-poster { width: 42px; height: 56px; object-fit: cover; border-radius: 3px; flex: none;
  border: 1px solid #1b2836; background: #111a24; }
.zp-hit-poster-empty { background: linear-gradient(135deg, #111a24, #0a1017); }
.zp-hit-body { min-width: 0; flex: 1; align-self: center; }
.zp-hit-name { font-size: 13px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.zp-hit-sub { display: flex; gap: 6px; flex-wrap: wrap; color: #8fa1b3; font-size: 11px; margin-top: 3px;
  font-family: 'Cascadia Mono', Consolas, 'Courier New', monospace; }
.zp-hit-src { color: #56d4ff; }
.zp-hit-score { color: #c9d6e2; }
.zp-empty { color: #8fa1b3; padding: 10px; font-size: 12px; }
.zp-empty-actions { display: flex; gap: 6px; padding: 2px 10px 12px; }
.zp-action-btn { all: unset; cursor: pointer; background-color: #0e7ec2;
  background-image: linear-gradient(180deg, #1191d8, #0e7ec2); color: #fff; border-radius: 4px;
  padding: 5px 13px; font-size: 12px; font-weight: 700; flex: none; transition: background .15s, transform .15s, opacity .15s; }
.zp-action-btn:hover { background-color: #1494d6; }
.zp-action-btn:active { transform: translateY(1px); }
.zp-action-btn:disabled { opacity: .6; cursor: default; }
/* 选集网格：自适应等宽大芯片（触控友好），当前集实底高亮 */
.zp-eps-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(52px, 1fr)); gap: 5px; padding: 4px 2px 8px; }
.zp-ep { all: unset; cursor: pointer; background: #111a24; border: 1px solid #24344a; border-radius: 4px;
  padding: 6px 0; font-size: 12px; color: #dde7f0; text-align: center; transition: all .12s;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.zp-ep:hover { border-color: #56d4ff; color: #56d4ff; }
.zp-ep:active { transform: translateY(1px); }
.zp-ep-cur { background: #0e7ec2; border-color: transparent; color: #fff; font-weight: 700; }
`
