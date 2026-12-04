const { contextBridge, ipcRenderer } = require('electron')

// ─── 白名单定义(必须在 exposeInMainWorld 的对象字面量**之外** —— 2026-09 教训:
// ─── const/function 写进对象字面量是语法错误,整个 preload 加载失败,electronAPI
// ─── 不存在,所有 ?. 调用静默 no-op,桌面端全部跨域请求退化成浏览器直连吃 CORS)

// IPC invoke 白名单:渲染层可调用的通道前缀。contextBridge 后面不能再开任意通道
// 透传 —— 应用大量解析第三方 CMS HTML/m3u8,渲染层一旦被注入,白名单外的通道
// (新增敏感 IPC、未来注册的 handler)一律拒绝,缩小攻击面。(2026-09 审计 P0-1)
// 前缀清单 = electron/ 下 ipcMain.handle/on 注册通道的全集(2026-09 核对)。
const INVOKE_CHANNEL_PREFIXES = [
  'window-',
  'app:',
  'boot:',
  'zplayer:',
  'zplayer-cache:',
  'zplayer-novel:',
  'pet-window:',
  'lyric-window:',
  'tvbox:',
  'tv-pairing:',
  'watch-room:',
  'shortcuts:',
  'update:',
  'wallpaper-download',
]
function assertInvokeChannel(channel) {
  if (typeof channel !== 'string' || !INVOKE_CHANNEL_PREFIXES.some(p => channel.startsWith(p))) {
    throw new Error(`electronAPI.invoke: channel "${channel}" 不在白名单内`)
  }
}

// 主进程 → 渲染层推送事件白名单(受控订阅桥,签名与原通用 on 一致)。
// 通道路径 = electron/ 下 webContents.send / sender.send 推送通道全集:
//   deep-link:search/open/play、update:*、boss-key:toggle、global-shortcut:action、
//   lyric:update、zplayer-cache:download-progress、zplayer-cache:mp4:progress|done
//   (cache-export-mp4.js / main.js:2092)。
// window-maximized-change/tv-pairing:event/zplayer:fetch-stream:*/zplayer:tts:frame/
// zplayer:share:resolve-request 走下方专用桥,不在此列。
// 渲染层调用点:App.vue(global-shortcut/boss-key/deep-link)、useAppUpdater.ts(update:*)、
// lyric/main.js(lyric:update)、music-download.ts(download-progress)、
// CacheManager.vue(mp4:progress/done)。
const PUSH_CHANNEL_PREFIXES = [
  'deep-link:',
  'zplayer:ext-collection:',
  'update:',
  'boss-key:toggle',
  'global-shortcut:action',
  'lyric:update',
  'zplayer-cache:download-progress',
  'zplayer-cache:mp4:',
  'zplayer:torrent:',
]
function assertPushChannel(channel) {
  if (typeof channel !== 'string' || !PUSH_CHANNEL_PREFIXES.some(p => channel.startsWith(p))) {
    throw new Error(`electronAPI.on: channel "${channel}" 不在白名单内`)
  }
}

// contextBridge 暴露安全 API 给渲染进程
contextBridge.exposeInMainWorld('electronAPI', {
  // 窗口控制
  minimizeWindow: () => ipcRenderer.send('window-minimize'),
  maximizeWindow: () => ipcRenderer.send('window-maximize'),
  closeWindow: () => ipcRenderer.send('window-close'),
  isMaximized: () => ipcRenderer.invoke('window-is-maximized'),

  // 启动画面 → 主进程：动画已交付完毕，可以揭示主窗（见 src/boot/main.ts）
  bootDone: () => ipcRenderer.invoke('boot:done'),

  // 最大化状态变化监听（主进程 -> 渲染进程）
  onMaximizedChange: (callback) => {
    const handler = (_event, isMaximized) => callback(isMaximized)
    ipcRenderer.on('window-maximized-change', handler)
    return () => ipcRenderer.removeListener('window-maximized-change', handler)
  },

  // WebDAV 同步配置持久化（userData 文件，清缓存不丢）
  getWebDAVConfig: () => ipcRenderer.invoke('zplayer:webdav-config:get'),
  setWebDAVConfig: (config) => ipcRenderer.invoke('zplayer:webdav-config:set', config),

  // 网盘文件源（新功能具名桥）：账号 CRUD + 注册带凭据的播放流。
  // 通道前缀 zplayer-drive: 故意不进 INVOKE_CHANNEL_PREFIXES —— 通用 invoke 不能触达，
  // 只有下面五个具名方法可调，缩小攻击面。
  listDriveAccounts: () => ipcRenderer.invoke('zplayer-drive:accounts:list'),
  saveDriveAccount: (account) => ipcRenderer.invoke('zplayer-drive:accounts:save', account),
  removeDriveAccount: (id) => ipcRenderer.invoke('zplayer-drive:accounts:remove', id),
  resetDriveAccounts: () => ipcRenderer.invoke('zplayer-drive:accounts:reset'),
  registerDriveStream: (input) => ipcRenderer.invoke('zplayer-drive:stream:register', input),

  // 小说流式导出走通用 invoke('zplayer-novel:export-*')，句柄管理在 electron/novel-export-stream.js

  // AI SSE 流式请求（主进程 Node fetch 转发，chunk 事件增量回传渲染层）
  streamFetch: (options, callbacks) => {
    const requestId = Math.random().toString(36).slice(2)
    let stopped = false
    const cleanup = () => {
      ipcRenderer.removeListener('zplayer:fetch-stream:chunk', onChunk)
      ipcRenderer.removeListener('zplayer:fetch-stream:end', onEnd)
      ipcRenderer.removeListener('zplayer:fetch-stream:error', onError)
    }
    const onChunk = (_event, payload) => {
      if (payload.requestId !== requestId || stopped) return
      callbacks.onChunk(payload.chunk)
    }
    const onEnd = (_event, payload) => {
      if (payload.requestId !== requestId || stopped) return
      stopped = true
      cleanup()
      callbacks.onDone()
    }
    const onError = (_event, payload) => {
      if (payload.requestId !== requestId || stopped) return
      stopped = true
      cleanup()
      const err = new Error((payload.error && payload.error.message) || 'AI 流式请求失败')
      if (payload.error && payload.error.status) err.statusCode = payload.error.status
      callbacks.onError(err)
    }
    ipcRenderer.on('zplayer:fetch-stream:chunk', onChunk)
    ipcRenderer.on('zplayer:fetch-stream:end', onEnd)
    ipcRenderer.on('zplayer:fetch-stream:error', onError)
    ipcRenderer.send('zplayer:fetch-stream:start', { requestId, options })
    return () => {
      if (stopped) return
      stopped = true
      cleanup()
      ipcRenderer.send('zplayer:fetch-stream:abort', { requestId })
    }
  },

  // 受控推送事件订阅(白名单外通道 throw;返回真 unsubscribe)
  on: (channel, func) => {
    assertPushChannel(channel)
    const handler = (_event, ...args) => func(...args)
    ipcRenderer.on(channel, handler)
    return () => ipcRenderer.removeListener(channel, handler)
  },

  // TTS 帧推送订阅（Edge TTS 常驻通道，2026-10 传输缝重构替代一次性 synthesize+abortTts）。
  // request 相关联的推送不开进通用 on 白名单，走专用受控桥（签名仿 streamFetch，返回真
  // unsubscribe）；payload 按 channelId 过滤（shared edge-transport.ts BridgeTransport）。
  onTtsFrame: (callback) => {
    const handler = (_event, payload) => callback(payload)
    ipcRenderer.on('zplayer:tts:frame', handler)
    return () => ipcRenderer.removeListener('zplayer:tts:frame', handler)
  },

  // 海报墙分享解析请求（手机点播 → 主进程转发渲染层解析，useSharePoster 全局单例监听；
  // 结果经 invoke('zplayer:share:resolve-reply', { reqId, url } | { reqId, content } |
  // { reqId, error }) 回传主进程——video/music 回 url，novel 回 content）。
  // 专用受控桥（同 onTtsFrame），不进通用 on 白名单；返回真 unsubscribe。
  onShareResolve: (callback) => {
    const handler = (_event, payload) => callback(payload)
    ipcRenderer.on('zplayer:share:resolve-request', handler)
    return () => ipcRenderer.removeListener('zplayer:share:resolve-request', handler)
  },

  // 通用 IPC invoke(带白名单;send 透传已删除 —— 无调用方)
  invoke: (channel, data) => {
    assertInvokeChannel(channel)
    return ipcRenderer.invoke(channel, data)
  },

  // TV 局域网一键配对（主进程临时 HTTP + UDP；payload 为 PIN 派生密钥加密的 zpcfg3）
  startTvPairing: options => ipcRenderer.invoke('tv-pairing:start', options),
  stopTvPairing: () => ipcRenderer.invoke('tv-pairing:stop'),
  getTvPairingStatus: () => ipcRenderer.invoke('tv-pairing:status'),
  onTvPairingEvent: (callback) => {
    const handler = (_event, payload) => callback(payload)
    ipcRenderer.on('tv-pairing:event', handler)
    return () => ipcRenderer.removeListener('tv-pairing:event', handler)
  },
})
