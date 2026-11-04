// 观影室 Pinia store（桌面端）
// - 配置（persist）：serverType / embeddedPort / embeddedLan / externalServerUrl /
//   externalServerAuth / userName
// - 运行时：serverInfo / socket / connected / currentRoom / members / chatMessages / isOwner
// - 房间信息存 localStorage（24h TTL），断线自动重连后自动 rejoin（带 ownerToken 夺回房主）
import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import type {
  ChatMessage,
  EmbeddedServerInfo,
  LiveState,
  Member,
  PlayState,
  Room,
  StoredRoomInfo,
} from '@zplayer/shared/watch-room'
import { WATCH_ROOM_STORAGE_KEY } from '@zplayer/shared/watch-room'
import { watchRoomSocketManager, type WatchRoomSocket } from '@/utils/watch-room-socket'
import { getDesktopPlatform } from '@/platform/current'

const ROOM_INFO_TTL = 24 * 60 * 60 * 1000

function storeRoomInfo(info: StoredRoomInfo) {
  try {
    localStorage.setItem(WATCH_ROOM_STORAGE_KEY, JSON.stringify(info))
  }
  catch { /* 忽略 localStorage 异常 */ }
}

function getStoredRoomInfo(): StoredRoomInfo | null {
  try {
    const raw = localStorage.getItem(WATCH_ROOM_STORAGE_KEY)
    if (!raw) return null
    const info = JSON.parse(raw) as StoredRoomInfo
    if (!info.roomId || Date.now() - info.timestamp > ROOM_INFO_TTL) {
      clearStoredRoomInfo()
      return null
    }
    return info
  }
  catch {
    return null
  }
}

function clearStoredRoomInfo() {
  try {
    localStorage.removeItem(WATCH_ROOM_STORAGE_KEY)
  }
  catch { /* 忽略 */ }
}

export const useWatchRoomStore = defineStore('watch-room', () => {
  // === 配置（持久化） ===
  const serverType = ref<'embedded' | 'external'>('embedded')
  const embeddedPort = ref(4101)
  const embeddedLan = ref(false)
  const externalServerUrl = ref('')
  const externalServerAuth = ref('')
  const userName = ref('')

  // === 运行时 ===
  const serverInfo = ref<EmbeddedServerInfo | null>(null)
  const socket = ref<WatchRoomSocket | null>(null)
  const connected = ref(false)
  const connecting = ref(false)
  const currentRoom = ref<Room | null>(null)
  const members = ref<Member[]>([])
  const chatMessages = ref<ChatMessage[]>([])
  const isOwner = ref(false)
  const roomList = ref<Room[]>([])
  const lastError = ref('')
  let boundSocket: WatchRoomSocket | null = null

  const isInRoom = computed(() => !!currentRoom.value)

  function getSocket(): WatchRoomSocket | null {
    return watchRoomSocketManager.getSocket()
  }

  // === 服务器（embedded） ===
  async function startEmbedded() {
    connecting.value = true
    lastError.value = ''
    try {
      if (!getDesktopPlatform().capabilities.legacyServices) {
        lastError.value = '当前环境不支持内嵌服务器（需 Electron）'
        return false
      }
      const res = await getDesktopPlatform().legacy.invoke('watch-room:server:start', {
        port: embeddedPort.value,
        lan: embeddedLan.value,
      }) as (EmbeddedServerInfo & { error?: string }) | null
      if (res?.running) {
        serverInfo.value = res
        await connectToServer()
        return true
      }
      lastError.value = res?.error || '内嵌服务器启动失败'
      return false
    }
    catch (e: any) {
      lastError.value = e?.message || String(e)
      return false
    }
    finally {
      connecting.value = false
    }
  }

  async function stopEmbedded() {
    await disconnect()
    try {
      if (getDesktopPlatform().capabilities.legacyServices) {
        serverInfo.value = await getDesktopPlatform().legacy.invoke<EmbeddedServerInfo>('watch-room:server:stop')
      }
    }
    catch { /* 忽略 */ }
    serverInfo.value = null
  }

  async function refreshServerStatus() {
    try {
      if (getDesktopPlatform().capabilities.legacyServices) {
        serverInfo.value = await getDesktopPlatform().legacy.invoke<EmbeddedServerInfo>('watch-room:server:status')
      }
    }
    catch { /* 忽略 */ }
  }

  // === 连接 ===
  async function connectToServer() {
    if (connecting.value) return false
    connecting.value = true
    lastError.value = ''
    try {
      let url = ''
      let authKey = ''
      if (serverType.value === 'embedded') {
        await refreshServerStatus()
        if (!serverInfo.value?.running) {
          lastError.value = '内嵌服务器未运行'
          return false
        }
        url = serverInfo.value.url
        authKey = serverInfo.value.authKey
      }
      else {
        url = externalServerUrl.value.trim()
        authKey = externalServerAuth.value.trim()
        if (!url) {
          lastError.value = '请填写外部服务器地址'
          return false
        }
        if (!/^https?:\/\//i.test(url)) {
          lastError.value = '外部服务器地址需以 http:// 或 https:// 开头'
          return false
        }
        if (!authKey) {
          lastError.value = '请填写外部服务器 AUTH_KEY'
          return false
        }
      }

      const sock = await watchRoomSocketManager.connect({ url, authKey })
      bindSocket(sock)
      connected.value = true
      // 连接成功后尝试自动 rejoin 之前的房间
      scheduleRejoin(sock)
      return true
    }
    catch (e: any) {
      lastError.value = e?.message || String(e)
      return false
    }
    finally {
      connecting.value = false
    }
  }

  function disconnect() {
    if (rejoinTimer) {
      clearTimeout(rejoinTimer)
      rejoinTimer = null
    }
    try {
      const sock = getSocket()
      if (sock?.connected) sock.emit('room:leave')
    }
    catch { /* 忽略 */ }
    watchRoomSocketManager.disconnect()
    socket.value = null
    boundSocket = null
    connected.value = false
    clearLocalRoomState()
  }

  // === 事件绑定 ===
  function bindSocket(sock: WatchRoomSocket) {
    if (boundSocket === sock) return
    boundSocket = sock
    socket.value = sock

    sock.on('room:member-joined', (member: Member) => {
      if (currentRoom.value && !members.value.some((m) => m.id === member.id)) {
        members.value = [...members.value, member]
        currentRoom.value = { ...currentRoom.value, memberCount: members.value.length }
      }
    })

    sock.on('room:member-left', (userId: string) => {
      if (!currentRoom.value) return
      const before = members.value.length
      members.value = members.value.filter((m) => m.id !== userId)
      if (before !== members.value.length) {
        currentRoom.value = { ...currentRoom.value, memberCount: members.value.length }
      }
    })

    // 房主离开后服务端会把房主转移给最早加入的成员
    sock.on('room:owner-changed', (data: { ownerId: string; ownerName: string }) => {
      if (!currentRoom.value) return
      currentRoom.value = { ...currentRoom.value, ownerId: data.ownerId, ownerName: data.ownerName }
      isOwner.value = data.ownerId === sock.id
      members.value = members.value.map((m) => ({ ...m, isOwner: m.id === data.ownerId }))
    })

    // 房主转移后服务端私有下发新 ownerToken：持久化，保证新房主断线重连后仍可夺回房主
    sock.on('room:owner-token', (token: string) => {
      if (!token || !currentRoom.value) return
      const info = getStoredRoomInfo()
      if (!info || info.roomId !== currentRoom.value.id) return
      storeRoomInfo({ ...info, ownerToken: token, isOwner: true, timestamp: Date.now() })
    })

    sock.on('room:deleted', () => {
      clearLocalRoomState()
      clearStoredRoomInfo()
    })

    sock.on('room:list', (rooms: Room[]) => {
      roomList.value = rooms
    })

    sock.on('play:update', (state: PlayState) => {
      if (currentRoom.value) currentRoom.value = { ...currentRoom.value, currentState: state }
    })

    sock.on('play:change', (state: PlayState) => {
      if (currentRoom.value) currentRoom.value = { ...currentRoom.value, currentState: state }
    })

    sock.on('live:change', (state: LiveState) => {
      if (currentRoom.value) currentRoom.value = { ...currentRoom.value, currentState: state }
    })

    sock.on('chat:message', (message: ChatMessage) => {
      if (!currentRoom.value) return
      chatMessages.value = [...chatMessages.value, message].slice(-500)
    })

    sock.on('state:cleared', () => {
      if (currentRoom.value) currentRoom.value = { ...currentRoom.value, currentState: null }
    })

    sock.on('error', (msg: string) => {
      lastError.value = msg
    })

    sock.on('connect', () => {
      connected.value = true
      scheduleRejoin(sock)
    })

    sock.on('disconnect', () => {
      connected.value = false
    })
  }

  // === 自动重进 ===
  let rejoinTimer: ReturnType<typeof setTimeout> | null = null
  function scheduleRejoin(sock: WatchRoomSocket) {
    const info = getStoredRoomInfo()
    if (!info) return
    // 连接抖动时多次触发只保留最后一次，避免重复 join 广播
    if (rejoinTimer) clearTimeout(rejoinTimer)
    rejoinTimer = setTimeout(() => {
      rejoinTimer = null
      if (!sock.connected) return
      // 若用户已加入其他房间（手动 join/create），跳过自动重进，避免被拉回旧房间
      if (currentRoom.value && currentRoom.value.id !== info.roomId) return
      sock.emit('room:join', {
        roomId: info.roomId,
        password: info.password,
        userName: info.userName,
        ownerToken: info.ownerToken,
      }, (res) => {
        if (res.success && res.room && res.members) {
          currentRoom.value = res.room
          members.value = res.members
          isOwner.value = res.room.ownerId === sock.id
          // 重进成功刷新本地存储：夺回房主后 ownerToken 需持久化，否则下次断线无法夺回
          storeRoomInfo({
            roomId: info.roomId,
            roomName: info.roomName,
            isOwner: isOwner.value,
            userName: info.userName,
            password: info.password,
            ownerToken: isOwner.value ? res.room.ownerToken : undefined,
            timestamp: Date.now(),
          })
        }
        else {
          // 房间已不存在 / 密码失效：清理本地残留状态，避免显示"幻影房间"
          clearStoredRoomInfo()
          clearLocalRoomState()
        }
      })
    }, 300)
  }

  function clearLocalRoomState() {
    currentRoom.value = null
    members.value = []
    chatMessages.value = []
    roomList.value = []
    isOwner.value = false
  }

  // === 房间操作 ===
  function createRoom(data: { name: string; description?: string; password?: string; isPublic?: boolean }) {
    const sock = getSocket()
    if (!sock?.connected) return Promise.reject(new Error('未连接服务器'))
    return new Promise<Room>((resolve, reject) => {
      sock.emit('room:create', {
        name: data.name,
        description: data.description || '',
        password: data.password || undefined,
        isPublic: data.isPublic ?? true,
        userName: userName.value || '匿名用户',
        roomType: 'sync',
      }, (res) => {
        if (res.success && res.room) {
          currentRoom.value = res.room
          isOwner.value = true
          members.value = [{
            id: sock.id!,
            name: userName.value || '匿名用户',
            isOwner: true,
            lastHeartbeat: Date.now(),
          }]
          chatMessages.value = []
          storeRoomInfo({
            roomId: res.room.id,
            roomName: res.room.name,
            isOwner: true,
            userName: userName.value || '匿名用户',
            password: data.password,
            ownerToken: res.room.ownerToken,
            timestamp: Date.now(),
          })
          resolve(res.room)
        }
        else {
          reject(new Error(res.error || '创建房间失败'))
        }
      })
    })
  }

  function joinRoom(roomId: string, password?: string) {
    const sock = getSocket()
    if (!sock?.connected) return Promise.reject(new Error('未连接服务器'))
    return new Promise<Room>((resolve, reject) => {
      sock.emit('room:join', {
        roomId,
        password: password || undefined,
        userName: userName.value || '匿名用户',
      }, (res) => {
        if (res.success && res.room && res.members) {
          currentRoom.value = res.room
          members.value = res.members
          isOwner.value = res.room.ownerId === sock.id
          chatMessages.value = []
          storeRoomInfo({
            roomId: res.room.id,
            roomName: res.room.name,
            isOwner: isOwner.value,
            userName: userName.value || '匿名用户',
            password,
            ownerToken: isOwner.value ? res.room.ownerToken : undefined,
            timestamp: Date.now(),
          })
          resolve(res.room)
        }
        else {
          reject(new Error(res.error || '加入房间失败'))
        }
      })
    })
  }

  function leaveRoom() {
    if (rejoinTimer) {
      clearTimeout(rejoinTimer)
      rejoinTimer = null
    }
    const sock = getSocket()
    try {
      if (sock?.connected) sock.emit('room:leave')
    }
    catch { /* 忽略 */ }
    clearLocalRoomState()
    clearStoredRoomInfo()
  }

  function getRoomList() {
    const sock = getSocket()
    if (!sock?.connected) return Promise.resolve([] as Room[])
    return new Promise<Room[]>((resolve) => {
      sock.emit('room:list', (rooms) => {
        roomList.value = rooms
        resolve(rooms)
      })
    })
  }

  // === 播放 / 聊天同步 ===
  function sendChat(content: string) {
    const sock = getSocket()
    if (!sock?.connected || !content.trim()) return
    sock.emit('chat:message', { content: content.trim(), type: 'text' })
  }

  function updatePlayState(state: PlayState) {
    getSocket()?.emit('play:update', state)
  }

  function seekPlayback(currentTime: number) {
    getSocket()?.emit('play:seek', currentTime)
  }

  function play() {
    getSocket()?.emit('play:play')
  }

  function pause() {
    getSocket()?.emit('play:pause')
  }

  function changeVideo(state: PlayState) {
    getSocket()?.emit('play:change', state)
  }

  function changeLiveChannel(state: LiveState) {
    getSocket()?.emit('live:change', state)
  }

  function clearRoomState() {
    const sock = getSocket()
    if (!sock?.connected) return
    sock.emit('state:clear', (res) => {
      if (res?.success) {
        // 服务端只广播给其他成员，房主本地需同步清空
        if (currentRoom.value) currentRoom.value = { ...currentRoom.value, currentState: null }
      }
      else {
        lastError.value = res?.error || '清除失败'
      }
    })
  }

  return {
    // 配置
    serverType,
    embeddedPort,
    embeddedLan,
    externalServerUrl,
    externalServerAuth,
    userName,
    // 运行时
    serverInfo,
    socket,
    connected,
    connecting,
    currentRoom,
    members,
    chatMessages,
    isOwner,
    roomList,
    lastError,
    isInRoom,
    // actions
    startEmbedded,
    stopEmbedded,
    refreshServerStatus,
    connectToServer,
    disconnect,
    createRoom,
    joinRoom,
    leaveRoom,
    getRoomList,
    sendChat,
    updatePlayState,
    seekPlayback,
    play,
    pause,
    changeVideo,
    changeLiveChannel,
    clearRoomState,
  }
}, {
  persist: {
    paths: ['serverType', 'embeddedPort', 'embeddedLan', 'externalServerUrl', 'externalServerAuth', 'userName'],
  },
})
