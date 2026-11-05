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
  /** 无 ACAO 注入的壳（Tauri）：http 层把全部请求分流到平台网络桥（Rust fetch 无 CORS）。
   *  Electron 缺省 false——靠 session.webRequest 注入 ACAO，渲染层 fetch 直连即可。 */
  forceNetworkBridge?: boolean
}

export interface DesktopNetworkBridge {
  /**
   * 普通请求。responseType:'arraybuffer' 时实现端约定：Electron 主进程回 base64 字符串
   * （ipc-fetch-service 语义），调用方负责 base64ToBytes 还原（见 desktop-ui api/http.ts）；
   * 第二实现（Tauri）必须在契约层对齐该形态或在桥内还原为字节。
   */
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
  | 'zplayer:share:resolve-request' | 'tv-pairing:event'

/** P1 仅用于收编既有高级服务；新功能不得新增到这里。 */
export interface DesktopLegacyBridge {
  invoke<T = unknown>(channel: DesktopInvokeChannel, data?: unknown): Promise<T>
  on<T = unknown>(channel: DesktopEventChannel, callback: (payload: T) => void): Unsubscribe
}

export interface DesktopBootBridge {
  /** 启动画面完成回调；Electron 实现包 preload 具名方法 bootDone（invoke 'boot:done'）。 */
  done(): Promise<void>
}

/** SSE 流式请求（AI 对话等）：preload 具名方法 streamFetch，返回中止句柄。 */
export interface DesktopStreamBridge {
  streamFetch(
    options: { url: string, method: string, headers: Record<string, string>, body: string, timeout: number },
    handlers: { onChunk(chunk: string): void, onDone(): void, onError(err: Error): void },
  ): { abort(): void }
}

/** 更新器载荷（useAppUpdater apply 的入参形态，字段全部可选渐进生效） */
export interface UpdatePayload {
  state?: string
  currentVersion?: string
  latestVersion?: string
  releaseNotes?: string
  progress?: number
  error?: string
  portable?: boolean
}

export interface DesktopUpdaterBridge {
  status(): Promise<UpdatePayload>
  check(): Promise<UpdatePayload>
  download(): Promise<UpdatePayload>
  cancel(): Promise<UpdatePayload>
  install(): Promise<void>
  /** 六个更新事件统一归一为 payload 回调；返回解绑函数 */
  onEvent(callback: (payload: UpdatePayload) => void): Unsubscribe
}

/** 全局快捷键读写（GlobalShortcutsConfig 形态由 store 侧定型，桥保持宽松） */
export interface DesktopShortcutBridge {
  get(): Promise<{ config: any, status: any }>
  set(config: any): Promise<{ ok: boolean, error?: string, config?: any, status?: any }>
}

/** 凭据/敏感配置持久化（P2 契约演进，spec §3.2 DesktopCredentialStore 的最小面）。
 *  Electron 实现映射主进程 userData 文件（zplayer:webdav-config:* / zplayer:github-config:*，
 *  通道与 payload 与 legacy 形态逐字节一致）；Tauri 实现为 appData 下的 JSON 文件。
 *  桥不可用（纯浏览器）时由调用方降级 localStorage。 */
export type DesktopCredentialKey = 'webdav' | 'github'

export interface DesktopCredentialBridge {
  get(key: DesktopCredentialKey): Promise<any>
  set(key: DesktopCredentialKey, value: any): Promise<void>
}

export interface DesktopPlatform {
  capabilities: Readonly<DesktopCapabilities>
  network: DesktopNetworkBridge
  window: DesktopWindowBridge
  novel: DesktopNovelBridge
  boot: DesktopBootBridge
  stream: DesktopStreamBridge
  updater: DesktopUpdaterBridge
  shortcuts: DesktopShortcutBridge
  credentialStore: DesktopCredentialBridge
  videoCache: VideoCachePlatform
  legacy: DesktopLegacyBridge
}
