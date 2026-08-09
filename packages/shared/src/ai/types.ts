// packages/shared/src/ai/types.ts
// AI 助手公共类型：OpenAI 兼容 Chat Completions（非流式 + 流式）+ 会话历史。

/** 预设服务商描述 */
export interface AiPreset {
  id: string
  name: string
  /** OpenAI 兼容根地址（client 会追加 /chat/completions） */
  baseURL: string
  /** 默认模型 ID */
  model: string
  /** 获取 API Key 的地址（配置页提示用） */
  keyUrl?: string
  /** 备注 */
  note?: string
}

/** 用户生效的 AI 配置（来自 useAiStore，可手动改） */
export interface AiConfig {
  baseURL: string
  model: string
  apiKey: string
}

export type AiChatRole = 'system' | 'user' | 'assistant'

export interface AiChatMessage {
  role: AiChatRole
  content: string
}

/** 一条历史会话（对话线程） */
export interface AiSession {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  /** 创建会话时使用的模型 ID（展示用） */
  model?: string
  messages: AiChatMessage[]
}

/** 模型选择器选项（预设模型 + 常用模型 + 当前配置） */
export interface AiModelOption {
  id: string
  /** 服务商 / 来源标签，如 “DeepSeek 官方”、“自定义” */
  label: string
  model: string
  /** 命中预设时携带，选中后 applyPreset 切换服务商 + 模型 */
  presetId?: string
}

export interface AiChatOptions {
  temperature?: number
  maxTokens?: number
  /** 请求超时（毫秒），默认 120000 */
  timeout?: number
}

/** 流式对话补全参数 */
export interface AiStreamOptions extends AiChatOptions {
  /** 中断信号（用户点击“停止”时触发） */
  signal?: AbortSignal
  /** 每次收到内容增量时回调（累积由调用方负责） */
  onDelta: (delta: string) => void
}

export interface AiUsage {
  promptTokens?: number
  completionTokens?: number
  totalTokens?: number
}

export interface AiChatResult {
  content: string
  model?: string
  usage?: AiUsage
}
