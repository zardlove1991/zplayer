// content script 入口（批2+批3）：识别 → 浮条 → 接管覆盖层；popup 第二接管入口（tab 消息）；
// 浮条显示开关（chrome.storage zplayer:pill-enabled，默认开，onChanged 实时生效——只管浮条，
// popup 入口不受影响）。
// SPA 站（爱优腾芒全是）URL/标题随路由变——不重载页面，1.5s 轮询 href+title 变化重识别。
// 浮条与覆盖层都走 open shadow root（DevTools 可查、冒烟可驱动；closed 防不了 host 被移除）。
import { recognize, recognizeFromMeta } from '../recognition'
import type { Recognition } from '../recognition'
import { mountTakeoverOverlay } from './overlay'
import type { TabStatusReply } from '../shared/messages'
import { isTabRequest } from '../shared/messages'

const PILL_HOST_ID = 'zplayer-ext-pill-host'

// 诊断锚点（AGENTS 教训：注入类问题全靠真机 console 分层定位）
console.info('[zp-ext] content script loaded:', location.host)

let lastUrl = ''
let lastTitle = ''
let dismissedForUrl = '' // 用户点 × 的页面不再弹（同 URL 会话内）
let overlayHandle: { destroy: () => void } | null = null
let lastRec: Recognition | null = null
let pillEnabled = true

// 浮条开关：先读初值再首轮识别（否则首轮 recheck 在异步读完成前跑，默认开的浮条已经弹了）；
// onChanged 实时生效后续变更
;(async () => {
  try {
    const got = await chrome.storage.local.get('zplayer:pill-enabled')
    if (typeof got?.['zplayer:pill-enabled'] === 'boolean') pillEnabled = got['zplayer:pill-enabled']
  }
  catch { /* 读不到按默认开 */ }
  recheck()
})()
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes['zplayer:pill-enabled']) {
    pillEnabled = changes['zplayer:pill-enabled'].newValue !== false
    if (!pillEnabled) removePill()
    else recheck()
  }
})

function removePill() {
  document.getElementById(PILL_HOST_ID)?.remove()
}

function showPill(rec: Recognition) {
  removePill()
  const host = document.createElement('div')
  host.id = PILL_HOST_ID
  host.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647;'
  const shadow = host.attachShadow({ mode: 'open' })
  shadow.innerHTML = `
    <style>
      .pill { all: initial; display: flex; align-items: center; gap: 8px; background: #0c131bf2;
        color: #dde7f0; font: 13px/1.4 system-ui, -apple-system, 'Segoe UI', 'Microsoft YaHei UI', sans-serif;
        padding: 8px 8px 8px 14px; border-radius: 999px; box-shadow: 0 4px 16px rgba(0,0,0,.45);
        border: 1px solid #24344a; }
      .wave { display: inline-flex; }
      .wave svg { width: 30px; height: 9px; stroke: #56d4ff; stroke-width: 1.5; fill: none; opacity: .85; }
      .label { color: #56d4ff; font-weight: 700; letter-spacing: .04em; }
      .name { max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .take { all: unset; cursor: pointer; background-color: #0e7ec2;
        background-image: linear-gradient(180deg, #1191d8, #0e7ec2); color: #fff; border-radius: 4px;
        padding: 5px 14px; font-size: 12px; font-weight: 700; transition: background .15s; }
      .take:hover { background-color: #1494d6; }
      .dismiss { all: unset; cursor: pointer; color: #5c6f82; font-size: 14px; padding: 0 6px; }
      .dismiss:hover { color: #dde7f0; }
    </style>
    <div class="pill">
      <span class="wave"><svg viewBox="0 0 44 12" aria-hidden="true"><polyline points="0,6 6,6 9,1 13,11 17,3 21,9 25,6 30,6 33,2 37,10 41,6 44,6"/></svg></span>
      <span class="label">zplayer 可接管</span>
      <span class="name">《${escapeHtml(rec.title)}》${rec.episode ? ` 第${rec.episode}集` : ''}${rec.confidence === 'medium' ? '（疑似）' : ''}</span>
      <button class="take">接管播放</button>
      <button class="dismiss" title="本页不再提示">✕</button>
    </div>`
  const root = shadow.querySelector('.pill') as HTMLElement
  root.querySelector('.take')?.addEventListener('click', () => {
    removePill()
    startTakeover()
  })
  root.querySelector('.dismiss')?.addEventListener('click', () => {
    dismissedForUrl = location.href
    removePill()
  })
  document.documentElement.appendChild(host)
}

function startTakeover() {
  if (!overlayHandle && lastRec) {
    overlayHandle = mountTakeoverOverlay(lastRec, {
      // 用户点 ✕ 关闭后：清句柄，插件在本 tab 保持可用（popup 可再接管、浮条可重现）
      onDestroyed: () => {
        overlayHandle = null
        // lastUrl/lastTitle 已记录当前页，不重置则 recheck 直接 return、浮条永不重现
        lastUrl = ''
        lastTitle = ''
        recheck()
      },
    })
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' })[c] || c)
}

/** 结构化元数据采集（识别兜底用）：JSON-LD / og:title / description */
function collectPageMeta() {
  const jsonLd: string[] = []
  try {
    for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
      const text = (s.textContent || '').trim()
      if (text && text.length < 20000) jsonLd.push(text)
    }
  }
  catch { /* 站点 CSP 等形态 */ }
  const metaContent = (prop: string) =>
    document.querySelector(`meta[property="${prop}"]`)?.getAttribute('content') || ''
  return {
    jsonLd,
    ogTitle: metaContent('og:title'),
    ogSiteName: metaContent('og:site_name'),
    metaDescription: document.querySelector('meta[name="description"]')?.getAttribute('content') || '',
  }
}

function recheck() {  const url = location.href
  const title = document.title
  if (url === lastUrl && title === lastTitle) return
  if (overlayHandle) return // 接管进行中，浮条不抢戏；也不记 lastUrl——关掉覆盖层后浮条能重新出现
  lastUrl = url
  lastTitle = title
  if (dismissedForUrl === url) {
    removePill()
    lastRec = null
    return
  }

  // 两级识别：document.title 启发式（四级站 high / 通用 medium）未命中时，
  // 用页面结构化元数据兜底（JSON-LD VideoEpisode/TVEpisode > TVSeries > og:title）。
  // 元数据采集放兜底路径（不是每次 recheck 都采）——querySelectorAll 在热路径有成本。
  let rec = recognize(url, title)
  if (!rec) rec = recognizeFromMeta(url, collectPageMeta())
  console.info('[zp-ext] recheck:', title.slice(0, 40), '→', rec ? `${rec.title}#${rec.episode ?? '-'}/${rec.confidence}` : 'null')
  lastRec = rec
  if (rec && rec.title && pillEnabled) {
    showPill(rec)
  }
  else {
    removePill()
  }
}

// popup 第二接管入口（chrome.tabs.sendMessage 定向到本 tab）
chrome.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse: (r: TabStatusReply | { ok: true }) => void) => {
  if (!isTabRequest(msg)) return
  if (msg.type === 'get-status') {
    sendResponse({ recognition: lastRec, overlayActive: !!overlayHandle })
  }
  else if (msg.type === 'takeover') {
    removePill()
    startTakeover()
    sendResponse({ ok: true })
  }
  // 同步 sendResponse，无需 return true
})

// 首轮 recheck 在上方「读开关」的 async IIFE 里跑（保证 pillEnabled 已知）；
// 曾经在这里直接调 recheck——异步读完成前首轮已弹浮条，开关关了也不消失（浏览器冒烟逮住）。
setInterval(recheck, 1500)

// 站点整页跳转/刷新前的收尾无需处理（content script 随页面销毁）；
// overlay 的窗口监听随 host.remove 后不再触发副作用（destroyed 标记拦截异步回调）。
export {}
