// packages/shared/src/ai/store.ts
// AI 助手配置 store（跨 mobile / desktop 共享，持久化）：服务商/模型/Key + 历史会话 + 常用模型。

import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { AI_PRESETS, DEFAULT_PRESET } from './presets'
import type { AiChatMessage, AiConfig, AiModelOption, AiSession } from './types'

/** 最多保留的会话数（防止 localStorage 膨胀） */
export const MAX_SESSIONS = 30
/** 单会话最多保留的消息数 */
export const MAX_MESSAGES_PER_SESSION = 80
/** 常用模型最多数量 */
export const MAX_CUSTOM_MODELS = 20

function genId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export const useAiStore = defineStore(
  'ai',
  () => {
    /** 当前选中的预设 id（手动改过 baseURL/model 后仅作参考） */
    const presetId = ref<string>(DEFAULT_PRESET.id)
    const baseURL = ref<string>(DEFAULT_PRESET.baseURL)
    const model = ref<string>(DEFAULT_PRESET.model)
    const apiKey = ref<string>('')

    /** 历史会话（倒序，最新在前） */
    const sessions = ref<AiSession[]>([])
    const currentSessionId = ref<string | null>(null)

    /** 常用模型（聊天页快速切换，仅切 model 不切 baseURL） */
    const customModels = ref<string[]>([])

    const preset = computed(
      () => AI_PRESETS.find(p => p.id === presetId.value) ?? null,
    )
    const config = computed<AiConfig>(() => ({
      baseURL: baseURL.value,
      model: model.value,
      apiKey: apiKey.value,
    }))
    /** 已配置服务地址 + 模型即可用（本地 Ollama 无需 Key） */
    const isConfigured = computed(
      () => Boolean(baseURL.value.trim()) && Boolean(model.value.trim()),
    )

    const currentSession = computed(
      () => sessions.value.find(s => s.id === currentSessionId.value) ?? null,
    )
    const currentMessages = computed<AiChatMessage[]>(
      () => currentSession.value?.messages ?? [],
    )

    /** 模型选择器选项：预设模型（含服务商）+ 常用模型 + 当前配置模型（去重） */
    const modelOptions = computed<AiModelOption[]>(() => {
      const seen = new Set<string>()
      const list: AiModelOption[] = []
      for (const p of AI_PRESETS) {
        if (seen.has(p.model)) continue
        seen.add(p.model)
        list.push({ id: `preset:${p.id}`, label: p.name, model: p.model, presetId: p.id })
      }
      for (const m of customModels.value) {
        if (seen.has(m)) continue
        seen.add(m)
        list.push({ id: `custom:${m}`, label: '自定义', model: m })
      }
      const current = model.value.trim()
      if (current && !seen.has(current)) {
        seen.add(current)
        list.push({ id: 'current', label: '当前配置', model: current })
      }
      return list
    })

    function applyPreset(id: string) {
      const p = AI_PRESETS.find(x => x.id === id)
      if (!p) return
      presetId.value = id
      baseURL.value = p.baseURL
      model.value = p.model
    }

    function setConfig(cfg: Partial<AiConfig>) {
      if (cfg.baseURL !== undefined) baseURL.value = cfg.baseURL.trim()
      if (cfg.model !== undefined) model.value = cfg.model.trim()
      if (cfg.apiKey !== undefined) apiKey.value = cfg.apiKey.trim()
    }

    /** 选中模型选项：预设 → applyPreset（切服务商 + 模型）；自定义/当前 → 仅切 model */
    function selectModelOption(opt: AiModelOption) {
      if (opt.presetId) applyPreset(opt.presetId)
      else if (opt.model) setConfig({ model: opt.model })
    }

    // ---------- 历史会话 ----------

    function ensureSession(): AiSession {
      return currentSession.value ?? createSession()
    }

    function createSession(title?: string): AiSession {
      const now = Date.now()
      const session: AiSession = {
        id: genId(),
        title: title?.trim() || '新对话',
        createdAt: now,
        updatedAt: now,
        model: model.value.trim(),
        messages: [],
      }
      sessions.value.unshift(session)
      if (sessions.value.length > MAX_SESSIONS) {
        sessions.value = sessions.value.slice(0, MAX_SESSIONS)
      }
      currentSessionId.value = session.id
      return session
    }

    function switchSession(id: string) {
      if (sessions.value.some(s => s.id === id)) currentSessionId.value = id
    }

    function renameSession(id: string, title: string) {
      const session = sessions.value.find(s => s.id === id)
      if (!session) return
      session.title = title.trim().slice(0, 50) || '新对话'
      session.updatedAt = Date.now()
    }

    function deleteSession(id: string) {
      const index = sessions.value.findIndex(s => s.id === id)
      if (index < 0) return
      sessions.value.splice(index, 1)
      if (currentSessionId.value === id) {
        currentSessionId.value = sessions.value[0]?.id ?? null
      }
    }

    function clearSessions() {
      sessions.value = []
      currentSessionId.value = null
    }

    /** 追加消息到当前会话；首条用户消息自动作为会话标题 */
    function pushMessage(message: AiChatMessage) {
      const session = ensureSession()
      session.messages.push(message)
      if (session.messages.length === 1 && message.role === 'user') {
        session.title = message.content.trim().slice(0, 30) || '新对话'
      }
      if (session.messages.length > MAX_MESSAGES_PER_SESSION) {
        session.messages = session.messages.slice(-MAX_MESSAGES_PER_SESSION)
      }
      session.updatedAt = Date.now()
    }

    /** 更新指定会话的最后一条消息内容（流式输出用；sessionId 防切会话后写错目标） */
    function setLastMessageContent(sessionId: string, content: string) {
      const session = sessions.value.find(s => s.id === sessionId)
      if (!session) return
      const last = session.messages[session.messages.length - 1]
      if (!last) return
      last.content = content
      session.updatedAt = Date.now()
    }

    // ---------- 常用模型 ----------

    function addCustomModel(m: string) {
      const value = m.trim()
      if (!value) return
      if (!customModels.value.includes(value)) {
        customModels.value.push(value)
        if (customModels.value.length > MAX_CUSTOM_MODELS) {
          customModels.value = customModels.value.slice(-MAX_CUSTOM_MODELS)
        }
      }
    }

    function removeCustomModel(m: string) {
      customModels.value = customModels.value.filter(x => x !== m)
    }

    return {
      presetId,
      baseURL,
      model,
      apiKey,
      sessions,
      currentSessionId,
      customModels,
      preset,
      config,
      isConfigured,
      currentSession,
      currentMessages,
      modelOptions,
      applyPreset,
      setConfig,
      selectModelOption,
      createSession,
      switchSession,
      renameSession,
      deleteSession,
      clearSessions,
      pushMessage,
      setLastMessageContent,
      addCustomModel,
      removeCustomModel,
    }
  },
  {
    persist: true,
  },
)
