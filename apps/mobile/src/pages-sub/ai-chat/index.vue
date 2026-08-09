<script setup lang="ts">
import { AiError, chatCompletionStream, useAiStore } from '@zplayer/shared/ai'
import type { AiChatMessage, AiModelOption } from '@zplayer/shared/ai'

definePage({
  layout: 'default',
  style: { navigationBarTitleText: 'AI 助手', navigationStyle: 'custom' },
})

const aiStore = useAiStore()
const { statusBarHeight } = useStatusBar()

const input = ref('')
const sending = ref(false)
const stopController = ref<AbortController | null>(null)
const scrollInto = ref('')
const showHistory = ref(false)
const showModels = ref(false)
const editingSession = ref<string | null>(null)
const showSessionActions = ref(false)
const renameVisible = ref(false)
const renameInput = ref('')
const renamingId = ref<string | null>(null)

const SUGGESTIONS = ['用一句话介绍这个应用', '帮我推荐几部高分电影', '解释什么是 m3u8']

const currentMessages = computed(() => aiStore.currentMessages)

function formatTime(ts: number) {
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function onBack() {
  if (sending.value) stopController.value?.abort()
  uni.navigateBack()
}

function goToConfig() {
  uni.navigateTo({ url: '/pages-sub/ai-config/index' })
}

function scrollToBottom() {
  nextTick(() => {
    const list = currentMessages.value
    if (list.length > 0) scrollInto.value = `msg-${list.length - 1}`
  })
}

async function onSend() {
  const text = input.value.trim()
  if (!text || sending.value) return

  if (!aiStore.isConfigured) {
    uni.showToast({ title: '请先在 AI 配置中填写服务地址', icon: 'none' })
    return
  }

  aiStore.pushMessage({ role: 'user', content: text })
  // 快照请求消息（含历史 + 刚发的用户消息），随后追加 assistant 占位
  const requestMessages: AiChatMessage[] = currentMessages.value.map(m => ({ ...m }))
  const sessionId = aiStore.currentSessionId!
  aiStore.pushMessage({ role: 'assistant', content: '' })

  input.value = ''
  sending.value = true
  const controller = new AbortController()
  stopController.value = controller
  scrollToBottom()

  let acc = ''
  try {
    const result = await chatCompletionStream(aiStore.config, requestMessages, {
      temperature: 0.7,
      timeout: 120000,
      signal: controller.signal,
      onDelta: (delta) => {
        acc += delta
        aiStore.setLastMessageContent(sessionId, acc)
        scrollToBottom()
      },
    })
    aiStore.setLastMessageContent(sessionId, result.content || acc)
  }
  catch (err) {
    const cancelled = controller.signal.aborted
    if (cancelled) {
      aiStore.setLastMessageContent(sessionId, acc || '已停止生成')
    }
    else {
      const message = err instanceof AiError ? err.message : (err instanceof Error ? err.message : '请求失败')
      aiStore.setLastMessageContent(sessionId, `请求失败：${message}`)
      uni.showToast({ title: 'AI 请求失败', icon: 'none' })
    }
  }
  finally {
    sending.value = false
    stopController.value = null
    scrollToBottom()
  }
}

function onStop() {
  stopController.value?.abort()
}

function onSuggestion(text: string) {
  input.value = text
}

// ---------- 历史会话 ----------

function onNewSession() {
  if (sending.value) stopController.value?.abort()
  aiStore.createSession()
  showHistory.value = false
  scrollToBottom()
}

function onSwitchSession(id: string) {
  if (id === aiStore.currentSessionId) {
    showHistory.value = false
    return
  }
  if (sending.value) {
    uni.showToast({ title: '正在生成，请先停止', icon: 'none' })
    return
  }
  aiStore.switchSession(id)
  showHistory.value = false
  scrollToBottom()
}

function onDeleteSession(id: string) {
  const session = aiStore.sessions.find(s => s.id === id)
  if (!session) return
  uni.showModal({
    title: '删除会话',
    content: `确定删除「${session.title}」吗？`,
    confirmText: '删除',
    confirmColor: '#ef4444',
    success: (res) => {
      if (res.confirm) {
        aiStore.deleteSession(id)
        editingSession.value = null
        showSessionActions.value = false
        scrollToBottom()
      }
    },
  })
}

function onClearSessions() {
  if (aiStore.sessions.length === 0) return
  uni.showModal({
    title: '清空历史',
    content: '确定清空全部会话吗？此操作不可恢复。',
    confirmText: '清空',
    confirmColor: '#ef4444',
    success: (res) => {
      if (res.confirm) {
        aiStore.clearSessions()
        editingSession.value = null
        scrollToBottom()
      }
    },
  })
}

function openRename(id: string) {
  const session = aiStore.sessions.find(s => s.id === id)
  if (!session) return
  renamingId.value = id
  renameInput.value = session.title
  renameVisible.value = true
}

function confirmRename() {
  if (renamingId.value) {
    aiStore.renameSession(renamingId.value, renameInput.value)
  }
  renameVisible.value = false
  renamingId.value = null
  editingSession.value = null
  showSessionActions.value = false
}

// ---------- 模型切换 ----------

function onSelectModel(opt: AiModelOption) {
  aiStore.selectModelOption(opt)
  showModels.value = false
  uni.showToast({ title: `已切换到 ${opt.model}`, icon: 'none' })
}

function activeModelId(): string {
  const current = aiStore.model.trim()
  const opt = aiStore.modelOptions.find(o => o.model === current)
  return opt ? opt.id : 'current'
}

onUnload(() => {
  stopController.value?.abort()
})
</script>

<template>
  <view class="page" :style="{ paddingTop: `${statusBarHeight}px` }">
    <view class="nav-bar">
      <view class="back-btn" @tap="onBack">
        <wd-icon name="arrow-left" size="22px" color="var(--zy-text)" />
      </view>
      <text class="nav-title">{{ aiStore.currentSession?.title || 'AI 助手' }}</text>
      <view class="nav-actions">
        <view class="nav-btn" @tap="showHistory = true">
          <wd-icon name="history" size="20px" color="var(--zy-text)" />
        </view>
        <view class="nav-btn" @tap="goToConfig">
          <wd-icon name="setting" size="20px" color="var(--zy-text)" />
        </view>
      </view>
    </view>

    <view class="model-bar">
      <scroll-view scroll-x class="model-scroll" :show-scrollbar="false">
        <view
          v-for="opt in aiStore.modelOptions"
          :key="opt.id"
          class="model-chip"
          :class="{ active: activeModelId() === opt.id }"
          @tap="onSelectModel(opt)"
        >
          <text class="model-chip-text">{{ opt.label }} · {{ opt.model }}</text>
        </view>
        <view class="model-chip model-chip-more" @tap="showModels = true">
          <text class="model-chip-text">更多</text>
        </view>
      </scroll-view>
    </view>

    <scroll-view
      class="chat-body"
      scroll-y
      :scroll-into-view="scrollInto"
      :scroll-with-animation="true"
    >
      <view v-if="currentMessages.length === 0" class="empty">
        <text class="empty-title">智能助手</text>
        <text class="empty-sub">{{ aiStore.preset?.name || 'AI' }} · {{ aiStore.model }}</text>
        <text v-if="!aiStore.isConfigured" class="empty-tip">尚未配置，请点击右上角设置</text>
        <view class="suggestions">
          <view
            v-for="s in SUGGESTIONS"
            :key="s"
            class="suggestion"
            @tap="onSuggestion(s)"
          >
            <text class="suggestion-text">{{ s }}</text>
          </view>
        </view>
      </view>

      <view
        v-for="(msg, index) in currentMessages"
        :id="`msg-${index}`"
        :key="`${aiStore.currentSessionId}-${index}`"
        class="msg-row"
        :class="msg.role === 'user' ? 'msg-user' : 'msg-assistant'"
      >
        <view class="bubble" :class="{ 'bubble-user': msg.role === 'user' }">
          <text v-if="msg.role === 'assistant' && !msg.content && sending && index === currentMessages.length - 1" class="bubble-text typing">思考中…</text>
          <text v-else class="bubble-text">{{ msg.content }}</text>
        </view>
      </view>
      <view class="chat-bottom-space" />
    </scroll-view>

    <view class="input-bar">
      <textarea
        v-model="input"
        class="input-area"
        placeholder="输入问题，Enter 换行，点击发送"
        placeholder-class="input-placeholder"
        :maxlength="-1"
        auto-height
        :disabled="sending"
      />
      <view
        class="send-btn"
        :class="{ disabled: sending ? false : !input.trim() }"
        @tap="sending ? onStop() : onSend()"
      >
        <text class="send-text">{{ sending ? '停止' : '发送' }}</text>
      </view>
    </view>

    <!-- 历史会话抽屉 -->
    <wd-popup
      v-model="showHistory"
      position="right"
      :style="{ width: '560rpx', height: '100%' }"
      custom-style="border-radius: 0;"
    >
      <view class="drawer" :style="{ paddingTop: `${statusBarHeight}px` }">
        <view class="drawer-header">
          <text class="drawer-title">历史会话</text>
          <view class="drawer-actions">
            <view class="drawer-btn" @tap="onNewSession">
              <wd-icon name="add" size="18px" color="var(--zy-accent)" />
              <text class="drawer-btn-text">新建</text>
            </view>
            <view v-if="aiStore.sessions.length > 0" class="drawer-btn" @tap="onClearSessions">
              <wd-icon name="delete" size="18px" color="var(--zy-text-dim)" />
            </view>
            <view class="drawer-close" @tap="showHistory = false">
              <wd-icon name="close" size="20px" color="var(--zy-text-dim)" />
            </view>
          </view>
        </view>

        <scroll-view scroll-y class="drawer-body">
          <view v-if="aiStore.sessions.length === 0" class="drawer-empty">
            <text class="drawer-empty-text">暂无历史会话</text>
          </view>
          <view
            v-for="session in aiStore.sessions"
            :key="session.id"
            class="drawer-session"
            :class="{ active: session.id === aiStore.currentSessionId }"
            @tap="onSwitchSession(session.id)"
          >
            <view class="drawer-session-info">
              <text class="drawer-session-title">{{ session.title }}</text>
              <text class="drawer-session-meta">
                {{ session.model || '未知模型' }} · {{ session.messages.length }} 条 · {{ formatTime(session.updatedAt) }}
              </text>
            </view>
            <view class="drawer-session-more" @tap.stop="editingSession = session.id; showSessionActions = true">
              <wd-icon name="more" size="20px" color="var(--zy-text-dim)" />
            </view>
          </view>
        </scroll-view>
      </view>
    </wd-popup>

    <!-- 会话操作（重命名 / 删除） -->
    <wd-popup v-model="showSessionActions" position="bottom" custom-style="border-radius: 24rpx 24rpx 0 0;">
      <view class="action-sheet">
        <view
          v-for="session in aiStore.sessions.filter(s => s.id === editingSession)"
          :key="session.id"
          class="action-sheet-title"
        >
          <text class="action-title-text">{{ session.title }}</text>
        </view>
        <view class="action-item" @tap="editingSession ? openRename(editingSession) : undefined">
          <wd-icon name="edit" size="20px" color="var(--zy-text)" />
          <text class="action-item-text">重命名</text>
        </view>
        <view class="action-item action-danger" @tap="editingSession ? onDeleteSession(editingSession) : undefined">
          <wd-icon name="delete" size="20px" color="#ef4444" />
          <text class="action-item-text action-danger-text">删除会话</text>
        </view>
        <view class="action-item" @tap="showSessionActions = false">
          <text class="action-item-text">取消</text>
        </view>
      </view>
    </wd-popup>

    <!-- 重命名弹窗 -->
    <wd-popup v-model="renameVisible" position="bottom" custom-style="border-radius: 24rpx 24rpx 0 0;">
      <view class="rename-popup">
        <text class="rename-title">重命名会话</text>
        <wd-input v-model="renameInput" placeholder="输入新标题" custom-class="rename-input" />
        <view class="rename-actions">
          <wd-button plain @click="renameVisible = false">取消</wd-button>
          <wd-button type="primary" @click="confirmRename">确定</wd-button>
        </view>
      </view>
    </wd-popup>

    <!-- 模型列表弹窗 -->
    <wd-popup v-model="showModels" position="bottom" custom-style="border-radius: 24rpx 24rpx 0 0;">
      <view class="model-popup">
        <view class="model-popup-header">
          <text class="model-popup-title">选择模型</text>
          <view class="drawer-close" @tap="showModels = false">
            <wd-icon name="close" size="20px" color="var(--zy-text-dim)" />
          </view>
        </view>
        <scroll-view scroll-y class="model-popup-list">
          <view
            v-for="opt in aiStore.modelOptions"
            :key="opt.id"
            class="model-popup-item"
            :class="{ active: activeModelId() === opt.id }"
            @tap="onSelectModel(opt)"
          >
            <view class="model-popup-info">
              <text class="model-popup-label">{{ opt.label }}</text>
              <text class="model-popup-model">{{ opt.model }}</text>
            </view>
            <wd-icon v-if="activeModelId() === opt.id" name="check" size="18px" color="var(--zy-accent)" />
          </view>
          <view class="model-popup-item" @tap="goToConfig">
            <view class="model-popup-info">
              <text class="model-popup-label">管理模型</text>
              <text class="model-popup-model">在配置页添加常用模型</text>
            </view>
            <wd-icon name="arrow-right" size="18px" color="var(--zy-text-dim)" />
          </view>
        </scroll-view>
      </view>
    </wd-popup>
  </view>
</template>

<style lang="scss" scoped>
.page {
  height: 100vh;
  display: flex;
  flex-direction: column;
  background: var(--zy-bg);
  box-sizing: border-box;
  overflow: hidden;
}
.nav-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12rpx 32rpx 8rpx;
}
.back-btn {
  width: 72rpx;
  height: 72rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}
.nav-title {
  flex: 1;
  text-align: center;
  font-size: 34rpx;
  font-weight: 700;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.nav-actions {
  display: flex;
  align-items: center;
  gap: 8rpx;
}
.nav-btn {
  width: 64rpx;
  height: 64rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}

/* 模型切换条 */
.model-bar {
  padding: 8rpx 32rpx 12rpx;
}
.model-scroll {
  white-space: nowrap;
}
.model-chip {
  display: inline-flex;
  align-items: center;
  padding: 10rpx 24rpx;
  margin-right: 12rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 24rpx;

  &.active {
    background: rgba(var(--wot-color-theme-rgb, 232, 168, 56), 0.12);
    border-color: rgba(var(--wot-color-theme-rgb, 232, 168, 56), 0.3);

    .model-chip-text {
      color: var(--zy-accent);
      font-weight: 600;
    }
  }
}
.model-chip-more {
  border-style: dashed;
}
.model-chip-text {
  font-size: 22rpx;
  color: var(--zy-text-secondary);
  max-width: 320rpx;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chat-body {
  flex: 1;
  padding: 0 32rpx;
  box-sizing: border-box;
}
.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12rpx;
  padding: 100rpx 40rpx 40rpx;
}
.empty-title {
  font-size: 40rpx;
  font-weight: 700;
  color: var(--zy-text);
}
.empty-sub {
  font-size: 24rpx;
  color: var(--zy-text-dim);
}
.empty-tip {
  font-size: 24rpx;
  color: var(--zy-accent);
}
.suggestions {
  display: flex;
  flex-direction: column;
  gap: 16rpx;
  margin-top: 32rpx;
  width: 100%;
}
.suggestion {
  padding: 20rpx 24rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 16rpx;
}
.suggestion-text {
  font-size: 26rpx;
  color: var(--zy-text-secondary);
}
.msg-row {
  display: flex;
  margin: 16rpx 0;
}
.msg-user {
  justify-content: flex-end;
}
.msg-assistant {
  justify-content: flex-start;
}
.bubble {
  max-width: 80%;
  padding: 18rpx 24rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 20rpx;
  border-top-left-radius: 4rpx;
}
.bubble-user {
  background: rgba(var(--wot-color-theme-rgb, 232, 168, 56), 0.12);
  border-color: rgba(var(--wot-color-theme-rgb, 232, 168, 56), 0.25);
  border-top-left-radius: 20rpx;
  border-top-right-radius: 4rpx;
}
.bubble-text {
  font-size: 28rpx;
  line-height: 1.6;
  color: var(--zy-text);
  white-space: pre-wrap;
  word-break: break-word;
}
.typing {
  color: var(--zy-text-dim);
}
.chat-bottom-space {
  height: 24rpx;
}
.input-bar {
  display: flex;
  align-items: flex-end;
  gap: 16rpx;
  padding: 16rpx 32rpx;
  padding-bottom: calc(16rpx + env(safe-area-inset-bottom));
  background: var(--zy-bg-card);
  border-top: 1rpx solid var(--zy-border);
}
.input-area {
  flex: 1;
  min-height: 72rpx;
  max-height: 200rpx;
  padding: 16rpx 20rpx;
  background: var(--zy-bg);
  border-radius: 16rpx;
  font-size: 28rpx;
  color: var(--zy-text);
  box-sizing: border-box;
}
.input-placeholder {
  color: var(--zy-text-dim);
}
.send-btn {
  flex-shrink: 0;
  padding: 16rpx 28rpx;
  background: var(--zy-accent);
  border-radius: 16rpx;
  opacity: 1;
  transition: opacity 0.2s;

  &.disabled {
    opacity: 0.4;
  }
}
.send-text {
  font-size: 28rpx;
  font-weight: 600;
  color: #fff;
}

/* 抽屉 */
.drawer {
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--zy-bg);
  box-sizing: border-box;
}
.drawer-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 20rpx 32rpx;
  border-bottom: 1rpx solid var(--zy-border);
}
.drawer-title {
  font-size: 30rpx;
  font-weight: 700;
  color: var(--zy-text);
}
.drawer-actions {
  display: flex;
  align-items: center;
  gap: 20rpx;
}
.drawer-btn {
  display: flex;
  align-items: center;
  gap: 6rpx;
  padding: 8rpx 16rpx;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
  border-radius: 24rpx;
}
.drawer-btn-text {
  font-size: 22rpx;
  color: var(--zy-accent);
}
.drawer-close {
  width: 56rpx;
  height: 56rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}
.drawer-body {
  flex: 1;
}
.drawer-empty {
  padding: 120rpx 0;
  text-align: center;
}
.drawer-empty-text {
  font-size: 26rpx;
  color: var(--zy-text-dim);
}
.drawer-session {
  display: flex;
  align-items: center;
  gap: 12rpx;
  padding: 24rpx 32rpx;
  border-bottom: 1rpx solid var(--zy-border);

  &.active {
    background: rgba(var(--wot-color-theme-rgb, 232, 168, 56), 0.06);

    .drawer-session-title {
      color: var(--zy-accent);
      font-weight: 600;
    }
  }
}
.drawer-session-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6rpx;
}
.drawer-session-title {
  font-size: 28rpx;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.drawer-session-meta {
  font-size: 20rpx;
  color: var(--zy-text-dim);
}
.drawer-session-more {
  flex-shrink: 0;
  width: 56rpx;
  height: 56rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}

/* 操作面板 */
.action-sheet {
  padding: 16rpx 32rpx calc(16rpx + env(safe-area-inset-bottom));
  background: var(--zy-bg-card);
}
.action-sheet-title {
  padding: 16rpx 8rpx 24rpx;
  border-bottom: 1rpx solid var(--zy-border);
}
.action-title-text {
  font-size: 26rpx;
  font-weight: 600;
  color: var(--zy-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.action-item {
  display: flex;
  align-items: center;
  gap: 16rpx;
  padding: 28rpx 8rpx;
  border-bottom: 1rpx solid var(--zy-border);

  &:last-child {
    border-bottom: none;
    justify-content: center;
  }
}
.action-item-text {
  font-size: 28rpx;
  color: var(--zy-text);
}
.action-danger-text {
  color: #ef4444;
}

/* 重命名 */
.rename-popup {
  padding: 32rpx 32rpx calc(32rpx + env(safe-area-inset-bottom));
  background: var(--zy-bg-card);
  display: flex;
  flex-direction: column;
  gap: 24rpx;
}
.rename-title {
  font-size: 30rpx;
  font-weight: 700;
  color: var(--zy-text);
  text-align: center;
}
.rename-input {
  background: var(--zy-bg);
  border-radius: 16rpx;
  padding: 16rpx 20rpx;
}
.rename-actions {
  display: flex;
  gap: 20rpx;
}
.rename-actions :deep(.wd-button) {
  flex: 1;
}

/* 模型弹窗 */
.model-popup {
  max-height: 70vh;
  display: flex;
  flex-direction: column;
  padding-bottom: calc(16rpx + env(safe-area-inset-bottom));
  background: var(--zy-bg-card);
}
.model-popup-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 20rpx 32rpx;
  border-bottom: 1rpx solid var(--zy-border);
}
.model-popup-title {
  font-size: 30rpx;
  font-weight: 700;
  color: var(--zy-text);
}
.model-popup-list {
  flex: 1;
  max-height: 56vh;
}
.model-popup-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16rpx;
  padding: 24rpx 32rpx;
  border-bottom: 1rpx solid var(--zy-border);

  &.active {
    background: rgba(var(--wot-color-theme-rgb, 232, 168, 56), 0.06);
  }
}
.model-popup-info {
  display: flex;
  flex-direction: column;
  gap: 4rpx;
  min-width: 0;
}
.model-popup-label {
  font-size: 28rpx;
  color: var(--zy-text);
}
.model-popup-model {
  font-size: 22rpx;
  color: var(--zy-text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
