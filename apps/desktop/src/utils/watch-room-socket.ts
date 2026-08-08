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

  async connect(config: WatchRoomConnectionConfig): Promise<WatchRoomSocket> {
    if (this.socket?.connected) return this.socket
    if (this.connectionPromise) return this.connectionPromise

    // 已有 socket 实例（自动重连后断开）：直接再次 connect
    if (this.socket) {
      this.connectionPromise = new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          this.connectionPromise = null
          reject(new Error('Socket connection timeout'))
        }, 10_000)
        this.socket!.once('connect', () => {
          clearTimeout(timeout)
          this.connectionPromise = null
          resolve(this.socket!)
        })
        this.socket!.once('connect_error', (error) => {
          clearTimeout(timeout)
          this.connectionPromise = null
          reject(error)
        })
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
      this.socket.once('connect', () => {
        this.connectionPromise = null
        resolve(this.socket!)
      })
      this.socket.once('connect_error', (error) => {
        this.connectionPromise = null
        reject(error)
      })
    })
    return this.connectionPromise
  }

  disconnect() {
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
        console.warn('[WatchRoom] Heartbeat timeout, waiting for auto-reconnect')
        // 不主动断开，交给 Socket.IO 自动重连；重置时间戳避免重复告警
        this.lastHeartbeatResponse = now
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
