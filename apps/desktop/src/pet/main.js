// apps/desktop/src/pet/main.js
// Z宝 · AI 助手桌面宠物：透明悬浮窗内的独立渲染逻辑（vanilla JS，无 Vue 依赖）。
// - 配置从主窗口 Pinia 持久化的 localStorage('ai') 读取，同源共享。
// - AI 请求走主进程 Node fetch（window.electronAPI.invoke('zplayer:fetch')），彻底绕开 CORS。
// - 内容推荐：解析 AI 回复里的「类型：《名称》」（电影 / 小说 / 漫画 / 音乐），经主进程桥
//   复用主窗口对应模块的 search 接口，结果以卡片形式展示在聊天记录里，点击进详情 / 播放音乐。
import { parseWeatherRaw, classifyWeather, getGreeting, buildSystemHint, suggestPrompts } from './weather-logic'
// Inline SVG icon library (lucide-style). 与 pet.html 其他 icon 视觉一致。
const ICON = {
  film: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="20" height="20" rx="2.18" ry="2.18"/><line x1="7" y1="2" x2="7" y2="22"/><line x1="17" y1="2" x2="17" y2="22"/><line x1="2" y1="12" x2="22" y2="12"/><line x1="2" y1="7" x2="7" y2="7"/><line x1="2" y1="17" x2="7" y2="17"/><line x1="17" y1="7" x2="22" y2="7"/><line x1="17" y1="17" x2="22" y2="17"/></svg>',
  book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>',
  home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>',
  mask: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 13.87A4 4 0 0 1 7.41 6a5.11 5.11 0 0 1 1.05-1.54 5 5 0 0 1 7.08 0A5.11 5.11 0 0 1 16.59 6 4 4 0 0 1 18 13.87V21H6Z"/><line x1="6" y1="17" x2="18" y2="17"/></svg>',
  flame: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/></svg>',
  umbrella: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 12a11.05 11.05 0 0 0-22 0z"/><path d="M12 12v6a3 3 0 0 0 6 0"/></svg>',
  music: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>',
  sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>',
  moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>',
  snow: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="2" y1="12" x2="22" y2="12"/><line x1="12" y1="2" x2="12" y2="22"/><path d="M20 16l-4-4 4-4M4 8l4 4-4 4M16 4l-4 4-4-4M8 20l4-4 4 4"/></svg>',
  hot: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 14.76V3.5a2.5 2.5 0 0 0-5 0v11.26a4 4 0 1 0 5 0z"/></svg>',
}


const $ = (id) => document.getElementById(id)

const PET_DEFAULT = {
  baseURL: 'https://opencode.ai/zen/go/v1',
  model: 'deepseek-v4-flash',
  apiKey: '',
}
const MSG_KEY = 'zplayer-ai-pet-messages'
const COLLAPSED = { width: 200, height: 220 }
const EXPANDED = { width: 380, height: 560 }

const body = document.body
const listEl = $('chatList')
const inputEl = $('chatInput')
const btnSend = $('btnSend')
const metaEl = $('chatMeta')
const hintEl = $('chatHint')

let config = loadConfig()
let messages = loadMessages()
let thinking = false
let chatOpen = false
let hintTimer = null

/* ---------- 配置 / 消息持久化 ---------- */

function loadConfig() {
  try {
    const raw = localStorage.getItem('ai')
    if (raw) {
      const s = JSON.parse(raw)
      const baseURL = String(s.baseURL || '').trim()
      const model = String(s.model || '').trim()
      if (baseURL && model) {
        return { baseURL, model, apiKey: String(s.apiKey || '').trim() }
      }
    }
  }
  catch (err) {
    console.warn('[pet] load ai config failed:', err)
  }
  return { ...PET_DEFAULT }
}

function loadMessages() {
  try {
    const arr = JSON.parse(localStorage.getItem(MSG_KEY) || '[]')
    if (Array.isArray(arr)) {
      return arr.filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    }
  }
  catch {}
  return []
}

function saveMessages() {
  try {
    localStorage.setItem(MSG_KEY, JSON.stringify(messages.slice(-50)))
  }
  catch {}
}

/* ---------- 内容推荐（电影 / 小说 / 漫画 / 音乐） ---------- */

// 从 AI 回复里提取「类型：《名称》」推荐行，兼容旧格式（裸《片名》按电影处理），去重，最多 12 条
function extractRecommendations(text) {
  const recs = []
  const re = /(?:^|\n)\s*[*#\-–—>\s]*(电影|小说|漫画|音乐)[：:]\s*《([^《》\n]+)》\s*([^\n]*)/g
  let m
  while ((m = re.exec(text))) {
    recs.push({ type: m[1], title: m[2].trim(), hint: m[3].trim().replace(/^[*\s]+|[*\s]+$/g, '') })
  }
  if (recs.length) return recs.slice(0, 12)
  // 旧格式兜底：没有类型标记时，裸《片名》按电影处理
  return extractMovieTitles(text).map((title) => ({ type: '电影', title, hint: '' }))
}

// 从 AI 回复里提取裸《片名》，去重，最多 4 部
function extractMovieTitles(text) {
  const titles = []
  const re = /《([^《》\n]+)》/g
  let m
  while ((m = re.exec(text))) {
    const t = m[1].trim()
    if (t && !titles.includes(t)) titles.push(t)
  }
  return titles.slice(0, 4)
}

// 每条推荐用主窗口对应模块的 search 接口搜索，取第一个匹配结果挂到消息上
async function attachRecommendations(msg) {
  const recs = extractRecommendations(msg.content)
  if (!recs.length) return
  const settled = await Promise.all(recs.map(async (rec) => {
    try {
      const api = {
        电影: 'pet-window:search-movie',
        小说: 'pet-window:search-novel',
        漫画: 'pet-window:search-comic',
        音乐: 'pet-window:search-music',
      }[rec.type]
      if (!api) return null
      const kw = rec.type === '音乐' && rec.hint ? `${rec.title} ${rec.hint}` : rec.title
      const arr = await window.electronAPI.invoke(api, kw)
      if (!Array.isArray(arr) || !arr.length) return null
      return { kind: rec.type, item: arr[0] }
    }
    catch (err) {
      console.warn('[pet] search failed:', rec.type, rec.title, err)
      return null
    }
  }))
  msg.movies = []
  msg.novels = []
  msg.comics = []
  msg.musics = []
  for (const r of settled) {
    if (!r) continue
    if (r.kind === '电影') msg.movies.push(r.item)
    else if (r.kind === '小说') msg.novels.push(r.item)
    else if (r.kind === '漫画') msg.comics.push(r.item)
    else if (r.kind === '音乐') msg.musics.push(r.item)
  }
}

/* ---------- 渲染 ---------- */

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function scrollBottom() {
  listEl.scrollTop = listEl.scrollHeight
}

/* ---------- 卡片 ---------- */

function makePoster(url, fallbackKey) {
  const poster = document.createElement('div')
  poster.className = 'mc-poster'
  const fallback = ICON[fallbackKey] || ICON.film
  if (url) {
    const img = document.createElement('img')
    img.src = url
    img.loading = 'lazy'
    img.onerror = () => { poster.innerHTML = `<span class="mc-fallback">${fallback}</span>` }
    poster.appendChild(img)
  }
  else {
    poster.innerHTML = `<span class="mc-fallback">${fallback}</span>`
  }
  return poster
}

function makeTypeBadge(poster, label) {
  const badge = document.createElement('span')
  badge.className = 'mc-type'
  badge.textContent = label
  poster.appendChild(badge)
}

function makeInfo(nameText, metaParts, tipText) {
  const info = document.createElement('div')
  info.className = 'mc-info'
  const name = document.createElement('div')
  name.className = 'mc-name'
  name.textContent = nameText
  const meta = document.createElement('div')
  meta.className = 'mc-meta'
  for (const part of metaParts) {
    if (!part || !part.text) continue
    const s = document.createElement('span')
    if (part.cls) s.className = part.cls
    s.textContent = part.text
    meta.appendChild(s)
  }
  const tip = document.createElement('span')
  tip.className = 'mc-tip'
  tip.textContent = tipText
  info.appendChild(name)
  info.appendChild(meta)
  info.appendChild(tip)
  return info
}

function createMovieCard(movie) {
  const card = document.createElement('div')
  card.className = 'media-card'
  card.title = '点击在主窗口打开详情'

  const poster = makePoster(movie.pic, 'film')
  if (movie.score) {
    const badge = document.createElement('span')
    badge.className = 'mc-badge'
    badge.textContent = movie.score
    poster.appendChild(badge)
  }

  const metaParts = []
  if (movie.score) metaParts.push({ text: movie.score, cls: 'mc-score' })
  if (movie.year) metaParts.push({ text: movie.year })
  const info = makeInfo(movie.name || '未知片名', metaParts, '点击看详情 →')

  card.appendChild(poster)
  card.appendChild(info)
  card.addEventListener('click', () => {
    blinkOnce()
    window.electronAPI.invoke('pet-window:open-detail', { id: movie.id })
    toggleChat(false)
  })
  return card
}

function createNovelCard(item) {
  const card = document.createElement('div')
  card.className = 'media-card'
  card.title = '点击在主窗口打开小说详情'

  const poster = makePoster(item.cover, 'book')
  makeTypeBadge(poster, '小说')

  const metaParts = [{ text: item.author || '未知作者' }]
  if (item.sourceCount) metaParts.push({ text: item.sourceCount + ' 源', cls: 'mc-score' })
  const info = makeInfo(item.title || '未知书名', metaParts, '点击看详情 →')

  card.appendChild(poster)
  card.appendChild(info)
  card.addEventListener('click', () => {
    blinkOnce()
    window.electronAPI.invoke('pet-window:open-novel-detail', {
      site: item.site,
      bookId: item.bookId,
      title: item.title,
      author: item.author,
    })
    toggleChat(false)
  })
  return card
}

function createComicCard(item) {
  const card = document.createElement('div')
  card.className = 'media-card'
  card.title = '点击在主窗口打开漫画详情'

  const poster = makePoster(item.cover, 'book')
  makeTypeBadge(poster, '漫画')

  const metaParts = [{ text: item.authors || '未知作者' }]
  if (item.lastChapter) metaParts.push({ text: item.lastChapter })
  const info = makeInfo(item.title || '未知漫画', metaParts, '点击看详情 →')

  card.appendChild(poster)
  card.appendChild(info)
  card.addEventListener('click', () => {
    blinkOnce()
    window.electronAPI.invoke('pet-window:open-comic-detail', {
      site: item.site,
      bookId: item.bookId,
      title: item.title,
      authors: item.authors,
    })
    toggleChat(false)
  })
  return card
}

function createMusicCard(song) {
  const card = document.createElement('div')
  card.className = 'media-card media-card--music'
  card.title = '点击在主窗口播放这首歌'

  const poster = makePoster(song.cover, 'music')
  poster.classList.add('mc-poster--square')
  const play = document.createElement('span')
  play.className = 'mc-play'
  poster.appendChild(play)

  const metaParts = [{ text: song.artist || '未知歌手' }]
  if (song.source) metaParts.push({ text: song.source, cls: 'mc-source' })
  const info = makeInfo(song.title || '未知歌曲', metaParts, '点击播放 →')

  card.appendChild(poster)
  card.appendChild(info)
  card.addEventListener('click', () => {
    blinkOnce()
    window.electronAPI.invoke('pet-window:play-music', song)
    toggleChat(false)
  })
  return card
}


function render() {
  listEl.innerHTML = ''
  if (messages.length === 0) {
    const empty = document.createElement('div')
    empty.className = 'chat-empty msg--greeting'
    empty.innerHTML = `
      <div class="empty-avatar">🤖</div>
      <div class="empty-greeting">${getGreeting(currentWeather, currentScene)}</div>
      <div class="empty-sub">点下面快捷问法，或直接输入</div>
    `
    const chipsWrap = document.createElement('div')
    chipsWrap.className = 'prompt-chips'
    for (const p of suggestPrompts(currentScene)) {
      const chip = document.createElement('button')
      chip.className = 'prompt-chip'
      chip.innerHTML = `<span class="pc-icon">${ICON[p.icon] || p.icon}</span><span>${p.text}</span>`
      chip.addEventListener('click', () => {
        inputEl.value = p.text
        send()
      })
      chipsWrap.appendChild(chip)
    }
    empty.appendChild(chipsWrap)
    listEl.appendChild(empty)
    return
  }
  for (const m of messages) {
    const row = document.createElement('div')
    row.className = 'msg ' + (m.role === 'user' ? 'msg-user' : 'msg-ai')
    const bubble = document.createElement('div')
    bubble.className = 'bubble'
    bubble.textContent = m.content
    row.appendChild(bubble)
    const appendMediaRow = (className, cards) => {
      if (!cards.length) return
      const wrap = document.createElement('div')
      wrap.className = className
      for (const c of cards) wrap.appendChild(c)
      row.appendChild(wrap)
    }
    appendMediaRow('media-row', (m.movies || []).map(createMovieCard))
    appendMediaRow('media-row', (m.novels || []).map(createNovelCard))
    appendMediaRow('media-row', (m.comics || []).map(createComicCard))
    appendMediaRow('music-row', (m.musics || []).map(createMusicCard))
    listEl.appendChild(row)
  }
  if (thinking) {
    const row = document.createElement('div')
    row.className = 'msg msg-ai'
    const bubble = document.createElement('div')
    bubble.className = 'bubble thinking'
    bubble.innerHTML = '<i></i><i></i><i></i>'
    row.appendChild(bubble)
    listEl.appendChild(row)
  }
  scrollBottom()
}

function updateMeta() {
  const local = /localhost|127\.0\.0\.1/i.test(config.baseURL)
  const ok = config.baseURL && config.model && (config.apiKey || local)
  metaEl.textContent = `${config.model || '未配置模型'} · ${ok ? '已就绪' : '未配置'}`
  if (!ok && !local) flashHint('尚未填写 API Key，请打开主窗口「设置 → AI 助手」')
}

function flashHint(text) {
  hintEl.textContent = text
  hintEl.classList.add('show')
  clearTimeout(hintTimer)
  hintTimer = setTimeout(() => hintEl.classList.remove('show'), 4000)
}

function setThinking(v) {
  thinking = v
  body.classList.toggle('pet--thinking', v)
  btnSend.disabled = v
  render()
}

/* ---------- 聊天 ---------- */

async function send() {
  const text = inputEl.value.trim()
  if (!text || thinking) return

  config = loadConfig()
  const local = /localhost|127\.0\.0\.1/i.test(config.baseURL)
  if (!config.baseURL || !config.model) {
    flashHint('请先在主窗口「设置 → AI 助手」填写服务地址和模型')
    return
  }
  if (!config.apiKey && !local) {
    flashHint('尚未填写 API Key，请打开主窗口「设置 → AI 助手」')
    return
  }

  messages.push({ role: 'user', content: text })
  inputEl.value = ''
  saveMessages()
  setThinking(true)
  blinkOnce()

  try {
    const res = await window.electronAPI.invoke('zplayer:fetch', {
      url: config.baseURL.replace(/\/+$/, '') + '/chat/completions',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: config.model,
        messages: [{ role: 'system', content: buildSystemHint(currentWeather) }, ...messages.slice(-30).map(({ role, content }) => ({ role, content }))],
        stream: false,
        temperature: 0.7,
      }),
      timeout: 120000,
    })

    if (!res || res.statusCode < 200 || res.statusCode >= 300) {
      throw new Error(extractError(res && res.data) || `HTTP ${res && res.statusCode}`)
    }
    const content = res.data && res.data.choices && res.data.choices[0]
      && res.data.choices[0].message && res.data.choices[0].message.content
    if (typeof content !== 'string') throw new Error('返回内容格式异常')

    const msg = { role: 'assistant', content }
    messages.push(msg)
    reactHappy()
    // 错误提示不做推荐解析；正常回复才尝试按「类型：《名称》」搜索对应模块
    if (!/^⚠️/.test(content)) {
      await attachRecommendations(msg)
    }
  }
  catch (err) {
    const msg = err && err.message ? err.message : '请求失败，请检查网络或配置'
    messages.push({ role: 'assistant', content: '⚠️ ' + msg })
  }
  finally {
    saveMessages()
    setThinking(false)
  }
}

function extractError(data) {
  if (data && typeof data === 'object') {
    if (typeof data.error === 'string') return data.error
    if (data.error && typeof data.error.message === 'string') return data.error.message
    if (typeof data.message === 'string') return data.message
  }
  return ''
}

/* ---------- 天气联动 ---------- */

let currentWeather = null
let currentScene = 'unknown'

// 从 localStorage.weather 读天气快照（pinia persist 跨窗口共享），按分类应用情绪 + 配饰 class
function refreshWeather() {
  const raw = localStorage.getItem('weather')
  currentWeather = parseWeatherRaw(raw)
  const cls = classifyWeather(currentWeather)
  currentScene = cls.scene
  // 情绪 class（互斥）
  document.body.classList.remove('pet--idle', 'pet--happy', 'pet--mellow', 'pet--alert')
  document.body.classList.add('pet--' + cls.emotion)
  // 配饰 class（预警独占，其他互斥）
  document.body.classList.remove('acc-umbrella', 'acc-scarf', 'acc-shades', 'acc-mask', 'acc-alert')
  if (cls.accessory) document.body.classList.add('acc-' + cls.accessory)
}

/* ---------- 响应式微表情 ---------- */

// 一次性眨眼（发送消息 / 点击卡片触发）
function blinkOnce() {
  body.classList.add('pet--blink-once')
  setTimeout(() => body.classList.remove('pet--blink-once'), 220)
}

// 收到 AI 回复时的 0.5s 嘴角上扬 + 眯眼
function reactHappy() {
  body.classList.add('pet--react-happy')
  setTimeout(() => body.classList.remove('pet--react-happy'), 500)
}

/* ---------- 窗口展开 / 收起 ---------- */

async function toggleChat(force) {
  chatOpen = force !== undefined ? force : !chatOpen
  body.classList.toggle('chat-open', chatOpen)
  body.classList.toggle('menu-open', false)
  const size = chatOpen ? EXPANDED : COLLAPSED
  await window.electronAPI.invoke('pet-window:set-size', size)
  if (chatOpen) {
    const bubble = document.getElementById('hiBubble')
    if (bubble) { bubble.remove(); body.classList.remove('pet--entering') }
    config = loadConfig()
    refreshWeather()
    updateMeta()
    setTimeout(() => inputEl.focus(), 260)
  }
}

/* ---------- 点 Z宝 开聊 / 拖拽移动 ---------- */

const petSvg = $('petSvg')
let dragState = null

petSvg.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return
  dragState = { startX: e.screenX, startY: e.screenY, moved: false }
  try { petSvg.setPointerCapture(e.pointerId) } catch {}
})

petSvg.addEventListener('pointermove', (e) => {
  if (!dragState) return
  const dx = e.screenX - dragState.startX
  const dy = e.screenY - dragState.startY
  if (!dragState.moved && Math.hypot(dx, dy) > 4) {
    dragState.moved = true
  }
  if (dragState.moved) {
    window.electronAPI.invoke('pet-window:move-by', { dx, dy })
    dragState.startX = e.screenX
    dragState.startY = e.screenY
  }
})

function endDrag() {
  if (!dragState) return
  const wasClick = !dragState.moved
  dragState = null
  // 点 Z宝 = 弹出对话框（始终打开；收起用聊天面板右上角 ✕）
  if (wasClick) toggleChat(true)
}
petSvg.addEventListener('pointerup', endDrag)
petSvg.addEventListener('pointercancel', endDrag)

/* ---------- 事件绑定 ---------- */

$('btnClose').addEventListener('click', () => toggleChat(false))
$('btnSend').addEventListener('click', send)
inputEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.isComposing) {
    e.preventDefault()
    send()
  }
})

$('btnClear').addEventListener('click', () => {
  messages = []
  saveMessages()
  render()
  flashHint('对话已清空')
})

const menuEl = $('menu')

// 右键菜单边界感知定位：右/下溢出窗口时自动向左/上展开，避免被透明窗口边缘裁切
function positionMenu(x, y) {
  // display:none 时 getBoundingClientRect 返回 0，需临时显示来测量尺寸
  body.classList.add('menu-open')
  menuEl.style.visibility = 'hidden'
  const { width, height } = menuEl.getBoundingClientRect()
  menuEl.style.visibility = ''
  const ww = window.innerWidth
  const wh = window.innerHeight
  menuEl.style.left = (x + width + 8 > ww ? Math.max(8, x - width - 8) : x) + 'px'
  menuEl.style.top = (y + height + 8 > wh ? Math.max(8, y - height - 8) : y) + 'px'
}

// 右键 = 上下文菜单，定位到光标处
petSvg.addEventListener('contextmenu', (e) => {
  e.preventDefault()
  positionMenu(e.clientX, e.clientY)
})
document.addEventListener('click', () => body.classList.remove('menu-open'))
document.addEventListener('contextmenu', (e) => {
  // petSvg 自己的 contextmenu 已处理；其他区域的右键也阻止默认菜单
  if (!e.target.closest('#petSvg')) {
    e.preventDefault()
    positionMenu(e.clientX, e.clientY)
  }
})
menuEl.addEventListener('click', (e) => {
  const act = e.target.closest('button') && e.target.closest('button').dataset.act
  if (!act) return
  body.classList.remove('menu-open')
  if (act === 'main') window.electronAPI.invoke('pet-window:open-main')
  else if (act === 'chat') toggleChat(true)
  else if (act === 'hide') window.electronAPI.invoke('pet-window:hide')
  else if (act === 'quit') window.electronAPI.invoke('app:quit')
})

/* 浮动快捷按钮（复用 data-act 分发）*/
$('petActions').addEventListener('click', (e) => {
  e.stopPropagation()
  const btn = e.target.closest('button')
  if (!btn) return
  const act = btn.dataset.act
  if (act === 'main') window.electronAPI.invoke('pet-window:open-main')
  else if (act === 'chat') toggleChat(true)
  else if (act === 'hide') window.electronAPI.invoke('pet-window:hide')
})

/* 主窗口设置变化后同步配置（每次展开聊天时已刷新，这里兜底） */
window.addEventListener('storage', (e) => {
  if (e.key === 'ai') config = loadConfig()
})

/* ---------- 启动 ---------- */

refreshWeather()
updateMeta()
render()

// 入场动画（同一会话只播一次）
if (!sessionStorage.getItem('zplayer-pet-entered')) {
  body.classList.add('pet--entering')
  sessionStorage.setItem('zplayer-pet-entered', '1')
  setTimeout(() => {
    body.classList.remove('pet--entering')
    const bubble = document.getElementById('hiBubble')
    if (bubble) bubble.remove()
  }, 2700)
}
