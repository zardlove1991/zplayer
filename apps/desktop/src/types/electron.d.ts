// apps/desktop/src/types/electron.d.ts
// preload 暴露的 window.electronAPI 类型（contextBridge 注入到渲染进程）。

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
    // 通用 IPC 透传
    send: (channel: string, data: any) => void
    on: (channel: string, func: (...args: any[]) => void) => void
    invoke: (channel: string, data: any) => Promise<any>
  }

  interface Window {
    electronAPI: ElectronAPI
  }
}