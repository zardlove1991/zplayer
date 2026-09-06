// GitHub Gist 同步传输层。shared 单实现，三端通用：
//   desktop → github.com 命中 IPC_HOST_PATTERNS，走主进程 Node fetch（跟随本地代理探测）
//   mobile APP → UniHttpClient / uni.request 直连（无 CORS）
//   mobile H5 → skipProxy 标记直连（api.github.com 原生支持 CORS：ACAO:*，放行
//               PATCH/POST + Authorization，2026-09 实测确认；不能走 /__proxy/——
//               生产 H5 没有这条路，dev 代理还叠加 12s 超时）
//
// 安全约定：
//   - 唯一基址 GITHUB_API_BASE，每次请求前断言 https + host（防御纵深，防未来基址改成可配置）。
//   - token 只进 Authorization 头，绝不进 URL / params / 日志；本文件禁止输出任何 config 内容。
//   - gistId 拼 URL 前过 assertValidGistId 白名单 + encodeURIComponent（防路径逃逸）。
import { useHttpClient } from '../core/http'
import { GITHUB_API_BASE, assertValidGistId, type GitHubConfig } from '../core/github'
import { useSettingStore } from '../video/stores/setting'
import { RateLimitExceededError, type SyncTransport } from './transport'
import { utf8ByteLength } from './crypto'

/** Gist 单文件 1MB 上限，留信封字段余量。超出时本地守卫先抛，不发请求。 */
const GIST_MAX_CONTENT_BYTES = 1_000_000
const GIST_DESCRIPTION = 'ZPlayer sync snapshot'

/** GitHub API 响应中本传输层关心的字段（其余忽略）。 */
interface GistApiBody {
  id?: string
  truncated?: boolean
  login?: string
  message?: string
  errors?: Array<{ message?: string }>
  files?: Record<string, { content?: string | null; truncated?: boolean } | null>
}

interface GistApiResponse {
  status: number
  data: GistApiBody
}

function assertBaseUrl(): void {
  const u = new URL(GITHUB_API_BASE)
  if (u.protocol !== 'https:' || u.hostname !== 'api.github.com') {
    throw new Error('GitHub 同步基址配置非法（必须为 https://api.github.com）')
  }
}

/** 统一请求入口。Body 序列化/Content-Type 由各端 HttpClient 处理（desktop 渲染层自动 JSON.stringify）。 */
async function gistRequest(
  config: GitHubConfig,
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  body?: unknown,
): Promise<GistApiResponse> {
  assertBaseUrl()
  const { statusCode, data } = await useHttpClient().request<GistApiBody>({
    url: `${GITHUB_API_BASE}${path}`,
    method,
    headers: {
      Authorization: `Bearer ${config.token.trim()}`,
      Accept: 'application/vnd.github+json',
    },
    data: body,
    timeout: 15000,
    skipProxy: true,
  })
  return { status: statusCode, data: (data ?? {}) as GistApiBody }
}

/** 错误体文本（HttpClient 拿不到响应头，403 限流 vs 权限靠 body 嗅探区分）。 */
function bodyText(data: GistApiBody): string {
  const parts = [data.message]
  if (Array.isArray(data.errors)) {
    for (const e of data.errors) parts.push(e?.message)
  }
  return parts.filter(Boolean).join('; ')
}

/**
 * 非 2xx → 可读 Error。404 不在这里处理（upload 的 PATCH 404 = 触发自愈重建，
 * download 的 404 = 无远程快照语义），由调用方分支。
 */
function mapGistError(status: number, data: GistApiBody): Error {
  const text = bodyText(data)
  if (status === 401) return new Error('GitHub token 无效或已被吊销，请重新生成并填写')
  if (status === 403) {
    if (/rate limit|abuse/i.test(text)) return new RateLimitExceededError()
    return new Error('GitHub 拒绝访问：请确认 token 勾选了 gist 权限')
  }
  if (status === 422) {
    if (/too large|content/i.test(text)) {
      return new Error(gistTooLargeMessage())
    }
    return new Error(`GitHub 拒绝了请求：${text || '参数校验失败'}`)
  }
  if (status >= 500) return new Error(`GitHub 服务异常 HTTP ${status}`)
  return new Error(`GitHub 请求失败 HTTP ${status}${text ? `：${text}` : ''}`)
}

function gistTooLargeMessage(): string {
  return '同步快照超过 GitHub Gist 单文件 1MB 限制，请在设置里清理观看历史/书源规则等数据后重试'
}

/** POST /gists 创建秘密 gist，返回新 id。 */
async function createGist(config: GitHubConfig, filename: string, content: string): Promise<string> {
  const { status, data } = await gistRequest(config, 'POST', '/gists', {
    description: GIST_DESCRIPTION,
    public: false,
    files: { [filename]: { content } },
  })
  if (status === 200 || status === 201) {
    if (!data.id) throw new Error('GitHub 创建 Gist 成功但未返回 id')
    return data.id
  }
  throw mapGistError(status, data)
}

/**
 * PATCH /gists/:id 更新快照文件。返回 false 表示 gist 已不存在（404，被用户在
 * GitHub 端删除）——调用方据此走自愈重建。
 */
async function patchGistFile(config: GitHubConfig, gistId: string, filename: string, content: string): Promise<boolean> {
  // GitHub 语义：PATCH 空 content = 删除该文件。快照恒为 JSON 文本，这里做结构性兜底
  if (!content) throw new Error('内部错误：gist 快照内容为空，拒绝上传')
  const { status, data } = await gistRequest(
    config,
    'PATCH',
    `/gists/${encodeURIComponent(gistId)}`,
    { files: { [filename]: { content } } },
  )
  if (status >= 200 && status < 300) return true
  if (status === 404) return false
  throw mapGistError(status, data)
}

/** 把新建/重建的 gist id 回填 setting store（persist:true 整仓持久化，自动落盘）。 */
function persistGistId(gistId: string): void {
  try {
    const settingStore = useSettingStore()
    settingStore.githubConfig = { ...settingStore.githubConfig, gistId }
  } catch {
    // pinia 未激活时静默（useSync 链路里不会发生：它本身就在 pinia 上下文里跑）
  }
}

async function uploadGistSnapshot(config: GitHubConfig, filename: string, content: string): Promise<void> {
  if (utf8ByteLength(content) > GIST_MAX_CONTENT_BYTES) {
    throw new Error(gistTooLargeMessage())
  }

  const gistId = config.gistId.trim()
  if (gistId) {
    assertValidGistId(gistId)
    const ok = await patchGistFile(config, gistId, filename, content)
    if (ok) return
    // gist 被外部删除（404）→ 自愈：带着内容重建，避免空洞 gist
  }
  const newId = await createGist(config, filename, content)
  persistGistId(newId)
}

async function downloadGistSnapshot(config: GitHubConfig, filename: string): Promise<string | null> {
  const gistId = config.gistId.trim()
  // 没有 gist = 远端还没有快照（首次使用），语义同「无远程数据」
  if (!gistId) return null
  assertValidGistId(gistId)

  let result: GistApiResponse
  try {
    result = await gistRequest(config, 'GET', `/gists/${encodeURIComponent(gistId)}`)
  } catch (err) {
    // 网络/超时/DNS 错误不能当成"远程没有快照"，否则双向同步会用本地快照覆盖远程。
    throw new Error(`下载请求失败：${(err as Error).message}`)
  }
  if (result.status === 404) return null
  if (result.status < 200 || result.status >= 300) throw mapGistError(result.status, result.data)

  const file = result.data.files?.[filename]
  // truncated 必须先于「内容缺失」判断：超限文件 content 为 null 但 truncated=true，语义是错误不是空
  if (file?.truncated || result.data.truncated) {
    throw new Error('快照在 GitHub 端被截断（超过 Gist 1MB 限制），无法安全同步，请清理数据后重新上传')
  }
  if (!file || typeof file.content !== 'string' || file.content === '') return null
  return file.content
}

/** GET /user 验证 token。Settings「测试连接」用表单值直接调，不走保存的配置。 */
export async function testGistConnection(config: GitHubConfig): Promise<boolean> {
  const { status, data } = await gistRequest(config, 'GET', '/user')
  if (status >= 200 && status < 300 && data.login) return true
  throw mapGistError(status, data)
}

/** 创建 gist 后端 transport。ensureDir 是 no-op（gist 无目录概念，创建并入 upload 自愈路径）。 */
export function createGistTransport(): SyncTransport {
  return {
    testConnection: (config) => testGistConnection(config as GitHubConfig),
    upload: (config, filename, content) => uploadGistSnapshot(config as GitHubConfig, filename, content),
    download: (config, filename) => downloadGistSnapshot(config as GitHubConfig, filename),
    ensureDir: async () => {},
  }
}
