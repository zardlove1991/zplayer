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

  // 通用 IPC 通道（透传，供未来扩展）
  send: (channel, data) => ipcRenderer.send(channel, data),
  on: (channel, func) => ipcRenderer.on(channel, (event, ...args) => func(...args)),
  invoke: (channel, data) => ipcRenderer.invoke(channel, data),
})
