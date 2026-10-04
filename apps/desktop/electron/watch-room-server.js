// ========== 观影室内嵌 Socket.IO 服务器（Electron 主进程） ==========
// 移植自 SzeMeng76/watch-room-server 的 WatchRoomServer（MVP：房间 + 点播同步 +
// 直播切台同步 + 聊天 + 心跳清理；去掉 screen / music / voice 等非 MVP 能力）。
// 协议与参考仓库保持一致：握手 auth.token 鉴权；play:update / play:change /
// live:change / state:clear 仅房主；play:seek / play:play / play:pause /
// chat:message / heartbeat 任意成员。房主心跳超 30s 清空播放状态，超 5min 删房。
import { createServer } from 'http'
import os from 'os'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { app } from 'electron'
// socket.io 仅观影室用到：动态 import（startWatchRoomServer 内），避免主进程
// bundle 启动即加载 socket.io 全家桶（external 运行时解析，功能不变）

const CLEAR_STATE_TIMEOUT = 30 * 1000
const DELETE_ROOM_TIMEOUT = 5 * 60 * 1000
const MAX_USER_NAME = 50
const MAX_DESCRIPTION = 200
const MAX_STATE_URL = 8192

function cleanUserName(raw) {
  const name = typeof raw === 'string' ? raw.trim() : ''
  if (!name) return '匿名用户'
  return name.length > MAX_USER_NAME ? name.slice(0, MAX_USER_NAME) : name
}

function cleanDescription(raw) {
  return typeof raw === 'string' ? raw.slice(0, MAX_DESCRIPTION) : ''
}

function isValidPlayState(state) {
  return state && typeof state === 'object'
    && state.type === 'play'
    && typeof state.url === 'string' && state.url.length > 0 && state.url.length <= MAX_STATE_URL
    && typeof state.currentTime === 'number' && Number.isFinite(state.currentTime) && state.currentTime >= 0
    && typeof state.videoId === 'string' && state.videoId.length <= 512
    && typeof state.videoName === 'string' && state.videoName.length <= 512
    && typeof state.source === 'string' && state.source.length <= 256
}

function isValidLiveState(state) {
  return state && typeof state === 'object'
    && state.type === 'live'
    && typeof state.channelId === 'string' && state.channelId.length <= 512
    && typeof state.channelName === 'string' && state.channelName.length <= 512
    && typeof state.channelUrl === 'string' && state.channelUrl.length > 0 && state.channelUrl.length <= MAX_STATE_URL
}

class WatchRoomServer {
  constructor(io, authKey) {
    this.io = io
    this.authKey = authKey || ''
    this.rooms = new Map()
    this.members = new Map()
    this.socketToRoom = new Map()
    this.cleanupInterval = null
    this.setupEventHandlers()
    this.startCleanupTimer()
  }

  setupEventHandlers() {
    this.io.on('connection', (socket) => {
      // 鉴权：握手 auth.token 必须等于 AUTH_KEY
      const auth = socket.handshake.auth || {}
      if (!auth.token || auth.token !== this.authKey) {
        socket.emit('error', 'Unauthorized')
        socket.disconnect(true)
        return
      }

      // 创建房间
      socket.on('room:create', (data, callback) => {
        callback = typeof callback === 'function' ? callback : () => {}
        try {
          data = data && typeof data === 'object' ? data : {}
          const name = typeof data.name === 'string' ? data.name.trim() : ''
          if (!name || name.length > 50) {
            return callback({ success: false, error: '房间名称需为 1-50 个字符' })
          }
          const userName = cleanUserName(data.userName)
          const description = cleanDescription(data.description)
          const password = typeof data.password === 'string' && data.password ? data.password : undefined
          const isPublic = data.isPublic !== false
          const roomId = this.generateRoomId()
          const userId = socket.id
          const ownerToken = this.generateOwnerToken()
          // 一个 socket 只允许在一个房间：创建前先离开旧房间，避免成员残留与双房广播
          this.handleLeaveRoom(socket)

          const room = {
            id: roomId,
            name,
            description,
            password,
            isPublic,
            roomType: 'sync',
            ownerId: userId,
            ownerName: userName,
            ownerToken,
            memberCount: 1,
            currentState: null,
            createdAt: Date.now(),
            lastOwnerHeartbeat: Date.now(),
          }

          const member = {
            id: userId,
            name: userName,
            isOwner: true,
            lastHeartbeat: Date.now(),
          }

          this.rooms.set(roomId, room)
          this.members.set(roomId, new Map([[userId, member]]))
          this.socketToRoom.set(socket.id, { roomId, userId, userName, isOwner: true })
          socket.join(roomId)
          callback({ success: true, room })
        }
        catch (error) {
          console.error('[WatchRoom] Error creating room:', error)
          callback({ success: false, error: '创建房间失败' })
        }
      })

      // 加入房间（带 ownerToken 可夺回房主）
      socket.on('room:join', (data, callback) => {
        callback = typeof callback === 'function' ? callback : () => {}
        try {
          data = data && typeof data === 'object' ? data : {}
          const roomId = typeof data.roomId === 'string' ? data.roomId : ''
          if (!roomId) return callback({ success: false, error: '房间号无效' })
          const userName = cleanUserName(data.userName)
          const password = typeof data.password === 'string' ? data.password : undefined
          const ownerToken = typeof data.ownerToken === 'string' ? data.ownerToken : undefined
          const room = this.rooms.get(roomId)
          if (!room) return callback({ success: false, error: '房间不存在' })
          if (room.password && room.password !== password) {
            return callback({ success: false, error: '密码错误' })
          }

          // 一个 socket 只允许在一个房间：加入前先离开旧房间（加入自身所在房间除外），
          // 避免成员残留与双房广播
          if (this.socketToRoom.get(socket.id)?.roomId !== roomId) this.handleLeaveRoom(socket)

          const userId = socket.id
          let isOwner = false
          if (ownerToken && ownerToken === room.ownerToken) {
            isOwner = true
            room.ownerName = userName
            room.ownerId = userId
            room.lastOwnerHeartbeat = Date.now()
            this.rooms.set(roomId, room)
          }

          const member = { id: userId, name: userName, isOwner, lastHeartbeat: Date.now() }

          const roomMembers = this.members.get(roomId)
          if (roomMembers) {
            if (isOwner) {
              // 老房主 socket 已断，直接移除旧 owner 成员
              Array.from(roomMembers.entries()).forEach(([memberId, existingMember]) => {
                if (existingMember.isOwner && memberId !== userId) {
                  roomMembers.delete(memberId)
                  // 若旧房主 socket 尚未触发 disconnect（断线重连竞态），同步清理其
                  // socketToRoom 映射并踢出 socket.io room，避免旧 socket 残留房主权限、
                  // 或旧 disconnect 事件再次触发房主转移（双重转移）
                  const staleInfo = this.socketToRoom.get(memberId)
                  if (staleInfo && staleInfo.roomId === roomId) {
                    this.socketToRoom.delete(memberId)
                    const staleSocket = this.io.sockets.sockets.get(memberId)
                    if (staleSocket) staleSocket.leave(roomId)
                  }
                  // 通知其余成员旧房主已移出（旧实现依赖其 disconnect 补发，可能永远不到）
                  this.io.to(roomId).emit('room:member-left', memberId)
                }
              })
            }
            roomMembers.set(userId, member)
            room.memberCount = roomMembers.size
            this.rooms.set(roomId, room)
          }

          this.socketToRoom.set(socket.id, { roomId, userId, userName, isOwner })
          socket.join(roomId)
          socket.to(roomId).emit('room:member-joined', member)

          const members = Array.from(roomMembers?.values() || [])
          // 夺回房主时须把 ownerToken 返回给本人（否则客户端断线后无法再次夺回），
          // 对其他成员仍走 sanitizeRoom 剔除
          const sanitized = this.sanitizeRoom(room)
          callback({
            success: true,
            room: isOwner ? { ...sanitized, ownerToken: room.ownerToken } : sanitized,
            members,
          })
        }
        catch (error) {
          console.error('[WatchRoom] Error joining room:', error)
          callback({ success: false, error: '加入房间失败' })
        }
      })

      // 离开房间
      socket.on('room:leave', () => this.handleLeaveRoom(socket))

      // 获取房间列表（只返回公开房间）
      socket.on('room:list', (callback) => {
        callback = typeof callback === 'function' ? callback : () => {}
        const publicRooms = Array.from(this.rooms.values())
          .filter((room) => room.isPublic)
          .map((room) => this.sanitizeRoom(room))
        callback(publicRooms)
      })

      // 播放状态更新（仅房主）
      socket.on('play:update', (state) => {
        const roomInfo = this.socketToRoom.get(socket.id)
        if (!roomInfo || !roomInfo.isOwner) return
        if (!isValidPlayState(state)) return
        const room = this.rooms.get(roomInfo.roomId)
        if (room) {
          room.currentState = state
          this.rooms.set(roomInfo.roomId, room)
          socket.to(roomInfo.roomId).emit('play:update', state)
        }
      })

      // 播放进度跳转（任意成员）
      socket.on('play:seek', (currentTime) => {
        const roomInfo = this.socketToRoom.get(socket.id)
        if (!roomInfo || typeof currentTime !== 'number' || !Number.isFinite(currentTime)
          || currentTime < 0 || currentTime > 24 * 60 * 60) return
        socket.to(roomInfo.roomId).emit('play:seek', currentTime)
      })

      // 播放 / 暂停（任意成员）
      socket.on('play:play', () => {
        const roomInfo = this.socketToRoom.get(socket.id)
        if (!roomInfo) return
        socket.to(roomInfo.roomId).emit('play:play')
      })

      socket.on('play:pause', () => {
        const roomInfo = this.socketToRoom.get(socket.id)
        if (!roomInfo) return
        socket.to(roomInfo.roomId).emit('play:pause')
      })

      // 切换视频 / 集数（仅房主）
      socket.on('play:change', (state) => {
        const roomInfo = this.socketToRoom.get(socket.id)
        if (!roomInfo || !roomInfo.isOwner) return
        if (!isValidPlayState(state)) return
        const room = this.rooms.get(roomInfo.roomId)
        if (room) {
          room.currentState = state
          this.rooms.set(roomInfo.roomId, room)
          socket.to(roomInfo.roomId).emit('play:change', state)
        }
      })

      // 切换直播频道（仅房主）
      socket.on('live:change', (state) => {
        const roomInfo = this.socketToRoom.get(socket.id)
        if (!roomInfo || !roomInfo.isOwner) return
        if (!isValidLiveState(state)) return
        const room = this.rooms.get(roomInfo.roomId)
        if (room) {
          room.currentState = state
          this.rooms.set(roomInfo.roomId, room)
          socket.to(roomInfo.roomId).emit('live:change', state)
        }
      })

      // 聊天消息（任意成员）
      socket.on('chat:message', (data) => {
        const roomInfo = this.socketToRoom.get(socket.id)
        if (!roomInfo) return
        data = data && typeof data === 'object' ? data : {}
        const content = typeof data.content === 'string' ? data.content.trim() : ''
        if (!content || content.length > 500) return
        const type = data.type === 'emoji' ? 'emoji' : 'text'
        const message = {
          id: this.generateMessageId(),
          userId: roomInfo.userId,
          userName: roomInfo.userName,
          content,
          type,
          timestamp: Date.now(),
        }
        this.io.to(roomInfo.roomId).emit('chat:message', message)
      })

      // 清除房间播放状态（仅房主）
      socket.on('state:clear', (callback) => {
        const roomInfo = this.socketToRoom.get(socket.id)
        if (!roomInfo) {
          callback?.({ success: false, error: 'Not in a room' })
          return
        }
        if (!roomInfo.isOwner) {
          callback?.({ success: false, error: 'Not owner' })
          return
        }
        const room = this.rooms.get(roomInfo.roomId)
        if (room) {
          room.currentState = null
          this.rooms.set(roomInfo.roomId, room)
          socket.to(roomInfo.roomId).emit('state:cleared')
          callback?.({ success: true })
        }
        else {
          callback?.({ success: false, error: 'Room not found' })
        }
      })

      // 心跳：更新成员/房主时间戳，刷新状态清理计时
      socket.on('heartbeat', () => {
        const roomInfo = this.socketToRoom.get(socket.id)
        if (roomInfo) {
          const roomMembers = this.members.get(roomInfo.roomId)
          const member = roomMembers?.get(roomInfo.userId)
          if (member) {
            member.lastHeartbeat = Date.now()
            roomMembers?.set(roomInfo.userId, member)
          }
          if (roomInfo.isOwner) {
            const room = this.rooms.get(roomInfo.roomId)
            if (room) {
              room.lastOwnerHeartbeat = Date.now()
              this.rooms.set(roomInfo.roomId, room)
            }
          }
        }
        // 无论是否在房间都回 pong：客户端以 pong 作为连接活性基准，
        // 仅浏览房间列表（未入房）的 socket 也必须收到 pong，否则会被误判心跳超时强制重连
        socket.emit('heartbeat:pong', { timestamp: Date.now() })
      })

      // 断开连接
      socket.on('disconnect', () => this.handleLeaveRoom(socket))
    })
  }

  handleLeaveRoom(socket) {
    const roomInfo = this.socketToRoom.get(socket.id)
    if (!roomInfo) return

    const { roomId, userId, isOwner } = roomInfo
    const roomMembers = this.members.get(roomId)
    if (roomMembers) {
      roomMembers.delete(userId)
      const room = this.rooms.get(roomId)
      if (room) {
        room.memberCount = roomMembers.size
        if (isOwner && roomMembers.size > 0) {
          // 房主离开：转移给最早加入的成员，避免房间无主
          const nextOwner = Array.from(roomMembers.values())[0]
          nextOwner.isOwner = true
          roomMembers.set(nextOwner.id, nextOwner)
          room.ownerId = nextOwner.id
          room.ownerName = nextOwner.name
          room.lastOwnerHeartbeat = Date.now()
          // 房主转移：把当前 ownerToken 私有下发给新房主本人（不进广播），
          // 保证新房主断线重连后仍可夺回房主，避免房间进入"无主"状态；
          // 不重新签发 token，保留旧房主网络抖动快速重连时夺回房主的语义
          const nextOwnerInfo = this.socketToRoom.get(nextOwner.id)
          if (nextOwnerInfo) nextOwnerInfo.isOwner = true
          const nextOwnerSocket = this.io.sockets.sockets.get(nextOwner.id)
          if (nextOwnerSocket) nextOwnerSocket.emit('room:owner-token', room.ownerToken)
          this.io.to(roomId).emit('room:owner-changed', {
            ownerId: nextOwner.id,
            ownerName: nextOwner.name,
          })
        }
        this.rooms.set(roomId, room)
      }
      socket.to(roomId).emit('room:member-left', userId)
      if (roomMembers.size === 0) this.deleteRoom(roomId)
    }
    socket.leave(roomId)
    this.socketToRoom.delete(socket.id)
  }

  deleteRoom(roomId) {
    this.io.to(roomId).emit('room:deleted')
    // 清理该房间所有 socket 的房间映射，避免成员残留"在房间内"状态
    for (const [socketId, info] of this.socketToRoom.entries()) {
      if (info.roomId === roomId) {
        this.socketToRoom.delete(socketId)
        const sock = this.io.sockets.sockets.get(socketId)
        if (sock) sock.leave(roomId)
      }
    }
    this.rooms.delete(roomId)
    this.members.delete(roomId)
  }

  startCleanupTimer() {
    this.cleanupInterval = setInterval(() => {
      const now = Date.now()
      this.rooms.forEach((room, roomId) => {
        const timeSinceHeartbeat = now - room.lastOwnerHeartbeat
        if (timeSinceHeartbeat > CLEAR_STATE_TIMEOUT && room.currentState !== null) {
          room.currentState = null
          this.rooms.set(roomId, room)
          this.io.to(roomId).emit('state:cleared')
        }
        if (timeSinceHeartbeat > DELETE_ROOM_TIMEOUT) {
          this.deleteRoom(roomId)
        }
      })
    }, 10_000)
  }

  /** 对外返回的房间对象：剔除 ownerToken / 真实密码 / 内部心跳时间戳，防止权限泄漏 */
  sanitizeRoom(room) {
    if (!room) return null
    return {
      id: room.id,
      name: room.name,
      description: room.description,
      password: room.password ? '********' : undefined,
      isPublic: room.isPublic,
      roomType: room.roomType,
      ownerId: room.ownerId,
      ownerName: room.ownerName,
      memberCount: room.memberCount,
      currentState: room.currentState,
      createdAt: room.createdAt,
    }
  }

  generateRoomId() {
    return Math.random().toString(36).substring(2, 8).toUpperCase()
  }

  /** 房主夺回凭证：需足够长且不可预测，避免被暴力猜测（房间号 6 位仅便于口头传播） */
  generateOwnerToken() {
    return crypto.randomBytes(16).toString('hex')
  }

  generateMessageId() {
    return `${Date.now()}-${Math.random().toString(36).substring(2, 9)}`
  }

  destroy() {
    if (this.cleanupInterval) clearInterval(this.cleanupInterval)
  }

  getStats() {
    return {
      totalRooms: this.rooms.size,
      totalMembers: Array.from(this.members.values()).reduce((sum, m) => sum + m.size, 0),
      rooms: Array.from(this.rooms.values()).map((room) => ({
        id: room.id,
        name: room.name,
        memberCount: room.memberCount,
        isPublic: room.isPublic,
        hasPassword: !!room.password,
        createdAt: room.createdAt,
      })),
    }
  }
}

// ========== 模块级服务器管理 ==========

let httpServer = null
let io = null
let roomServer = null
let currentOptions = null

function configFile() {
  return path.join(app.getPath('userData'), 'watch-room.json')
}

function loadAuthKey() {
  try {
    const raw = fs.readFileSync(configFile(), 'utf8')
    const data = JSON.parse(raw)
    if (data && typeof data.authKey === 'string' && data.authKey.length >= 16) return data.authKey
  }
  catch { /* 首次启动无配置 */ }
  return null
}

function saveAuthKey(authKey) {
  try {
    fs.mkdirSync(path.dirname(configFile()), { recursive: true })
    fs.writeFileSync(configFile(), JSON.stringify({ authKey }), 'utf8')
  }
  catch (e) {
    console.error('[WatchRoom] save auth key failed:', e)
  }
}

function getLanUrls(port) {
  const urls = []
  const interfaces = os.networkInterfaces()
  for (const name of Object.keys(interfaces)) {
    for (const net of interfaces[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        urls.push(`http://${net.address}:${port}`)
      }
    }
  }
  return urls
}

export async function startWatchRoomServer(options = {}) {
  if (roomServer) return getWatchRoomServerInfo()

  const port = Number(options.port) || 4101
  const lan = !!options.lan
  let authKey = options.authKey || loadAuthKey() || crypto.randomBytes(16).toString('hex')
  if (options.authKey) saveAuthKey(authKey)

  const host = lan ? '0.0.0.0' : '127.0.0.1'
  const server = createServer()
  const { Server: SocketIOServer } = await import('socket.io')
  const nextIo = new SocketIOServer(server, {
    cors: { origin: true, credentials: true },
  })

  // 先 listen 成功再挂载业务逻辑，避免端口占用等失败时残留半启动状态
  await new Promise((resolve, reject) => {
    const onError = (err) => {
      server.removeListener('listening', onListening)
      reject(err)
    }
    const onListening = () => {
      server.removeListener('error', onError)
      resolve()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(port, host)
  })

  httpServer = server
  io = nextIo
  roomServer = new WatchRoomServer(io, authKey)
  currentOptions = { port, lan, authKey, host }
  return getWatchRoomServerInfo()
}

export async function stopWatchRoomServer() {
  if (roomServer) {
    roomServer.destroy()
    roomServer = null
  }
  if (io) {
    io.close()
    io = null
  }
  if (httpServer) {
    try { httpServer.close() } catch {}
    httpServer = null
  }
  currentOptions = null
}

export function getWatchRoomServerInfo() {
  if (!roomServer || !currentOptions) {
    return { running: false, port: 0, host: '', url: '', authKey: '', lanUrls: [], stats: null }
  }
  const { port, host, lan, authKey } = currentOptions
  const url = lan ? getLanUrls(port)[0] || `http://127.0.0.1:${port}` : `http://127.0.0.1:${port}`
  return {
    running: true,
    port,
    host,
    url,
    authKey,
    lanUrls: lan ? getLanUrls(port) : [],
    stats: roomServer.getStats(),
  }
}
