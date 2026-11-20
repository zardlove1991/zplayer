// apps/desktop/src/components/settings/config-transfer.ts
// 配置下发序列化（原 Settings.vue 内联的 buildConfigTransferPayload / buildTvPairingPayload 抽出，
// 2026-10 桌面壳减重）。纯函数：给定各 section 表单的实时快照，产出 ConfigTransferPayload，
// 序列化结果与原单文件实现字节级等价（逐字段搬运，含 trim / 兜底 / 条件组装的每一处细节）。
import type { ConfigTransferPayload, SyncBackendId } from '@zplayer/shared/sync'
import { DEFAULT_AGGREGATE_FILENAME } from '@/utils/aggregate-plugin'

/** WebDAV 表单快照（sync section 持有；原始输入，trim/兜底在序列化函数内做，与原实现一致） */
export interface WebdavTransferInput {
  url: string
  username: string
  password: string
  syncPassword: string
  remotePath: string
}

/** 聚合插件快照 */
export interface AggregateTransferInput {
  enabled: boolean
  filename: string
}

/** GitHub Gist 表单快照 */
export interface GithubTransferInput {
  token: string
  gistId: string
  syncPassword: string
}

/** AI 表单快照 */
export interface AiTransferInput {
  presetId: string
  baseURL: string
  model: string
  apiKey: string
}

/** sync section 上报给 config-qr 的表单快照（经 Settings.vue 中转，见 SyncSettings emit） */
export interface SyncTransferSnapshot {
  webdav: WebdavTransferInput
  aggregatePlugin: AggregateTransferInput
  github: GithubTransferInput
}

/** 聚合插件抽出后 SyncSettings 上报的核心快照（aggregatePlugin 改由 AggregatePluginSettings 上报） */
export type SyncCoreSnapshot = Omit<SyncTransferSnapshot, 'aggregatePlugin'>

/** 移动端一键导入二维码的完整配置序列化。 */
export function buildConfigTransferPayload(input: {
  webdav: WebdavTransferInput
  aggregatePlugin: AggregateTransferInput
  ai: AiTransferInput
  tmdbApiKey: string
  github: GithubTransferInput
  syncBackend: SyncBackendId
}): ConfigTransferPayload {
  const payload: ConfigTransferPayload = { v: 1 }
  const webdavUrlValue = input.webdav.url.trim().replace(/\/+$/, '')
  if (webdavUrlValue) {
    payload.webdav = {
      url: webdavUrlValue,
      username: input.webdav.username,
      password: input.webdav.password,
      syncPassword: input.webdav.syncPassword,
      remotePath: (input.webdav.remotePath || '/zplayer-sync').replace(/\/+$/, ''),
    }
  }
  payload.aggregatePlugin = {
    enabled: input.aggregatePlugin.enabled,
    filename: input.aggregatePlugin.filename.trim() || DEFAULT_AGGREGATE_FILENAME,
  }
  if (input.ai.baseURL.trim()) {
    payload.ai = {
      presetId: input.ai.presetId,
      baseURL: input.ai.baseURL,
      model: input.ai.model,
      apiKey: input.ai.apiKey,
    }
  }
  if (input.tmdbApiKey.trim()) {
    payload.tmdbApiKey = input.tmdbApiKey
  }
  // GitHub Gist 配置随码下发（token/gistId/同步密码与 webdav.password 同敏感级，密文通道传输），
  // syncBackend 让扫码端镜像切换到桌面端当前后端
  if (input.github.token.trim() && input.github.syncPassword.trim()) {
    payload.github = {
      token: input.github.token.trim(),
      gistId: input.github.gistId.trim(),
      syncPassword: input.github.syncPassword,
    }
  }
  payload.syncBackend = input.syncBackend
  return payload
}

/** TV 配对载荷：只要 WebDAV + 聚合插件（enabled 固定 true，TV 端拉插件用），与原实现一致。 */
export function buildTvPairingPayload(input: {
  webdav: WebdavTransferInput
  aggregateFilename: string
}): ConfigTransferPayload {
  return {
    v: 1,
    webdav: {
      url: input.webdav.url.trim().replace(/\/+$/, ''),
      username: input.webdav.username,
      password: input.webdav.password,
      syncPassword: input.webdav.syncPassword,
      remotePath: (input.webdav.remotePath || '/zplayer-sync').replace(/\/+$/, ''),
    },
    aggregatePlugin: {
      enabled: true,
      filename: input.aggregateFilename.trim() || DEFAULT_AGGREGATE_FILENAME,
    },
  }
}
