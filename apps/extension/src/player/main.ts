// 全页播放器（popup 搜索结果「浏览器播放」途径的新标签页）：
// query 携带 resolve-play 解析出的直链（url）与剧名（name），复用 overlay-player 的
// 播放器生命周期（DPlayer + hls customType + 广告剥离 loader 三字段 + relay 拉）。
// 扩展页上下文 chrome.runtime.sendMessage 可用，relay-fetch / SW 广告剥离链路与覆盖层同源。
import { el } from '../content/dom'
import { createOverlayPlayer } from '../content/overlay-player'
import { setAdStripEnabled } from '../content/ad-strip-loader'

const params = new URLSearchParams(location.search)
const url = params.get('url') || ''
const name = params.get('name') || 'zplayer 播放'
document.title = `${name} · zplayer`

// 广告过滤开关与覆盖层同口径（chrome.storage 异步读进 loader 模块变量）
chrome.storage.local.get('zplayer:ad-strip').then((got) => {
  if (typeof got?.['zplayer:ad-strip'] === 'boolean') setAdStripEnabled(got['zplayer:ad-strip'])
}).catch(() => { /* 读不到按默认开 */ })

const root = document.getElementById('app')!

const header = el('div', 'pj-header')
const wave = el('span')
wave.innerHTML = '<svg viewBox="0 0 44 12" aria-hidden="true"><polyline points="0,6 6,6 9,1 13,11 17,3 21,9 25,6 30,6 33,2 37,10 41,6 44,6"/></svg>'
const nameEl = el('span', 'pj-name', name)
const statusEl = el('span', 'pj-status', url ? '' : '⚠ 缺少 url 参数（请从插件搜索结果进入）')
header.append(wave, nameEl, statusEl)

const container = el('div', 'pj-player')
root.append(header, container)

const player = createOverlayPlayer(container, {
  onFatal: (msg) => {
    statusEl.textContent = `⚠ ${msg}`
    statusEl.classList.add('err')
  },
})

if (url) player.play(url)
