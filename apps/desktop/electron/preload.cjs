const { contextBridge, ipcRenderer } = require('electron')

// contextBridge 暴露安全 API 给渲染进程
contextBridge.exposeInMainWorld('electronAPI', {
  // 窗口控制
  minimizeWindow: () => ipcRenderer.send('window-minimize'),
  maximizeWindow: () => ipcRenderer.send('window-maximize'),
  closeWindow: () => ipcRenderer.send('window-close'),
  isMaximized: () => ipcRenderer.invoke('window-is-maximized'),

  // 最大化状态变化监听（主进程 -> 渲染进程）
  onMaximizedChange: (callback) => {
    const handler = (_event, isMaximized) => callback(isMaximized)
    ipcRenderer.on('window-maximized-change', handler)
    return () => ipcRenderer.removeListener('window-maximized-change', handler)
  },

  // WebDAV 同步配置持久化（userData 文件，清缓存不丢）
  getWebDAVConfig: () => ipcRenderer.invoke('zplayer:webdav-config:get'),
  setWebDAVConfig: (config) => ipcRenderer.invoke('zplayer:webdav-config:set', config),

  // 小说导出 TXT（主进程 showSaveDialog + 写文件）
  saveNovelTxt: (opts) => ipcRenderer.invoke('zplayer-novel:save-txt', opts),
  saveNovelHtml: (opts) => ipcRenderer.invoke('zplayer-novel:save-html', opts),
  saveNovelEpub: (opts) => ipcRenderer.invoke('zplayer-novel:save-epub', opts),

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
 // 通用 IPC 通道（透传，供未来扩展）
 send: (channel, data) => ipcRenderer.send(channel, data),
 // on 返回 cleanup 函数，避免匿名 wrapper 无法 removeListener
 on: (channel, func) => {
    const handler = (event, ...args) => func(...args)
    ipcRenderer.on(channel, handler)
    return () => ipcRenderer.removeListener(channel, handler)
  },
  removeListener: (channel, func) => ipcRenderer.removeListener(channel, func),
  invoke: (channel, data) => ipcRenderer.invoke(channel, data),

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
