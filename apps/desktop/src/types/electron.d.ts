// apps/desktop/src/types/electron.d.ts
// preload 暴露的 window.electronAPI 类型（contextBridge 注入到渲染进程）。
// 2026-09 审查同步:与 electron/preload.cjs 实际暴露面严格对齐 ——
// 删除了 preload 从未暴露的陈旧声明(NetEase cookie、watch-room 服务器系)与已删除的
// 通用 send 透传;on 为受控订阅桥(推送通道白名单,见 preload.cjs PUSH_CHANNEL_PREFIXES)。

export {}

declare global {
  interface ElectronAPI {
    minimizeWindow: () => void
    maximizeWindow: () => void
    closeWindow: () => void
    isMaximized: () => Promise<boolean>
    // 启动画面 → 主进程：加载动画播完，可以揭示主窗（electron/main.js 'boot:done'）
    bootDone: () => Promise<void>
    onMaximizedChange: (callback: (isMaximized: boolean) => void) => () => void
    // WebDAV 同步配置持久化（userData 文件，清缓存不丢）
    getWebDAVConfig: () => Promise<Record<string, any> | null>
    setWebDAVConfig: (config: Record<string, any>) => Promise<void>
    // 小说导出 TXT（保存对话框 + 写文件）
    saveNovelTxt: (opts: { defaultName?: string; text: string; encoding?: 'utf-8' | 'gbk'; base64?: string }) => Promise<{ canceled: boolean; filePath?: string }>
    saveNovelHtml: (opts: { defaultName?: string; base64: string }) => Promise<{ canceled: boolean; filePath?: string }>
    saveNovelEpub: (opts: { defaultName?: string; base64: string }) => Promise<{ canceled: boolean; filePath?: string }>
    // AI SSE 流式请求（主进程 Node fetch 转发）
    streamFetch: (
      options: { url: string; method: string; headers: Record<string, string>; body?: string; timeout?: number },
      callbacks: { onChunk: (chunk: string) => void; onDone: () => void; onError: (err: Error) => void },
    ) => () => void
    // 受控推送事件订阅(白名单外通道 throw;返回真 unsubscribe)
    on: (channel: string, func: (...args: any[]) => void) => () => void
    // 通用 IPC invoke(白名单外通道 throw)
    invoke: (channel: string, data?: any) => Promise<any>
    // TTS 合成中断(main.js ipcMain.on('zplayer:tts:abort'))
    abortTts: (requestId: string) => void
    // TV 局域网一键配对（payload 为 PIN 派生密钥加密的 zpcfg3，pin 为 6 位数字）
    startTvPairing: (options: { payload: string, pin: string }) => Promise<TvPairingStatus>
    stopTvPairing: () => Promise<TvPairingStatus>
    getTvPairingStatus: () => Promise<TvPairingStatus>
    onTvPairingEvent: (callback: (event: TvPairingEvent) => void) => () => void
  }

  interface Window {
    electronAPI: ElectronAPI
  }
}

export interface TvPairingStatus {
  running: boolean
  pin?: string
  port?: number
  instanceId?: string
  expiresAt?: number
  addresses?: string[]
  broadcastError?: string
  stopReason?: string
  error?: string
}

export interface TvPairingEvent {
  type: 'started' | 'completed' | 'stopped' | 'error'
  status: TvPairingStatus
  deviceName?: string
  address?: string
  reason?: string
}
