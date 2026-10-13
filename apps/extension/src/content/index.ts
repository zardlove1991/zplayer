// content script 入口（批2）：识别 → 浮条 → 接管覆盖层。
// SPA 站（爱优腾芒全是）URL/标题随路由变——不重载页面，1.5s 轮询 href+title 变化重识别。
// 浮条与覆盖层都走 closed shadow root，防站点 CSS 污染与选择器冲突。
import { recognize } from '../recognition'
import { mountTakeoverOverlay } from './overlay'

const PILL_HOST_ID = 'zplayer-ext-pill-host'
const OVERLAY_FLAG = '__zplayerExtTakeoverActive'

// 诊断锚点（AGENTS 教训：注入类问题全靠真机 console 分层定位）
console.info('[zp-ext] content script loaded:', location.host)

let lastUrl = ''
let lastTitle = ''
let dismissedForUrl = '' // 用户点 × 的页面不再弹（同 URL 会话内）
let overlayHandle: { destroy: () => void } | null = null

function removePill() {
  document.getElementById(PILL_HOST_ID)?.remove()
}

function showPill(rec: { title: string, episode?: number, confidence: string }) {
  removePill()
  const host = document.createElement('div')
  host.id = PILL_HOST_ID
  host.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647;'
  // open 而非 closed：理由同 overlay（DevTools 可查、browser-smoke 可驱动；closed 防不了 host 被移除）
  const shadow = host.attachShadow({ mode: 'open' })
  shadow.innerHTML = `
    <style>
      .pill { all: initial; display: flex; align-items: center; gap: 8px; background: #0b0f14ee;
        color: #e8eaed; font: 13px/1.4 system-ui, -apple-system, sans-serif; padding: 8px 8px 8px 14px;
        border-radius: 999px; box-shadow: 0 4px 16px rgba(0,0,0,.35); }
      .label { color: #8ab4f8; font-weight: 600; }
      .name { max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .take { all: unset; cursor: pointer; background: #1a4d8f; color: #fff; border-radius: 999px;
        padding: 4px 14px; font-size: 12px; font-weight: 600; }
      .take:hover { background: #2260b3; }
      .dismiss { all: unset; cursor: pointer; color: #9aa0a6; font-size: 14px; padding: 0 6px; }
      .dismiss:hover { color: #fff; }
    </style>
    <div class="pill">
      <span class="label">zplayer 可接管</span>
      <span class="name">《${escapeHtml(rec.title)}》${rec.episode ? ` 第${rec.episode}集` : ''}${rec.confidence === 'medium' ? '（疑似）' : ''}</span>
      <button class="take">接管播放</button>
      <button class="dismiss" title="本页不再提示">✕</button>
    </div>`
  const root = shadow.querySelector('.pill') as HTMLElement
  root.querySelector('.take')?.addEventListener('click', () => {
    removePill()
    if (!overlayHandle) {
      overlayHandle = mountTakeoverOverlay(rec as any)
      ;(window as any)[OVERLAY_FLAG] = true
    }
  })
  root.querySelector('.dismiss')?.addEventListener('click', () => {
    dismissedForUrl = location.href
    removePill()
  })
  document.documentElement.appendChild(host)
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' })[c] || c)
}

function recheck() {
  const url = location.href
  const title = document.title
  if (url === lastUrl && title === lastTitle) return
  lastUrl = url
  lastTitle = title

  if (overlayHandle) return // 接管进行中，浮条不抢戏
  if (dismissedForUrl === url) {
    removePill()
    return
  }

  const rec = recognize(url, title)
  console.info('[zp-ext] recheck:', title.slice(0, 40), '→', rec ? `${rec.title}#${rec.episode ?? '-'}/${rec.confidence}` : 'null')
  if (rec && rec.title) {
    showPill(rec)
  }
  else {
    removePill()
  }
}

// 初始 lastUrl/lastTitle 保持空串：首轮 recheck 必然通过「变化」守卫进入识别。
// （曾经在这里预赋 location.href/document.title 再调 recheck——首轮被守卫弹回，
//  静态页直进永远不识别，SPA 站也要等路由变化才醒，浏览器冒烟逮住的真 bug。）
recheck()
setInterval(recheck, 1500)

// 站点整页跳转/刷新前的收尾无需处理（content script 随页面销毁）；
// overlay 的窗口监听随 host.remove 后不再触发副作用（destroyed 标记拦截异步回调）。
export {}
