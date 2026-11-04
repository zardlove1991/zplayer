/// <reference types="vite/client" />

// desktop-ui 渲染层自有 window 挂载点（非 Electron API；主进程经 executeJavaScript 反向调用）。
// pet 桥的入参保持 any 形态——主进程侧契约松散，收编由 legacy 面统一承接（P1 Task 7 之后新功能禁止再加）。
declare global {
  interface Window {
    __zpSitesProvider?: () => string
    __zpContinueWatchProvider?: () => string
    __petBridge?: {
      openDetail: (id: unknown) => void
      openNovelDetail: (payload: any) => void
      openComicDetail: (payload: any) => void
      playMusic: (song: any) => Promise<boolean>
      [key: string]: ((...args: any[]) => unknown) | undefined
    }
  }
}

export {}
