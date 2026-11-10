// packages/desktop-ui/src/pet/main.js（Z宝宠物窗入口；薄壳 apps/desktop/src/pet/main.js 注入平台后调用）
// Z宝 · AI 助手桌面宠物：透明悬浮窗内的独立渲染逻辑（vanilla JS，无 Vue 依赖）。
// - 配置从主窗口 Pinia 持久化的 localStorage('ai') 读取，同源共享。
// - AI 请求走主进程 Node fetch 流式转发（streamFetch SSE 增量上屏），彻底绕开 CORS。
// - 内容推荐：解析 AI 回复里的「类型：《名称》」（电影 / 小说 / 漫画 / 音乐），经主进程桥
//   复用主窗口对应模块的 search 接口，结果以卡片形式展示在聊天记录里，点击进详情 / 播放音乐。
// 显式平台入口（P1 Task 7）：导出 startPetApp(platform)，由薄壳构造 Electron 平台并注入后调用；
// 本文件不再保留「加载即执行」的默认副作用，原顶层初始化代码整体移入函数内（顺序不变）。
import { parseWeatherRaw, classifyWeather, getGreeting, buildSystemHint, suggestPrompts } from './weather-logic'
import { setDesktopPlatform, getDesktopPlatform } from '@/platform/current'

export function startPetApp(platform) {
  setDesktopPlatform(platform)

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

  // Z宝迷你头像（聊天空状态用，替代系统 emoji 🤖 —— 品牌一致）
  const MINI_PET_SVG = `<svg viewBox="0 0 64 64" aria-hidden="true">
  <line x1="32" y1="9" x2="32" y2="16" stroke="#94a3b8" stroke-width="2.4" stroke-linecap="round"/>
  <circle cx="32" cy="7.5" r="3.6" fill="#f472b6"/>
  <circle cx="32" cy="37" r="23" fill="#fff" stroke="#cbd5e1" stroke-width="2"/>
  <ellipse cx="24.5" cy="34" rx="3.4" ry="4.2" fill="#fff" stroke="#0f172a" stroke-width="1.5"/>
  <ellipse cx="39.5" cy="34" rx="3.4" ry="4.2" fill="#fff" stroke="#0f172a" stroke-width="1.5"/>
  <circle cx="25.6" cy="35.2" r="1.7" fill="#0f172a"/>
  <circle cx="40.6" cy="35.2" r="1.7" fill="#0f172a"/>
  <ellipse cx="18.5" cy="40.5" rx="2.8" ry="1.7" fill="#fda4af" opacity=".75"/>
  <ellipse cx="45.5" cy="40.5" rx="2.8" ry="1.7" fill="#fda4af" opacity=".75"/>
  <path d="M27 44 Q 32 48 37 44" fill="none" stroke="#0f172a" stroke-width="1.7" stroke-linecap="round"/>
</svg>`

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
        const arr = await getDesktopPlatform().legacy.invoke(api, kw)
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

    // 评分只在海报角标展示一次，meta 行只留年份
    const metaParts = []
    if (movie.year) metaParts.push({ text: movie.year })
    const info = makeInfo(movie.name || '未知片名', metaParts, '点击看详情 →')

    card.appendChild(poster)
    card.appendChild(info)
    card.addEventListener('click', () => {
      blinkOnce()
      getDesktopPlatform().legacy.invoke('pet-window:open-detail', { id: movie.id })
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
      getDesktopPlatform().legacy.invoke('pet-window:open-novel-detail', {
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
      getDesktopPlatform().legacy.invoke('pet-window:open-comic-detail', {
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
      getDesktopPlatform().legacy.invoke('pet-window:play-music', song)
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
        <div class="empty-avatar">${MINI_PET_SVG}</div>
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

    // 流式：经主进程 Node fetch 转发 SSE（streamFetch），delta 增量上屏。
    // 首 delta 到达前显示思考气泡，到达后移除思考气泡、切到实况气泡；
    // 完成后统一 render() 重建消息流（推荐卡片也在此时挂载）。
    let liveRow = null
    let acc = ''
    let sseBuf = ''

    const showLive = () => {
      if (liveRow) return
      const thinkBubble = listEl.querySelector('.bubble.thinking')
      if (thinkBubble) thinkBubble.closest('.msg').remove()
      liveRow = document.createElement('div')
      liveRow.className = 'msg msg-ai'
      const bubble = document.createElement('div')
      bubble.className = 'bubble'
      liveRow.appendChild(bubble)
      listEl.appendChild(liveRow)
      scrollBottom()
    }

    // SSE 逐行解析：data: {...} 取 choices[0].delta.content（与 shared/ai/client.ts 同约定）
    const handleSseLine = (line) => {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith(':')) return
      if (!trimmed.startsWith('data:')) return
      const data = trimmed.slice(5).trim()
      if (!data || data === '[DONE]') return
      try {
        const delta = JSON.parse(data)?.choices?.[0]?.delta?.content
        if (typeof delta === 'string' && delta) {
          acc += delta
          showLive()
          liveRow.firstChild.textContent = acc
          scrollBottom()
        }
      }
      catch { /* 个别网关发非 JSON data 行，忽略 */ }
    }

    try {
      // AI SSE 流式走 platform.stream 桥（preload streamFetch 具名方法的契约包装）
      await new Promise((resolve, reject) => {
        getDesktopPlatform().stream.streamFetch(
          {
            url: config.baseURL.replace(/\/+$/, '') + '/chat/completions',
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
            },
            body: JSON.stringify({
              model: config.model,
              messages: [{ role: 'system', content: buildSystemHint(currentWeather, musicSnapshot) }, ...messages.slice(-30).map(({ role, content }) => ({ role, content }))],
              stream: true,
              temperature: 0.7,
            }),
            timeout: 120000,
          },
          {
            onChunk: (chunk) => {
              sseBuf += chunk
              let nl
              while ((nl = sseBuf.indexOf('\n')) >= 0) {
                handleSseLine(sseBuf.slice(0, nl))
                sseBuf = sseBuf.slice(nl + 1)
              }
            },
            onDone: () => {
              if (sseBuf.trim()) handleSseLine(sseBuf.trim())
              sseBuf = ''
              resolve()
            },
            onError: (err) => reject(err instanceof Error ? err : new Error((err && err.message) || 'AI 流式请求失败')),
          },
        )
      })

      if (!acc) throw new Error('返回内容为空')
      const msg = { role: 'assistant', content: acc }
      messages.push(msg)
      reactHappy()
      // 错误提示不做推荐解析；正常回复才尝试按「类型：《名称》」搜索对应模块
      if (!/^⚠️/.test(acc)) {
        await attachRecommendations(msg)
      }
    }
    catch (err) {
      const msg = err && err.message ? err.message : '请求失败，请检查网络或配置'
      // 已经上屏一半才断：保留已生成部分，附中断原因
      messages.push({ role: 'assistant', content: acc ? `${acc}\n\n⚠️ 连接中断：${msg}` : '⚠️ ' + msg })
    }
    finally {
      saveMessages()
      setThinking(false)
    }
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

  /* ---------- 主题 / 音乐状态联动（localStorage 跨窗口共享） ---------- */

  // 主窗口外观模式存在 persist 的 setting store（themeMode: 'system' | 'light' | 'dark'）。
  // persist 有版本信封：登记过的 store 是 {__v, data}，未登记的是直通 JSON，两种都要认得。
  function readThemeMode() {
    try {
      const raw = localStorage.getItem('setting')
      if (!raw) return 'system'
      let obj = JSON.parse(raw)
      if (obj && typeof obj === 'object' && obj.data && obj.__v !== undefined) obj = obj.data
      const mode = obj && obj.themeMode
      return mode === 'dark' || mode === 'light' ? mode : 'system'
    }
    catch { return 'system' }
  }

  function applyTheme() {
    const mode = readThemeMode()
    const systemDark = typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches
    body.classList.toggle('theme-dark', mode === 'dark' || (mode === 'system' && systemDark))
  }
  if (typeof matchMedia === 'function') {
    try { matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme) } catch { /* 老内核无 listener */ }
  }

  // 主窗口在放歌 → 肚皮屏切均衡器（desktop 主窗口 watch musicStore.playing 写 'music-state'）。
  // 歌名/歌手同时留作聊天的系统提示上下文（buildSystemHint 注入"正在听"）。
  let musicSnapshot = { playing: false, title: '', artist: '' }

  function refreshMusicState() {
    try {
      const s = JSON.parse(localStorage.getItem('music-state') || 'null')
      musicSnapshot = {
        playing: !!(s && s.playing),
        title: (s && s.title) || '',
        artist: (s && s.artist) || '',
      }
    }
    catch { musicSnapshot = { playing: false, title: '', artist: '' } }
    body.classList.toggle('music-playing', musicSnapshot.playing)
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

  /* ---------- 视线跟随（全局鼠标） ---------- */

  // 鼠标多半在宠物窗口外，窗口内 mousemove 拿不到 → 走主进程 screen.getCursorScreenPoint()。
  // 眼球锚点（窗口坐标）：pet-stage 高 220，pet-svg bottom 6 + 高 165，viewBox 0 0 160 172
  // 等比缩到 150px 宽（scale .9375），眼球中心 viewBox(80,70) → 窗口 (width/2, 116.5)。
  const EYE_ANCHOR_Y = 116.5
  const PUPIL_MAX_X = 3.2 // viewBox 单位；pupil r=5 / 眼白 rx=10 内的安全位移
  const PUPIL_MAX_Y = 2.4
  const EYE_IDLE_RESET_MS = 6000
  const EYE_SLEEP_AFTER_MS = 30 * 60 * 1000 // 全局鼠标静止 30 分钟 → 睡觉

  const pupilTracks = document.querySelectorAll('.pupil-track')
  let eyeCursorTimer = null
  let eyeLastCursor = null
  let eyeLastMoveAt = Date.now()
  let eyeTrackingDead = false
  let sleeping = false

  function setSleep(v) {
    if (sleeping === v) return
    sleeping = v
    body.classList.toggle('pet--sleeping', v)
    if (v) setPupilOffset(0, 0)
  }

  function setPupilOffset(ox, oy) {
    const t = `translate(${ox.toFixed(2)}px, ${oy.toFixed(2)}px)`
    for (const el of pupilTracks) el.style.transform = t
  }

  async function tickEyeCursor() {
    if (eyeTrackingDead || !pupilTracks.length) return
    if (body.classList.contains('chat-open')) return // 聊天展开时 Z宝隐藏，省掉 IPC
    // P5.1 审核 P1：双条件（get-cursor 已接线，Rust 侧回逻辑坐标对齐 Electron DIP）
    if (!(getDesktopPlatform().capabilities.legacyServices || getDesktopPlatform().capabilities.multiWindow)) {
      eyeTrackingDead = true
      return
    }
    try {
      const cur = await getDesktopPlatform().legacy.invoke('pet-window:get-cursor')
      if (!cur || !cur.bounds) return
      const now = Date.now()
      if (eyeLastCursor && cur.x === eyeLastCursor.x && cur.y === eyeLastCursor.y) {
        // 鼠标静止一段时间后视线回正；静止 30 分钟 → 睡觉
        if (now - eyeLastMoveAt > EYE_IDLE_RESET_MS) setPupilOffset(0, 0)
        if (now - eyeLastMoveAt > EYE_SLEEP_AFTER_MS) setSleep(true)
        return
      }
      eyeLastCursor = { x: cur.x, y: cur.y }
      eyeLastMoveAt = now
      setSleep(false)
      const dx = cur.x - (cur.bounds.x + cur.bounds.width / 2)
      const dy = cur.y - (cur.bounds.y + EYE_ANCHOR_Y)
      const len = Math.hypot(dx, dy)
      if (len < 1) return
      const k = Math.min(len / 90, 1) // 近处小幅偏移、远处打满，避免鼠标掠过时瞳孔狂转
      setPupilOffset((dx / len) * k * PUPIL_MAX_X, (dy / len) * k * PUPIL_MAX_Y)
    }
    catch {
      // 主进程无此通道（异常/旧包混跑）时停表，避免报错刷屏
      eyeTrackingDead = true
    }
  }

  const REDUCED_MOTION = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

  function startEyeTracking() {
    if (REDUCED_MOTION || !pupilTracks.length || eyeCursorTimer) return
    eyeCursorTimer = setInterval(tickEyeCursor, 70)
  }
  startEyeTracking()

  /* ---------- 窗口展开 / 收起 ---------- */

  async function toggleChat(force) {
    chatOpen = force !== undefined ? force : !chatOpen
    body.classList.toggle('chat-open', chatOpen)
    body.classList.toggle('menu-open', false)
    const size = chatOpen ? EXPANDED : COLLAPSED
    await getDesktopPlatform().legacy.invoke('pet-window:set-size', size)
    if (chatOpen) {
      const bubble = document.getElementById('hiBubble')
      if (bubble) { bubble.remove(); body.classList.remove('pet--entering') }
      config = loadConfig()
      refreshWeather()
      updateMeta()
      setTimeout(() => inputEl.focus(), 260)
    }
  }

  /* ---------- 点 Z宝 开聊 / 长按摸摸头 / 拖拽移动 ---------- */

  const petSvg = $('petSvg')
  const petInner = document.querySelector('.pet-inner')
  let dragState = null
  let holdTimer = null
  let heartTimer = null
  let loveTailTimer = null
  let holdingPet = false

  const HOLD_PET_MS = 600
  const HEART_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>'

  function spawnHearts(n) {
    if (REDUCED_MOTION) return
    for (let i = 0; i < n; i++) {
      const h = document.createElement('div')
      h.className = 'float-heart'
      h.style.left = `calc(50% + ${(Math.random() * 56 - 28).toFixed(0)}px)`
      h.style.top = `${(26 + Math.random() * 24).toFixed(0)}px`
      h.innerHTML = HEART_SVG
      h.addEventListener('animationend', () => h.remove())
      setTimeout(() => h.remove(), 1600) // 兜底：animationend 偶发不触发
      petInner.appendChild(h)
    }
  }

  function stopHeartRain() {
    if (heartTimer) { clearInterval(heartTimer); heartTimer = null }
  }

  function startPetting() {
    if (!dragState || dragState.moved) return
    holdingPet = true
    body.classList.add('pet--love')
    clearTimeout(loveTailTimer)
    spawnHearts(3)
    heartTimer = setInterval(() => spawnHearts(1), 380)
  }

  function stopPetting() {
    if (!holdingPet) return
    holdingPet = false
    stopHeartRain()
    // 爱心眼停留一小会儿再恢复平常表情
    loveTailTimer = setTimeout(() => body.classList.remove('pet--love'), 1200)
  }

  petSvg.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    dragState = { startX: e.screenX, startY: e.screenY, moved: false }
    setSleep(false)
    // 一次按压三义：长按不动=摸摸头，位移=拖动，快速松手=点击开聊
    clearTimeout(holdTimer)
    holdTimer = setTimeout(startPetting, HOLD_PET_MS)
    try { petSvg.setPointerCapture(e.pointerId) } catch {}
  })

  petSvg.addEventListener('pointermove', (e) => {
    if (!dragState) return
    const dx = e.screenX - dragState.startX
    const dy = e.screenY - dragState.startY
    if (!dragState.moved && Math.hypot(dx, dy) > 4) {
      dragState.moved = true
      clearTimeout(holdTimer)
      body.classList.add('pet--dragging')
    }
    if (dragState.moved) {
      getDesktopPlatform().legacy.invoke('pet-window:move-by', { dx, dy })
      dragState.startX = e.screenX
      dragState.startY = e.screenY
    }
  })

  function endDrag() {
    if (!dragState) return
    const wasClick = !dragState.moved
    const wasDrag = dragState.moved
    const wasPet = holdingPet
    dragState = null
    clearTimeout(holdTimer)
    body.classList.remove('pet--dragging')
    if (wasPet) {
      stopPetting()
    }
    else if (wasClick) {
      // 点 Z宝 = 弹出对话框（始终打开；收起用聊天面板右上角 ✕）
      toggleChat(true)
    }
    if (wasDrag) blinkOnce()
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
    if (act === 'main') getDesktopPlatform().legacy.invoke('pet-window:open-main')
    else if (act === 'chat') toggleChat(true)
    else if (act === 'hide') getDesktopPlatform().legacy.invoke('pet-window:hide')
    else if (act === 'quit') getDesktopPlatform().legacy.invoke('app:quit')
  })

  /* 浮动快捷按钮（复用 data-act 分发）*/
  $('petActions').addEventListener('click', (e) => {
    e.stopPropagation()
    const btn = e.target.closest('button')
    if (!btn) return
    const act = btn.dataset.act
    if (act === 'main') getDesktopPlatform().legacy.invoke('pet-window:open-main')
    else if (act === 'chat') toggleChat(true)
    else if (act === 'hide') getDesktopPlatform().legacy.invoke('pet-window:hide')
  })

  /* 主窗口设置变化后同步配置（每次展开聊天时已刷新，这里兜底） */
  window.addEventListener('storage', (e) => {
    if (e.key === 'ai') config = loadConfig()
    else if (e.key === 'setting') applyTheme()
    else if (e.key === 'music-state') refreshMusicState()
  })

  /* ---------- 启动 ---------- */

  refreshWeather()
  applyTheme()
  refreshMusicState()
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
}
