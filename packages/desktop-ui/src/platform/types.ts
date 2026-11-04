import type { HttpRequestOptions, HttpResponse } from '@zplayer/shared/core'
import type { VideoCachePlatform } from '@zplayer/shared/video-cache'

export type Unsubscribe = () => void
export type DesktopErrorCode = 'unsupported' | 'cancelled' | 'permission-denied' | 'not-found' | 'network' | 'io' | 'invalid-input' | 'unknown'

export class DesktopPlatformError extends Error {
  constructor(public code: DesktopErrorCode, message: string, public retryable = false) {
    super(message)
    this.name = 'DesktopPlatformError'
  }
}

export interface DesktopCapabilities {
  settingsNavigation: boolean
  videoCache: boolean
  localNovel: boolean
  updater: boolean
  globalShortcuts: boolean
  legacyServices: boolean
}

export interface DesktopNetworkBridge {
  request(options: HttpRequestOptions): Promise<HttpResponse>
  getDohConfig(): Promise<{ active?: boolean, enabled: boolean, endpoint: string } | undefined>
  setDohConfig(config: { enabled: boolean, endpoint: string }): Promise<{ ok: boolean }>
  speedTest(url: string): Promise<unknown>
}

export interface DesktopWindowBridge {
  minimize(): void
  maximize(): void
  close(): void
  isMaximized(): Promise<boolean>
  onMaximizedChange(callback: (value: boolean) => void): Unsubscribe
}

export interface DesktopNovelBridge {
  pickFile(): Promise<{ fileName: string, text: string } | null>
  readText(bookId: string): Promise<string>
  saveText(bookId: string, text: string): Promise<void>
  deleteText(bookId: string): Promise<void>
}

export type DesktopInvokeChannel =
  | `zplayer:${string}` | `zplayer-cache:${string}` | `zplayer-novel:${string}`
  | `pet-window:${string}` | `lyric-window:${string}` | `tvbox:${string}`
  | `tv-pairing:${string}` | `watch-room:${string}` | `shortcuts:${string}`
  | `update:${string}` | 'app:quit' | 'wallpaper-download'

export type DesktopEventChannel =
  | `deep-link:${string}` | `zplayer:ext-collection:${string}` | `update:${string}`
  | 'boss-key:toggle' | 'global-shortcut:action' | 'lyric:update'
  | 'zplayer-cache:download-progress' | `zplayer-cache:mp4:${string}` | `zplayer:torrent:${string}`

/** P1 仅用于收编既有高级服务；新功能不得新增到这里。 */
export interface DesktopLegacyBridge {
  invoke<T = unknown>(channel: DesktopInvokeChannel, data?: unknown): Promise<T>
  on<T = unknown>(channel: DesktopEventChannel, callback: (payload: T) => void): Unsubscribe
}

export interface DesktopBootBridge {
  /** 启动画面完成回调；Electron 实现包 preload 具名方法 bootDone（invoke 'boot:done'）。 */
  done(): Promise<void>
}

export interface DesktopPlatform {
  capabilities: Readonly<DesktopCapabilities>
  network: DesktopNetworkBridge
  window: DesktopWindowBridge
  novel: DesktopNovelBridge
  boot: DesktopBootBridge
  videoCache: VideoCachePlatform
  legacy: DesktopLegacyBridge
}
