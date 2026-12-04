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
  /** 局域网海报分享：Electron 随 legacyServices 开放；Tauri 经 share_cmd.rs 独立接线后开放。
   *  消费方一律用 `legacyServices || share` 判定，避免为单个能力放开整个 legacy 面。 */
  share?: boolean
  /** 原生文件对话框 + 本地文件读写（字幕/壁纸等）：Electron 随 legacyServices 开放；
   *  Tauri 经 rfd + Rust 命令开放。消费方用 `legacyServices || localFiles` 判定。 */
  localFiles?: boolean
  /** TVBox/drrpy 本地脚本服务；Electron 随 legacyServices，Tauri 经 tvbox_cmd.rs 接线。 */
  tvbox?: boolean
  /** 浏览器扩展源桥；Electron 随 legacyServices，Tauri 经 ext_bridge_cmd.rs 接线。 */
  extBridge?: boolean
  /** TV 局域网配对；Electron 随 legacyServices，Tauri 经 tv_pairing_cmd.rs 接线。 */
  tvPairing?: boolean
  /** DLNA 投屏（SSDP + AVTransport）；Electron 随 legacyServices，Tauri 经 dlna_cmd.rs。 */
  dlna?: boolean
  /** Edge TTS 哑管道；Electron 随 legacyServices，Tauri 经 tts_cmd.rs。 */
  tts?: boolean
  /** P5.1 多窗口域：pet/lyric/boot 三窗 + 托盘 + Boss Key + 深链（zplayer-tauri://）。
   *  Electron 恒 true（原生具备）；Tauri P5.1 起经 multiwindow_cmd.rs 接线后 true。
   *  消费门控一律 `legacyServices || multiWindow`（两壳统一路径）。 */
  multiWindow: boolean
  /** 网盘文件源（账号存储 + 带凭据的媒体代理）：Electron 经 preload 具名桥开放；
   *  Tauri 未接线（`drive` 缺省）。消费方用 `platform.drive` 是否存在做门控。 */
  drive?: boolean
  /** 无 ACAO 注入的壳（Tauri）：http 层把全部请求分流到平台网络桥（Rust fetch 无 CORS）。
   *  Electron 缺省 false——靠 session.webRequest 注入 ACAO，渲染层 fetch 直连即可。 */
  forceNetworkBridge?: boolean
}

/** 探测桥请求（P4）：前缀读取语义——Range 尽量让服务器只回头部，maxBytes 上限
 *  兜服务器忽略 Range 回整包的形态（读够即断流）。signal 供批量取消。 */
export interface PlatformProbeRequest {
  url: string
  /** Range 头值（如 bytes=0-65535）；缺省 = 无 Range（channel-probe manifest 请求语义） */
  range?: string
  timeoutMs: number
  maxBytes: number
  signal?: AbortSignal
}

export interface PlatformProbeResponse {
  status: number
  /** 前缀文本（maxBytes 截断；TextDecoder utf-8 流式解码） */
  bodyText: string
  contentType?: string
  /** 重定向落点（resp.url；Tauri = response.url()） */
  finalUrl: string
  bytesRead: number
  elapsedMs: number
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
  /** 频道测速（对齐 Electron zplayer:channel-speed-test：Range 0-1 首字节延迟） */
  speedTest(url: string): Promise<{ ok: boolean, latency?: number, ipVersion?: string, error?: string }>
  /**
   * 探测桥（P4 探测下沉唯一缝）：m3u8/分片前缀读取。Electron 实现 = 渲染层 fetch
   * readPrefix（原生无 CORS）；Tauri 实现 = invoke http_fetch（maxReadBytes 前缀模式）。
   * desktop-ui 禁 @tauri-apps/*（边界检查器），探测实现全走本缝。
   */
  probeFetch(req: PlatformProbeRequest): Promise<PlatformProbeResponse>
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
  | 'zplayer:share:resolve-request' | 'tv-pairing:event' | 'zplayer:tts:frame'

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

/** 更新器载荷（共享 store app-update 的 apply 入参形态，字段全部可选渐进生效） */
export interface UpdatePayload {
  state?: string
  currentVersion?: string
  latestVersion?: string
  releaseNotes?: string
  progress?: number
  error?: string
  portable?: boolean
  downloadedBytes?: number
  totalBytes?: number | null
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
 *  Electron 实现映射主进程 userData 文件（zplayer:webdav-config:* / zplayer:github-config:* /
 *  zplayer:dav-media-accounts:*，通道与 payload 与 legacy 形态逐字节一致；
 *  Tauri 实现为 appData 下的文件（Windows 走 DPAPI 信封加密）。
 *  桥不可用（纯浏览器）时由调用方降级 localStorage（降级路径不得落密码明文）。
 *  新增键必须在两端（Electron 通道表 + Tauri Rust 键白名单）同时接线，
 *  否则该键会静默写不进/读不出。 */
export type DesktopCredentialKey = 'webdav' | 'github' | 'dav-media'

export interface DesktopCredentialBridge {
  get(key: DesktopCredentialKey): Promise<any>
  set(key: DesktopCredentialKey, value: any): Promise<void>
}

/** 网盘账号（凭据由主进程 safeStorage 加密落盘；渲染层只拿到运行时需要的原值）。 */
export interface DesktopDriveAccount {
  id: string
  provider: string
  name: string
  credential: string
}

export interface DesktopDriveStreamRequest {
  accountId: string
  /** provider.resolveStream 返回的完整播放头（含 Cookie）；只在内存，不落盘、不进媒体 URL */
  url: string
  headers: Record<string, string>
  /** provider 声明的凭据主机白名单；透传给主进程 registerDriveStream */
  cookieHosts?: string[]
}

export interface DesktopDriveBridge {
  listAccounts(): Promise<DesktopDriveAccount[]>
  saveAccount(account: DesktopDriveAccount): Promise<{ ok: boolean, account?: DesktopDriveAccount, error?: string }>
  removeAccount(id: string): Promise<{ ok: boolean, error?: string }>
  resetAccounts(): Promise<{ ok: boolean, error?: string }>
  registerStream(input: DesktopDriveStreamRequest): Promise<{ ok: true, mediaUrl: string } | { ok: false, error: string }>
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
  /** 网盘文件源（Electron 已接线；Tauri 未实现 → 缺省） */
  drive?: DesktopDriveBridge
}
