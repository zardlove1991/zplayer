// 观影室（Watch Room）共享协议类型
// 参考 SzeMeng76/watch-room-server 的 types.ts，去掉 screen / music / voice 等非 MVP 能力。
// 本文件为纯类型 + 常量，零运行时依赖，mobile / desktop 均可复用。

export type RoomType = 'sync'

/** 点播播放状态（房主广播，全员同步） */
export interface PlayState {
  type: 'play'
  url: string
  currentTime: number
  isPlaying: boolean
  videoId: string
  videoName: string
  videoYear?: string
  searchTitle?: string
  episode?: number
  source: string
}

/** 直播频道状态（房主广播，全员同步） */
export interface LiveState {
  type: 'live'
  channelId: string
  channelName: string
  channelUrl: string
}

export interface Room {
  id: string
  name: string
  description: string
  password?: string
  isPublic: boolean
  roomType: RoomType
  ownerId: string
  ownerName: string
  ownerToken: string
  memberCount: number
  currentState: PlayState | LiveState | null
  createdAt: number
  lastOwnerHeartbeat: number
}

export interface Member {
  id: string
  name: string
  isOwner: boolean
  lastHeartbeat: number
}

export interface ChatMessage {
  id: string
  userId: string
  userName: string
  content: string
  type: 'text' | 'emoji'
  timestamp: number
}

export interface RoomMemberInfo {
  roomId: string
  userId: string
  userName: string
  isOwner: boolean
}

/** Server -> Client 事件 */
export interface ServerToClientEvents {
  'room:created': (room: Room) => void
  'room:joined': (data: { room: Room; members: Member[] }) => void
  'room:left': () => void
  'room:list': (rooms: Room[]) => void
  'room:member-joined': (member: Member) => void
  'room:member-left': (userId: string) => void
  'room:owner-changed': (data: { ownerId: string; ownerName: string }) => void
  /** 房主转移后服务端私有下发给新房主本人的夺回凭证（不出现在广播中） */
  'room:owner-token': (token: string) => void
  'room:deleted': () => void
  'play:update': (state: PlayState) => void
  'play:seek': (currentTime: number) => void
  'play:play': () => void
  'play:pause': () => void
  'play:change': (state: PlayState) => void
  'live:change': (state: LiveState) => void
  'chat:message': (message: ChatMessage) => void
  'state:cleared': () => void
  'heartbeat:pong': (data: { timestamp: number }) => void
  error: (message: string) => void
}

/** Client -> Server 事件 */
export interface ClientToServerEvents {
  'room:create': (
    data: {
      name: string
      description: string
      password?: string
      isPublic: boolean
      userName: string
      roomType?: RoomType
    },
    callback: (response: { success: boolean; room?: Room; error?: string }) => void,
  ) => void

  'room:join': (
    data: {
      roomId: string
      password?: string
      userName: string
      ownerToken?: string
    },
    callback: (response: { success: boolean; room?: Room; members?: Member[]; error?: string }) => void,
  ) => void

  'room:leave': () => void
  'room:list': (callback: (rooms: Room[]) => void) => void

  'play:update': (state: PlayState) => void
  'play:seek': (currentTime: number) => void
  'play:play': () => void
  'play:pause': () => void
  'play:change': (state: PlayState) => void

  'live:change': (state: LiveState) => void

  'chat:message': (data: { content: string; type: 'text' | 'emoji' }) => void

  'state:clear': (callback?: (response: { success: boolean; error?: string }) => void) => void

  heartbeat: () => void
}

/** 连接配置 */
export interface WatchRoomConfig {
  /** embedded = 本机内嵌服务器（Electron 主进程）；external = 独立外部服务器 */
  serverType: 'embedded' | 'external'
  /** embedded：内嵌服务器端口 */
  embeddedPort?: number
  /** embedded：是否监听 0.0.0.0 允许局域网加入 */
  embeddedLan?: boolean
  /** embedded：内嵌服务器鉴权 Key（由主进程生成并持久化） */
  embeddedAuth?: string
  /** external：服务器地址，如 http://1.2.3.4:3001 */
  externalServerUrl?: string
  /** external：AUTH_KEY */
  externalServerAuth?: string
}

/** localStorage 中保存的房间信息（用于断线自动重连/重进） */
export interface StoredRoomInfo {
  roomId: string
  roomName: string
  isOwner: boolean
  userName: string
  password?: string
  ownerToken?: string
  timestamp: number
}

/** 内嵌服务器状态（主进程 IPC 返回） */
export interface EmbeddedServerInfo {
  running: boolean
  port: number
  host: string
  url: string
  authKey: string
  lanUrls: string[]
  stats?: {
    totalRooms: number
    totalMembers: number
    rooms: Array<{ id: string; name: string; memberCount: number; isPublic: boolean; hasPassword: boolean; createdAt: number }>
  }
}

/** 存储 key */
export const WATCH_ROOM_STORAGE_KEY = 'watch_room_info'
