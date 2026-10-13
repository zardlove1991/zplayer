// 覆盖层播放器（批2+批3）：站内播放器正上方盖 shadow DOM 容器，hls.js + m3u8-strip 内嵌。
// 批3 增：接管即自动选优（takeover Port 流式进度 + 降级链）、控制条常驻换源按钮（带分数候选）、
// 「用桌面端打开」深链按钮（zplayer://play，未装桌面端由浏览器原生提示如实降级）。
// 原播放器只 pause 不 remove（防站点 JS 异常）；关闭即拆 host 还原。
import Hls from 'hls.js'
import type {
  BackgroundResponse,
  ResolvePlayEpisode,
  ScoredCandidate,
  TakeoverPortMessage,
} from '../shared/messages'
import type { Recognition } from '../recognition'
import { createAdStripLoader, setAdStripEnabled } from './ad-strip-loader'

const HOST_ID = 'zplayer-ext-overlay-host'
const NATIVE_MEDIA_RE = /\.(mp4|mkv|webm|flv)(?:[?#]|$)/i

function sendBg(msg: unknown): Promise<BackgroundResponse> {
  return chrome.runtime.sendMessage(msg)
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}

interface OverlayHandle {
  destroy: () => void
}

export function mountTakeoverOverlay(rec: Recognition): OverlayHandle {
  // 广告过滤开关（chrome.storage 异步读好缓存进 loader 模块变量——load() 是同步热路径）
  chrome.storage.local.get('zplayer:ad-strip').then((got) => {
    if (typeof got?.['zplayer:ad-strip'] === 'boolean') setAdStripEnabled(got['zplayer:ad-strip'])
  }).catch(() => { /* 读不到按默认开 */ })

  // ---------- 定位：最大的 video 元素矩形；没有则居中盒子 ----------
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
  const root = el('div', 'zp-root')
  shadow.appendChild(root)

  const header = el('div', 'zp-header')
  const titleEl = el('span', 'zp-title', `zplayer 接管 ·《${rec.title}》`)
  const statusEl = el('span', 'zp-status', '准备中…')
  const closeBtn = el('button', 'zp-btn zp-close', '✕ 关闭')
  header.append(titleEl, statusEl, closeBtn)

  const body = el('div', 'zp-body')
  const video = document.createElement('video')
  video.playsInline = true
  const side = el('div', 'zp-side')
  const sideTitle = el('div', 'zp-side-title', '换源')
  const sideList = el('div', 'zp-side-list')
  side.append(sideTitle, sideList)
  body.append(video, side)

  const controls = el('div', 'zp-controls')
  const playBtn = el('button', 'zp-btn', '⏸')
  const curTime = el('span', 'zp-time', '00:00')
  const seek = document.createElement('input')
  seek.type = 'range'
  seek.min = '0'
  seek.max = '0'
  seek.step = '0.1'
  seek.value = '0'
  seek.className = 'zp-seek'
  const durTime = el('span', 'zp-time', '00:00')
  const rateSel = document.createElement('select')
  rateSel.className = 'zp-rate'
  for (const r of [0.5, 0.75, 1, 1.25, 1.5, 2, 3]) {
    const opt = document.createElement('option')
    opt.value = String(r)
    opt.textContent = `${r}x`
    if (r === 1) opt.selected = true
    rateSel.append(opt)
  }
  const vol = document.createElement('input')
  vol.type = 'range'
  vol.min = '0'
  vol.max = '1'
  vol.step = '0.05'
  vol.value = '1'
  vol.className = 'zp-vol'
  // 批3 新按钮：换源（切换侧栏显隐）+ 桌面端接力（zplayer:// 深链，未装由浏览器如实提示）
  const switchBtn = el('button', 'zp-btn', '换源')
  const relayBtn = el('button', 'zp-btn', '🖥 桌面端')
  controls.append(playBtn, curTime, seek, durTime, el('span', 'zp-gap'), switchBtn, relayBtn, rateSel, vol)

  root.append(header, body, controls)

  // ---------- 播放器状态 ----------
  let hls: Hls | null = null
  let destroyed = false
  let currentEpisodes: ResolvePlayEpisode[] = []
  // 当前选中候选（供选集切换复用 siteId/videoId）
  let activeSiteId = ''
  let activeVideoId = ''
  let candidates: ScoredCandidate[] = []

  function setStatus(text: string) {
    statusEl.textContent = text
  }

  function fmt(sec: number): string {
    if (!Number.isFinite(sec) || sec < 0) sec = 0
    const m = Math.floor(sec / 60)
    const s = Math.floor(sec % 60)
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  }

  function stopPlayback() {
    if (hls) {
      hls.destroy()
      hls = null
    }
    video.removeAttribute('src')
    video.load()
  }

  function playUrl(url: string) {
    stopPlayback()
    if (!url) {
      setStatus('⚠ 无可播地址')
      return
    }
    // mp4/mkv/webm/flv 直链走原生；其余（m3u8/未知扩展名）走 hls.js + ad-strip
    if (NATIVE_MEDIA_RE.test(url) || !Hls.isSupported()) {
      video.src = url
      video.play().catch(() => { /* 自动播放策略：等用户点播放 */ })
    }
    else {
      hls = new Hls({ pLoader: createAdStripLoader() })
      hls.loadSource(url)
      hls.attachMedia(video)
      hls.on(Hls.Events.MANIFEST_PARSED, () => video.play().catch(() => { /* 同上 */ }))
      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (data.fatal) setStatus(`⚠ 播放失败：${data.details || data.type}`)
      })
    }
  }

  async function resolveAndPlay(siteId: string, videoId: string, opts: { episodeIndex?: number, episodeNumber?: number } = {}) {
    // 手动选源/选集 = 用户已做决定：掐断在途的自动选优 Port，迟到的 done 不再覆盖用户选择
    try { port?.disconnect() }
    catch { /* 已断 */ }
    setStatus('解析播放地址…')
    try {
      const resp = await sendBg({ type: 'resolve-play', siteId, videoId, episodeIndex: opts.episodeIndex })
      if (destroyed) return
      if (!resp?.ok || !('kind' in resp) || resp.kind !== 'resolve-play') {
        setStatus(`⚠ ${resp?.ok === false ? resp.error : '解析失败'}`)
        return
      }
      activeSiteId = siteId
      activeVideoId = videoId
      currentEpisodes = resp.episodes
      titleEl.textContent = `zplayer 接管 ·《${resp.name || rec.title}》`
      setStatus(`播放中 · 第 ${resp.currentIndex + 1}/${resp.episodes.length} 集 · ${resp.resolvedVia === 'direct' ? '直链' : resp.resolvedVia === 'playUrl' ? '已解析' : '播放页提取'}`)
      renderSidePanel(resp.currentIndex)
      playUrl(resp.url)
    }
    catch (err) {
      setStatus(`⚠ ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  function renderSidePanel(currentIndex: number) {
    sideList.textContent = ''

    // 换源候选（带分数）
    sideList.append(el('div', 'zp-side-title', `换源候选（${candidates.length}）`))
    if (!candidates.length) {
      sideList.append(el('div', 'zp-empty', '没有候选。'))
    }
    for (const cand of candidates) {
      const item = el('div', 'zp-hit')
      if (cand.siteId === activeSiteId && cand.videoId === activeVideoId) item.classList.add('zp-hit-cur')
      const name = el('div', 'zp-hit-name', cand.videoName)
      const sub = el('div', 'zp-hit-sub')
      sub.append(el('span', 'zp-hit-src', cand.siteName))
      if (cand.year) sub.append(el('span', '', cand.year))
      sub.append(el('span', 'zp-hit-score', `匹配 ${cand.score}`))
      if (cand.last) sub.append(el('span', '', cand.last))
      item.append(name, sub)
      item.addEventListener('click', () => {
        resolveAndPlay(cand.siteId, cand.videoId, { episodeNumber: rec.episode })
      })
      sideList.append(item)
    }

    // 选集（解析成功后才有）
    if (currentEpisodes.length) {
      sideList.append(el('div', 'zp-side-title', `选集（${currentEpisodes.length}）`))
      const grid = el('div', 'zp-eps-grid')
      currentEpisodes.forEach((ep, i) => {
        const btn = el('button', i === currentIndex ? 'zp-ep zp-ep-cur' : 'zp-ep', ep.name)
        btn.addEventListener('click', () => {
          if (activeSiteId && activeVideoId) resolveAndPlay(activeSiteId, activeVideoId, { episodeIndex: i })
        })
        grid.append(btn)
      })
      sideList.append(grid)
    }
  }

  // ---------- 控制条事件 ----------
  playBtn.addEventListener('click', () => {
    if (video.paused) video.play().catch(() => {})
    else video.pause()
  })
  video.addEventListener('play', () => { playBtn.textContent = '⏸' })
  video.addEventListener('pause', () => { playBtn.textContent = '▶' })
  video.addEventListener('timeupdate', () => {
    curTime.textContent = fmt(video.currentTime)
    if (Number.isFinite(video.duration)) {
      seek.max = String(video.duration)
      if (!seekDragging) seek.value = String(video.currentTime)
    }
  })
  video.addEventListener('loadedmetadata', () => {
    durTime.textContent = fmt(video.duration)
  })
  let seekDragging = false
  seek.addEventListener('input', () => { seekDragging = true })
  seek.addEventListener('change', () => {
    if (Number.isFinite(video.duration)) video.currentTime = Number(seek.value)
    seekDragging = false
  })
  rateSel.addEventListener('change', () => { video.playbackRate = Number(rateSel.value) })
  vol.addEventListener('input', () => { video.volume = Number(vol.value) })

  switchBtn.addEventListener('click', () => {
    side.classList.toggle('zp-side-hidden')
  })

  relayBtn.addEventListener('click', () => {
    const src = hls?.url || video.currentSrc || video.src || ''
    if (!/^https?:\/\//i.test(src)) {
      setStatus('⚠ 当前无可接力地址（等播放开始后再试）')
      return
    }
    // 未装桌面端：浏览器弹「打开 zplayer？」原生提示，取消即可——不做安装检测
    location.href = `zplayer://play?url=${encodeURIComponent(src)}&name=${encodeURIComponent(titleEl.textContent?.replace(/^zplayer 接管 ·《|》$/g, '') || rec.title)}`
  })

  // ---------- 挂载 + 自动选优（takeover Port） ----------
  document.documentElement.appendChild(host)
  // 原播放器全部暂停（不 remove，防站点脚本异常）
  document.querySelectorAll('video').forEach(v => { if (v !== video) v.pause() })

  const port = chrome.runtime.connect({ name: 'takeover' })
  // SW 被杀/5 分钟硬顶：Port 断开，状态行不能永远停在「自动寻找 · 第 k/N 源」
  port.onDisconnect.addListener(() => {
    if (destroyed) return
    setStatus('⚠ 后台服务中断（浏览器回收），请重新接管或手动从候选选择')
  })
  port.onMessage.addListener((msg: TakeoverPortMessage) => {
    if (destroyed) return
    if (msg.type === 'progress') {
      setStatus(`自动寻找 · 第 ${msg.tried}/${msg.total} 源 · ${msg.siteName}`)
    }
    else if (msg.type === 'candidates') {
      candidates = msg.candidates
      renderSidePanel(-1)
    }
    else if (msg.type === 'done') {
      if (msg.ok) {
        candidates = msg.candidates
        activeSiteId = msg.chosen.siteId
        activeVideoId = msg.chosen.videoId
        currentEpisodes = msg.episodes
        titleEl.textContent = `zplayer 接管 ·《${msg.name || rec.title}》`
        setStatus(`播放中 · ${msg.chosen.siteName} · 第 ${msg.currentIndex + 1}/${msg.episodes.length} 集 · ${msg.resolvedVia === 'direct' ? '直链' : msg.resolvedVia === 'playUrl' ? '已解析' : '播放页提取'}`)
        renderSidePanel(msg.currentIndex)
        playUrl(msg.url)
      }
      else {
        setStatus(`⚠ ${msg.error}`)
        candidates = msg.candidates
        renderSidePanel(-1)
      }
    }
  })
  port.postMessage({ keyword: rec.title, episode: rec.episode })

  function destroy() {
    if (destroyed) return
    destroyed = true
    try { port.disconnect() }
    catch { /* 已断 */ }
    stopPlayback()
    window.removeEventListener('resize', updatePos)
    window.removeEventListener('scroll', updatePos, true)
    host.remove()
  }
  closeBtn.addEventListener('click', destroy)

  return { destroy }
}

function pickLargestVideo(): HTMLVideoElement | null {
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
.zp-root { all: initial; display: flex; flex-direction: column; width: 100%; height: 100%;
  background: #0b0f14; color: #e8eaed; font: 13px/1.5 system-ui, -apple-system, sans-serif;
  border-radius: 8px; overflow: hidden; box-shadow: 0 8px 32px rgba(0,0,0,.5); }
.zp-header { display: flex; align-items: center; gap: 10px; padding: 6px 10px; background: #141b24; }
.zp-title { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.zp-status { color: #8ab4f8; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; text-align: right; }
.zp-btn { all: unset; cursor: pointer; padding: 2px 10px; border-radius: 4px; background: #1f2a37; color: #e8eaed; font-size: 12px; }
.zp-btn:hover { background: #2a3a4d; }
.zp-close { color: #ff6b6b; }
.zp-body { flex: 1; display: flex; min-height: 0; }
video { flex: 1; min-width: 0; background: #000; width: 100%; height: 100%; object-fit: contain; }
.zp-side { width: 230px; flex: none; background: #10161d; border-left: 1px solid #1c2630; display: flex; flex-direction: column; min-height: 0; }
.zp-side-hidden { display: none; }
.zp-side-title { padding: 8px 10px 4px; font-size: 12px; color: #9aa0a6; font-weight: 600; }
.zp-side-list { flex: 1; overflow-y: auto; padding: 0 6px 8px; }
.zp-hit { padding: 6px 8px; border-radius: 6px; cursor: pointer; }
.zp-hit:hover { background: #1a2430; }
.zp-hit-cur { background: #14324f; }
.zp-hit-name { font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.zp-hit-sub { display: flex; gap: 6px; flex-wrap: wrap; color: #9aa0a6; font-size: 11px; margin-top: 2px; }
.zp-hit-src { color: #8ab4f8; }
.zp-hit-score { color: #f5c26b; }
.zp-empty { color: #9aa0a6; padding: 10px; font-size: 12px; }
.zp-eps-grid { display: flex; flex-wrap: wrap; gap: 4px; padding: 4px 2px 8px; }
.zp-ep { all: unset; cursor: pointer; background: #1f2a37; border-radius: 4px; padding: 2px 8px; font-size: 12px; color: #e8eaed; }
.zp-ep:hover { background: #2a3a4d; }
.zp-ep-cur { background: #1a4d8f; }
.zp-controls { display: flex; align-items: center; gap: 8px; padding: 6px 10px; background: #141b24; }
.zp-time { font-size: 11px; color: #9aa0a6; font-variant-numeric: tabular-nums; }
.zp-seek { flex: 1; accent-color: #8ab4f8; }
.zp-vol { width: 70px; accent-color: #8ab4f8; }
.zp-rate { background: #1f2a37; color: #e8eaed; border: none; border-radius: 4px; padding: 2px 4px; font-size: 12px; }
.zp-gap { flex: 0.35; }
`
