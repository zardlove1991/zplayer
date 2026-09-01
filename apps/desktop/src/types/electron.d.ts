// apps/desktop/src/types/electron.d.ts
// preload 暴露的 window.electronAPI 类型（contextBridge 注入到渲染进程）。

import type { EmbeddedServerInfo } from '@zplayer/shared/watch-room'

export {}

declare global {
  interface ElectronAPI {
    minimizeWindow: () => void
    maximizeWindow: () => void
    closeWindow: () => void
    isMaximized: () => Promise<boolean>
    onMaximizedChange: (callback: (isMaximized: boolean) => void) => () => void
    // NetEase cookie（主进程通过 userData/cookies.json 持久化）
    getNetEaseCookie: () => Promise<string>
    setNetEaseCookie: (value: string) => Promise<{ ok: boolean, length: number }>
    clearNetEaseCookie: () => Promise<{ ok: boolean }>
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
    // 通用 IPC 透传
    send: (channel: string, data: any) => void
    on: (channel: string, func: (...args: any[]) => void) => () => void
    invoke: (channel: string, data?: any) => Promise<any>
    // 观影室（Watch Room）内嵌服务器
    startWatchRoomServer: (config: { port: number; lan: boolean }) => Promise<EmbeddedServerInfo>
    stopWatchRoomServer: () => Promise<EmbeddedServerInfo | null>
    getWatchRoomServerStatus: () => Promise<EmbeddedServerInfo | null>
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
