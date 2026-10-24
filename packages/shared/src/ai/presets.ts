// packages/shared/src/ai/presets.ts
// AI 服务商预设。默认 OpenCode Go（用户套餐，DeepSeek V4 Flash），其余为 OpenAI 兼容备选。
// baseURL 均为 OpenAI 兼容根地址，client 统一追加 /chat/completions。

import type { AiPreset } from './types'

export const AI_PRESETS: AiPreset[] = [
  {
    id: 'opencode-go',
    name: 'OpenCode Go',
    baseURL: 'https://opencode.ai/zen/go/v1',
    model: 'deepseek-v4-flash',
    keyUrl: 'https://opencode.ai/auth',
    note: '套餐内计费，DeepSeek V4 Flash',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek 官方',
    baseURL: 'https://api.deepseek.com/v1',
    model: 'deepseek-v4-flash',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    note: '官方 API，按量计费',
  },
  {
    id: 'kimi',
    name: 'Kimi (Moonshot)',
    baseURL: 'https://api.moonshot.cn/v1',
    model: 'moonshot-v1-8k',
    keyUrl: 'https://platform.moonshot.cn/console/api-keys',
  },
  {
    id: 'qwen',
    name: '通义千问',
    baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
    keyUrl: 'https://bailian.console.aliyun.com/?apiKey=1',
  },
  {
    id: 'glm',
    name: '智谱 GLM',
    baseURL: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4.7-flash',
    keyUrl: 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys',
    note: 'glm-4.7-flash / 视觉 glm-4.6v-flash 均免费',
  },
  {
    id: 'ollama',
    name: 'Ollama 本地',
    baseURL: 'http://localhost:11434/v1',
    model: 'qwen2.5:7b',
    note: '本地模型，无需 Key',
  },
]

export const DEFAULT_PRESET: AiPreset = AI_PRESETS[0]
