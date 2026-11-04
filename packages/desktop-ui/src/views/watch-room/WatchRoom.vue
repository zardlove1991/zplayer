<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { NButton, NInput, NInputNumber, NSwitch, NIcon, useMessage } from 'naive-ui'
import { LockClosedOutline } from '@vicons/ionicons5'
import { useWatchRoomStore } from '@/stores/watch-room'

defineOptions({ name: 'WatchRoom' })

const store = useWatchRoomStore()
const message = useMessage()

// === 表单 ===
const roomName = ref('')
const roomPassword = ref('')
const roomPublic = ref(true)
const joinRoomId = ref('')
const joinPassword = ref('')
const chatText = ref('')
const chatListEl = ref<HTMLElement | null>(null)
const creating = ref(false)
const joining = ref(false)

// === 服务器 ===
const serverTypeLabel = computed(() => store.serverType === 'embedded' ? '内嵌服务器（本机）' : '外部服务器')

async function handleStartServer() {
  const ok = await store.startEmbedded()
  if (ok) {
    message.success('内嵌服务器已启动并连接')
    store.getRoomList()
  }
  else if (store.lastError) {
    message.error(store.lastError)
  }
}

async function handleStopServer() {
  await store.stopEmbedded()
  message.info('内嵌服务器已停止')
}

async function handleConnect() {
  if (store.connecting) return
  let ok = false
  if (store.serverType === 'embedded') {
    if (!store.serverInfo?.running) ok = await store.startEmbedded()
    else ok = await store.connectToServer()
  }
  else {
    ok = await store.connectToServer()
  }
  if (ok) {
    message.success('已连接服务器')
    store.getRoomList()
  }
  else if (store.lastError) {
    message.error(store.lastError)
  }
}

function handleDisconnect() {
  store.disconnect()
  message.info('已断开连接')
}

// === 房间 ===
async function handleCreateRoom() {
  if (!roomName.value.trim()) {
    message.warning('请填写房间名称')
    return
  }
  creating.value = true
  try {
    const room = await store.createRoom({
      name: roomName.value.trim(),
      password: roomPassword.value || undefined,
      isPublic: roomPublic.value,
    })
    message.success(`房间 ${room.name} 已创建`)
    roomName.value = ''
    roomPassword.value = ''
  }
  catch (e: any) {
    message.error(e?.message || '创建房间失败')
  }
  finally {
    creating.value = false
  }
}

async function handleJoinRoom() {
  if (!joinRoomId.value.trim()) {
    message.warning('请填写房间号')
    return
  }
  joining.value = true
  try {
    await store.joinRoom(joinRoomId.value.trim().toUpperCase(), joinPassword.value || undefined)
    message.success('已加入房间')
    joinRoomId.value = ''
    joinPassword.value = ''
  }
  catch (e: any) {
    message.error(e?.message || '加入房间失败')
  }
  finally {
    joining.value = false
  }
}

async function handleJoinListRoom(roomId: string, hasPassword: boolean) {
  if (hasPassword) {
    joinRoomId.value = roomId
    message.info('该房间需要密码，请在下方输入后加入')
    return
  }
  joining.value = true
  try {
    await store.joinRoom(roomId)
    message.success('已加入房间')
  }
  catch (e: any) {
    message.error(e?.message || '加入房间失败')
  }
  finally {
    joining.value = false
  }
}

function handleLeaveRoom() {
  store.leaveRoom()
  message.info('已离开房间')
}

async function handleRefreshRooms() {
  await store.getRoomList()
}

async function handleSendChat() {
  const text = chatText.value.trim()
  if (!text) return
  store.sendChat(text)
  chatText.value = ''
}

function handleCopyRoomId() {
  if (!store.currentRoom) return
  const text = `${store.currentRoom.id}`
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).then(() => message.success('房间号已复制'))
  }
  else {
    message.info(`房间号：${text}`)
  }
}

// 聊天自动滚动到底部
watch(() => store.chatMessages.length, async () => {
  await nextTick()
  if (chatListEl.value) chatListEl.value.scrollTop = chatListEl.value.scrollHeight
})

function formatTime(ts: number): string {
  const d = new Date(ts)
  const h = d.getHours().toString().padStart(2, '0')
  const m = d.getMinutes().toString().padStart(2, '0')
  return `${h}:${m}`
}
</script>

<template>
  <div class="watch-room-page">
    <div class="page-header">
      <div class="page-header-copy">
        <h1 class="page-title font-display">观影室</h1>
        <span class="page-sep">/</span>
        <span class="page-desc">创建房间邀请好友一起看片 / 看直播，支持点播与直播同步 + 聊天</span>
      </div>
      <div class="status-badge" :class="store.connected ? 'connected' : ''">
        <span class="status-dot" />
        {{ store.connected ? '已连接' : '未连接' }}
      </div>
    </div>

    <!-- 服务器设置 -->
    <section class="card">
      <div class="card-title">服务器</div>

      <div class="form-row">
        <label class="form-label">服务器类型</label>
        <div class="seg">
          <button
            class="seg-item"
            :class="{ active: store.serverType === 'embedded' }"
            @click="store.serverType = 'embedded'"
          >内嵌服务器</button>
          <button
            class="seg-item"
            :class="{ active: store.serverType === 'external' }"
            @click="store.serverType = 'external'"
          >外部服务器</button>
        </div>
      </div>

      <!-- 内嵌 -->
      <template v-if="store.serverType === 'embedded'">
        <div class="form-row">
          <label class="form-label">端口</label>
          <n-input-number
            v-model:value="store.embeddedPort"
            :min="1"
            :max="65535"
            class="port-input"
          />
          <label class="form-label inline">局域网可加入</label>
          <n-switch v-model:value="store.embeddedLan" />
        </div>

        <div class="form-row">
          <label class="form-label">状态</label>
          <div class="server-status">
            <template v-if="store.serverInfo?.running">
              <span class="ok">● 运行中</span>
              <span class="mono">{{ store.serverInfo.url }}</span>
              <span v-if="store.serverInfo.lanUrls.length" class="mono muted">
                局域网：{{ store.serverInfo.lanUrls.join(' / ') }}
              </span>
            </template>
            <span v-else class="muted">未启动</span>
          </div>
          <n-button
            v-if="store.serverInfo?.running"
            size="small"
            @click="handleStopServer"
          >停止服务器</n-button>
          <n-button v-else size="small" type="primary" @click="handleStartServer">启动并连接</n-button>
        </div>
      </template>

      <!-- 外部 -->
      <template v-else>
        <div class="form-row">
          <label class="form-label">服务器地址</label>
          <n-input v-model:value="store.externalServerUrl" placeholder="http://192.168.1.100:3001" class="flex-1" />
        </div>
        <div class="form-row">
          <label class="form-label">Auth Key</label>
          <n-input v-model:value="store.externalServerAuth" placeholder="服务器 AUTH_KEY" class="flex-1" />
        </div>
      </template>

      <div class="form-row">
        <label class="form-label">昵称</label>
        <n-input v-model:value="store.userName" placeholder="房间内显示的名字" class="flex-1" />
      </div>

      <div class="form-row actions">
        <n-button
          v-if="!store.connected"
          type="primary"
          :loading="store.connecting"
          @click="handleConnect"
        >连接</n-button>
        <n-button v-else type="error" @click="handleDisconnect">断开</n-button>
        <span v-if="store.lastError" class="error-text">{{ store.lastError }}</span>
      </div>
    </section>

    <!-- 房间操作 -->
    <section v-if="store.connected" class="card">
      <div class="card-title">房间</div>

      <!-- 创建 / 加入 -->
      <div class="room-forms">
        <div class="room-form">
          <div class="room-form-title">创建房间</div>
          <n-input v-model:value="roomName" placeholder="房间名称" class="field" />
          <n-input v-model:value="roomPassword" placeholder="密码（可选）" type="password" show-password-on="click" class="field" />
          <label class="public-line">
            <n-switch v-model:value="roomPublic" size="small" />
            <span>公开（出现在房间列表）</span>
          </label>
          <n-button type="primary" :loading="creating" @click="handleCreateRoom">创建</n-button>
        </div>

        <div class="room-form">
          <div class="room-form-title">加入房间</div>
          <n-input v-model:value="joinRoomId" placeholder="6 位房间号" class="field" />
          <n-input v-model:value="joinPassword" placeholder="密码（可选）" type="password" show-password-on="click" class="field" />
          <n-button type="primary" :loading="joining" @click="handleJoinRoom">加入</n-button>
        </div>
      </div>

      <!-- 公开房间列表 -->
      <div class="room-list-head">
        <span class="room-list-title">公开房间</span>
        <n-button size="tiny" quaternary @click="handleRefreshRooms">刷新</n-button>
      </div>
      <div v-if="store.roomList.length" class="room-list">
        <div v-for="room in store.roomList" :key="room.id" class="room-item">
          <div class="room-item-info">
            <span class="room-item-name">{{ room.name }}</span>
            <span class="room-item-meta">{{ room.memberCount }} 人 · {{ room.id }}</span>
            <span v-if="room.password" class="lock-badge"><n-icon :component="LockClosedOutline" size="12" /></span>
          </div>
          <n-button size="small" :loading="joining" @click="handleJoinListRoom(room.id, !!room.password)">加入</n-button>
        </div>
      </div>
      <div v-else class="room-empty">暂无公开房间</div>
    </section>

    <!-- 房间内 -->
    <section v-if="store.isInRoom" class="card in-room">
      <div class="card-title">
        当前房间：{{ store.currentRoom?.name }}
        <span class="room-id mono">#{{ store.currentRoom?.id }}</span>
        <span v-if="store.isOwner" class="owner-badge">房主</span>
        <span class="room-hint">播放页 / 直播页将自动与房间同步</span>
      </div>

      <div class="in-room-body">
        <div class="members-col">
          <div class="sub-title">成员（{{ store.members.length }}）</div>
          <div v-for="m in store.members" :key="m.id" class="member-item">
            <span class="member-dot" />
            <span class="member-name">{{ m.name }}</span>
            <span v-if="m.isOwner" class="owner-badge small">房主</span>
          </div>
          <div v-if="!store.members.length" class="room-empty">暂无成员</div>
        </div>

        <div class="chat-col">
          <div class="sub-title">聊天</div>
          <div ref="chatListEl" class="chat-list">
            <div v-for="msg in store.chatMessages" :key="msg.id" class="chat-item">
              <span class="chat-name">{{ msg.userName }}</span>
              <span class="chat-content">{{ msg.content }}</span>
              <span class="chat-time">{{ formatTime(msg.timestamp) }}</span>
            </div>
            <div v-if="!store.chatMessages.length" class="room-empty">说点什么吧～</div>
          </div>
          <div class="chat-input">
            <n-input
              v-model:value="chatText"
              placeholder="发消息…"
              @keyup.enter="handleSendChat"
            />
            <n-button type="primary" @click="handleSendChat">发送</n-button>
          </div>
        </div>
      </div>

      <div class="in-room-actions">
        <n-button v-if="store.isOwner" size="small" @click="store.clearRoomState()">清除同步状态</n-button>
        <n-button size="small" @click="handleCopyRoomId">复制房间号</n-button>
        <n-button size="small" type="error" @click="handleLeaveRoom">离开房间</n-button>
      </div>
    </section>

    <!-- 未连接提示 -->
    <section v-if="!store.connected" class="card empty-tip">
      连接服务器后即可创建 / 加入房间。选择「内嵌服务器」可在本机直接开启一个观影室服务，
      「外部服务器」适合连接部署在局域网 / 公网上的独立 watch-room-server。
    </section>
  </div>
</template>

<style scoped>
.watch-room-page {
  padding: 24px 28px 40px;
  max-width: 1080px;
  margin: 0 auto;
}

.page-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 20px;
}
.page-header-copy {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
}
.page-title { font-size: 18px; font-weight: 700; color: var(--text-primary); margin: 0; flex-shrink: 0; }
.page-sep { color: var(--text-muted); flex-shrink: 0; }
.page-desc {
  font-size: 13px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.status-badge {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 6px 14px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 600;
}
.status-badge.connected { color: var(--accent); border-color: var(--accent); }
.status-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--text-muted);
}
.status-badge.connected .status-dot {
  background: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-bg);
  animation: pulse 1.6s ease-in-out infinite;
}
@keyframes pulse { 50% { opacity: 0.45; } }

.card {
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  padding: 18px 20px;
  margin-bottom: 16px;
  box-shadow: var(--shadow-sm);
}
.card-title {
  font-size: 15px;
  font-weight: 700;
  color: var(--text-primary);
  margin-bottom: 14px;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.form-row {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 12px;
  flex-wrap: wrap;
}
.form-label { font-size: 13px; color: var(--text-secondary); min-width: 72px; }
.form-label.inline { min-width: auto; }
.flex-1 { flex: 1; min-width: 240px; }
.port-input { width: 120px; }

.seg {
  display: inline-flex;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  overflow: hidden;
}
.seg-item {
  padding: 6px 16px;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  font-size: 13px;
  cursor: pointer;
  transition: all 0.15s;
}
.seg-item.active {
  background: var(--accent-bg);
  color: var(--accent);
  font-weight: 600;
}

.server-status {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1;
  min-width: 220px;
}
.ok { color: var(--accent); font-weight: 600; font-size: 13px; }
.mono { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; color: var(--text-secondary); }
.muted { color: var(--text-muted); }
.error-text { color: var(--danger); font-size: 12px; }

.actions { margin-top: 4px; }

.room-forms {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
  margin-bottom: 18px;
}
.room-form {
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.room-form-title { font-size: 13px; font-weight: 600; color: var(--text-primary); }
.field { width: 100%; }
.public-line { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--text-secondary); }

.room-list-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}
.room-list-title { font-size: 13px; font-weight: 600; color: var(--text-primary); }
.room-list { display: flex; flex-direction: column; gap: 8px; }
.room-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-card, var(--bg-surface));
}
.room-item-info { display: flex; align-items: center; gap: 10px; min-width: 0; }
.room-item-name { font-size: 13px; font-weight: 600; color: var(--text-primary); }
.room-item-meta { font-size: 12px; color: var(--text-muted); }
.lock-badge { font-size: 12px; }
.room-empty { font-size: 12px; color: var(--text-muted); padding: 12px 0; }

.room-id { font-size: 12px; color: var(--accent); background: var(--accent-bg); padding: 2px 8px; border-radius: 999px; }
.owner-badge {
  font-size: 11px;
  color: var(--owner-fg);
  background: var(--owner-bg);
  box-shadow: inset 0 1px 0 color-mix(in oklab, #fff 22%, transparent);
  padding: 2px 8px;
  border-radius: 999px;
  font-weight: 600;
}
.owner-badge.small { font-size: 10px; padding: 1px 6px; }
.room-hint { font-size: 12px; color: var(--text-muted); font-weight: 400; }

.in-room-body {
  display: grid;
  grid-template-columns: 220px 1fr;
  gap: 16px;
}
.sub-title { font-size: 13px; font-weight: 600; color: var(--text-primary); margin-bottom: 10px; }
.members-col { border-right: 1px solid var(--border); padding-right: 16px; }
.member-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 0;
}
.member-dot {
  width: 7px; height: 7px; border-radius: 50%;
  background: var(--member-bg); flex-shrink: 0;
  box-shadow: inset 0 1px 0 color-mix(in oklab, #fff 30%, transparent);
}
.member-name { font-size: 13px; color: var(--text-secondary); }

.chat-col { min-width: 0; }
.chat-list {
  height: 220px;
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 10px 12px;
  margin-bottom: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.chat-item { display: flex; align-items: baseline; gap: 8px; }
.chat-name { font-size: 12px; font-weight: 600; color: var(--accent); flex-shrink: 0; }
.chat-content { font-size: 13px; color: var(--text-primary); word-break: break-word; }
.chat-time { font-size: 11px; color: var(--text-muted); margin-left: auto; flex-shrink: 0; }
.chat-input { display: flex; gap: 10px; }

.in-room-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid var(--border);
}

.empty-tip {
  font-size: 13px;
  color: var(--text-secondary);
  line-height: 1.7;
}

@media (max-width: 860px) {
  .room-forms { grid-template-columns: 1fr; }
  .in-room-body { grid-template-columns: 1fr; }
  .members-col { border-right: none; border-bottom: 1px solid var(--border); padding-right: 0; padding-bottom: 12px; }
}
</style>