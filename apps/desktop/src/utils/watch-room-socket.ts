// 观影室 Socket.IO 客户端管理器（单例）
// 参考 SzeMeng76/moon-tv-plus 的 watch-room-socket.ts：心跳 5s、自动重连、
// 页面可见性恢复连接。连接配置由 Pinia store 解析（embedded / external 统一成 url + authKey）。
import type { Socket } from 'socket.io-client'
import { io } from 'socket.io-client'
import type { ClientToServerEvents, ServerToClientEvents } from '@zplayer/shared/watch-room'

export type WatchRoomSocket = Socket<ServerToClientEvents, ClientToServerEvents>

export interface WatchRoomConnectionConfig {
  /** 服务器地址，如 http://127.0.0.1:4101 或 http://1.2.3.4:3001 */
  url: string
  /** AUTH_KEY：握手 auth.token + Authorization header */
  authKey: string
}

class WatchRoomSocketManager {
  private socket: WatchRoomSocket | null = null
  private config: WatchRoomConnectionConfig | null = null
  private connectionPromise: Promise<WatchRoomSocket> | null = null
  private heartbeatInterval: ReturnType<typeof setInterval> | null = null
  private heartbeatTimeoutCheck: ReturnType<typeof setInterval> | null = null
  private lastHeartbeatResponse = Date.now()
  private visibilityHandler: (() => void) | null = null
  private reconnectFailedCallback: (() => void) | null = null
  private reconnectSuccessCallback: (() => void) | null = null
  // 记录 pending 连接监听器，避免多次 connect 重复注册（once 也会堆积）
  private pendingConnectHandler: (() => void) | null = null
  private pendingConnectErrorHandler: ((error: Error) => void) | null = null

  async connect(config: WatchRoomConnectionConfig): Promise<WatchRoomSocket> {
    // 目标服务器 / 鉴权发生变化时重建 socket，避免复用旧服务器的连接
    if (this.socket && this.config && (this.config.url !== config.url || this.config.authKey !== config.authKey)) {
      this.disconnect()
    }
    if (this.socket?.connected) return this.socket
    if (this.connectionPromise) return this.connectionPromise

    // 已有 socket 实例（自动重连后断开）：直接再次 connect
    if (this.socket) {
      this.connectionPromise = new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          this.connectionPromise = null
          reject(new Error('Socket connection timeout'))
        }, 10_000)
        this.registerPendingConnectionHandlers(resolve, reject, timeout)
        if (!this.socket!.connected) this.socket!.connect()
      })
      return this.connectionPromise
    }

    this.config = config
    this.socket = io(config.url, {
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
      reconnectionAttempts: 5,
      auth: { token: config.authKey },
      extraHeaders: config.authKey ? { Authorization: `Bearer ${config.authKey}` } : undefined,
    })

    this.lastHeartbeatResponse = Date.now()
    this.setupEventListeners()
    this.startHeartbeat()
    this.startHeartbeatTimeoutCheck()
    this.setupVisibilityListener()

    this.connectionPromise = new Promise((resolve, reject) => {
      if (!this.socket) {
        this.connectionPromise = null
        reject(new Error('Socket not initialized'))
        return
      }
      this.registerPendingConnectionHandlers(resolve, reject)
    })
    return this.connectionPromise
  }

  /** 注册 pending connect / connect_error 监听（先清理旧监听，防止多次 connect 后堆叠） */
  private registerPendingConnectionHandlers(
    resolve: (socket: WatchRoomSocket) => void,
    reject: (error: Error) => void,
    timeout?: ReturnType<typeof setTimeout>,
  ) {
    this.clearPendingConnectionHandlers()
    const socket = this.socket
    if (!socket) return
    this.pendingConnectHandler = () => {
      if (timeout) clearTimeout(timeout)
      this.connectionPromise = null
      this.pendingConnectHandler = null
      this.pendingConnectErrorHandler = null
      resolve(socket)
    }
    this.pendingConnectErrorHandler = (error: Error) => {
      if (timeout) clearTimeout(timeout)
      this.connectionPromise = null
      this.pendingConnectHandler = null
      this.pendingConnectErrorHandler = null
      reject(error)
    }
    socket.once('connect', this.pendingConnectHandler)
    socket.once('connect_error', this.pendingConnectErrorHandler)
  }

  private clearPendingConnectionHandlers() {
    if (this.socket) {
      if (this.pendingConnectHandler) this.socket.off('connect', this.pendingConnectHandler)
      if (this.pendingConnectErrorHandler) this.socket.off('connect_error', this.pendingConnectErrorHandler)
    }
    this.pendingConnectHandler = null
    this.pendingConnectErrorHandler = null
  }

  disconnect() {
    this.clearPendingConnectionHandlers()
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval)
      this.heartbeatInterval = null
    }
    if (this.heartbeatTimeoutCheck) {
      clearInterval(this.heartbeatTimeoutCheck)
      this.heartbeatTimeoutCheck = null
    }
    this.removeVisibilityListener()

    if (this.socket) {
      this.socket.off('connect')
      this.socket.off('disconnect')
      this.socket.off('error')
      this.socket.off('heartbeat:pong')
      this.socket.io.off('reconnect_attempt')
      this.socket.io.off('reconnect')
      this.socket.io.off('reconnect_failed')
      this.socket.disconnect()
      this.socket = null
    }
    this.connectionPromise = null
    this.config = null
  }

  getSocket(): WatchRoomSocket | null {
    return this.socket
  }

  isConnected(): boolean {
    return this.socket?.connected ?? false
  }

  setReconnectFailedCallback(callback: (() => void) | null) {
    this.reconnectFailedCallback = callback
  }

  setReconnectSuccessCallback(callback: (() => void) | null) {
    this.reconnectSuccessCallback = callback
  }

  private setupEventListeners() {
    if (!this.socket) return
    // 首次连接 / 自动重连成功后重置心跳超时基准，避免用模块加载时的旧时间戳误判超时
    this.socket.on('connect', () => {
      this.lastHeartbeatResponse = Date.now()
    })
    // 服务端每次 heartbeat 都会回 heartbeat:pong，用于更新超时检测时间戳
    this.socket.on('heartbeat:pong', () => {
      this.lastHeartbeatResponse = Date.now()
    })
    this.socket.io.on('reconnect_attempt', () => {
      // eslint-disable-next-line no-console
      console.log('[WatchRoom] Reconnect attempt')
    })
    this.socket.io.on('reconnect', () => {
      this.lastHeartbeatResponse = Date.now()
      this.reconnectSuccessCallback?.()
    })
    this.socket.io.on('reconnect_failed', () => {
      // eslint-disable-next-line no-console
      console.error('[WatchRoom] Reconnect failed after all attempts')
      this.reconnectFailedCallback?.()
    })
  }

  private startHeartbeat() {
    if (this.heartbeatInterval) clearInterval(this.heartbeatInterval)
    this.heartbeatInterval = setInterval(() => {
      if (this.socket?.connected) this.socket.emit('heartbeat')
    }, 5000)
  }

  private startHeartbeatTimeoutCheck() {
    if (this.heartbeatTimeoutCheck) clearInterval(this.heartbeatTimeoutCheck)
    this.heartbeatTimeoutCheck = setInterval(() => {
      if (!this.socket?.connected) return
      const now = Date.now()
      if (now - this.lastHeartbeatResponse > 15_000) {
        console.warn('[WatchRoom] Heartbeat timeout, forcing reconnect')
        // 主动关闭底层传输，触发 Socket.IO 自动重连（reconnection: true）；
        // 仅等待的话，服务器假死但 TCP 未断时永远不会触发重连
        this.lastHeartbeatResponse = now
        this.socket?.io.engine.close()
      }
    }, 3000)
  }

  private setupVisibilityListener() {
    if (typeof document === 'undefined') return
    this.visibilityHandler = () => {
      if (document.visibilityState === 'visible' && this.socket && !this.socket.connected) {
        this.socket.connect()
      }
    }
    document.addEventListener('visibilitychange', this.visibilityHandler)
  }

  private removeVisibilityListener() {
    if (typeof document === 'undefined' || !this.visibilityHandler) return
    document.removeEventListener('visibilitychange', this.visibilityHandler)
    this.visibilityHandler = null
  }
}

export const watchRoomSocketManager = new WatchRoomSocketManager()
