// GitHub OAuth Device Flow —— 「点一下授权」登录。
// 只用 client_id（Device Flow 不需要 client_secret），client_id 可安全硬编码进公开仓库。
// 注册入口：github.com/settings/developers → New OAuth App（callback URL 随意填，Device Flow 不用它）。
//
// 网络注意：授权端点在 github.com 主站（不是 api.github.com），国内直连时好时坏。
// desktop 通过 IPC_HOST_PATTERNS 把 github.com 路由到主进程 fetch（跟随系统代理，与用户浏览器同路径）；
// mobile APP uni.request 直连；H5 浏览器 fetch 可能撞 CORS——失败时报错并引导用户改用手动贴 token。
import { useHttpClient } from '../core/http'

/**
 * OAuth App client_id。注册后填到这里；留空 = 未配置，UI 层隐藏 Device Flow 入口、
 * 只暴露手动贴 token（isDeviceFlowConfigured 为闸）。
 */
export const GITHUB_OAUTH_CLIENT_ID = ''

/** 用户在浏览器打开的授权页（输入 user_code 后点 Authorize）。 */
export const GITHUB_DEVICE_VERIFY_URL = 'https://github.com/login/device'

export interface GitHubDeviceCode {
  deviceCode: string
  /** 展示给用户输入的码，如 WDJB-MJTK。 */
  userCode: string
  /** 预填 user_code 的授权链接（有就用它，用户只需点一次 Authorize）。 */
  verifyUrlComplete: string
  /** 轮询起始间隔（秒，GitHub 下发，最小 5）。 */
  intervalSec: number
  /** 授权码有效期（秒，默认 900）。 */
  expiresSec: number
}

export type GitHubOAuthFailure = 'cancelled' | 'expired' | 'denied' | 'http'

export class GitHubOAuthError extends Error {
  constructor(
    message: string,
    readonly reason: GitHubOAuthFailure,
  ) {
    super(message)
    this.name = 'GitHubOAuthError'
  }
}

/** Device Flow 入口是否可用（client_id 已配置）。 */
export function isDeviceFlowConfigured(): boolean {
  return GITHUB_OAUTH_CLIENT_ID.trim().length >= 10
}

interface OAuthErrorBody {
  error?: string
  error_description?: string
}

interface DeviceCodeResponse extends OAuthErrorBody {
  device_code?: string
  user_code?: string
  verification_uri?: string
  verification_uri_complete?: string
  expires_in?: number
  interval?: number
}

interface AccessTokenResponse extends OAuthErrorBody {
  access_token?: string
}

function oauthErrorMessage(status: number, data: OAuthErrorBody): string {
  if (data?.error_description) return `GitHub 授权失败：${data.error_description}`
  if (data?.error) return `GitHub 授权失败：${data.error}`
  return `GitHub 授权服务异常 HTTP ${status}`
}

/**
 * OAuth 端点只接受 application/x-www-form-urlencoded（发 JSON 会得到误导性的 404，
 * 见 GitHub 社区文档）。手写 form 编码：APP 逻辑层没有 URLSearchParams。
 */
function formEncode(body: Record<string, string>): string {
  return Object.entries(body)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&')
}

async function oauthRequest<T extends OAuthErrorBody>(url: string, body: Record<string, string>): Promise<{ statusCode: number; data: T }> {
  const { statusCode, data } = await useHttpClient().request<T>({
    url,
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    data: formEncode(body),
    timeout: 15000,
    skipProxy: true,
  })
  return { statusCode, data: (data ?? {}) as T }
}

/** 第一步：请求设备码。失败抛 Error（网络/CORS/client_id 无效）。 */
export async function requestDeviceCode(clientId: string = GITHUB_OAUTH_CLIENT_ID): Promise<GitHubDeviceCode> {
  const { statusCode, data } = await oauthRequest<DeviceCodeResponse>(
    'https://github.com/login/device/code',
    { client_id: clientId, scope: 'gist' },
  )
  if (statusCode < 200 || statusCode >= 300 || !data.device_code || !data.user_code) {
    throw new Error(oauthErrorMessage(statusCode, data))
  }
  return {
    deviceCode: data.device_code,
    userCode: data.user_code,
    verifyUrlComplete: data.verification_uri_complete || data.verification_uri || GITHUB_DEVICE_VERIFY_URL,
    intervalSec: data.interval || 5,
    expiresSec: data.expires_in || 900,
  }
}

async function sleep(ms: number, isCancelled?: () => boolean): Promise<void> {
  const step = 200
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (isCancelled?.()) throw new GitHubOAuthError('已取消', 'cancelled')
    await new Promise(r => setTimeout(r, Math.min(step, end - Date.now())))
  }
}

/**
 * 第二步：轮询 access_token，直到用户在浏览器完成授权。
 * authorization_pending 继续等；slow_down 间隔 +5s（协议要求，否则 GitHub 拉黑）；
 * expired / 被拒 / 超时抛 GitHubOAuthError。成功 resolve token。
 *
 * 瞬时容错(2026-09 审计)：轮询窗口内的一次超时/断网/DNS 抖动不该终止整个
 * Device Flow —— 网络层异常与未知错误体(5xx 空体等)记 warning 继续 pending
 * (deadline 兜底)，连续 MAX_CONSECUTIVE_POLL_FAILURES 次硬失败才判定服务不可达；
 * 仅协议级 access_denied / expired_token 立即终止。
 * intervalMs 仅测试注入用（压缩真实等待），生产不传、保持 5s 协议下限。
 */
const MAX_CONSECUTIVE_POLL_FAILURES = 5

export async function pollDeviceToken(
  clientId: string,
  deviceCode: string,
  opts: { intervalSec: number; expiresSec: number; isCancelled?: () => boolean; intervalMs?: number },
): Promise<string> {
  const deadline = Date.now() + opts.expiresSec * 1000
  let interval = opts.intervalMs ?? Math.max(opts.intervalSec * 1000, 5000)
  let consecutiveFailures = 0
  for (;;) {
    if (opts.isCancelled?.()) throw new GitHubOAuthError('已取消', 'cancelled')
    if (Date.now() > deadline) throw new GitHubOAuthError('授权码已过期，请重新获取', 'expired')
    await sleep(interval, opts.isCancelled)
    if (opts.isCancelled?.()) throw new GitHubOAuthError('已取消', 'cancelled')

    let statusCode: number
    let data: AccessTokenResponse
    try {
      ({ statusCode, data } = await oauthRequest<AccessTokenResponse>(
        'https://github.com/login/oauth/access_token',
        {
          client_id: clientId,
          device_code: deviceCode,
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        },
      ))
    }
    catch (e) {
      consecutiveFailures++
      console.warn(`[github-oauth] 轮询网络异常(${consecutiveFailures}/${MAX_CONSECUTIVE_POLL_FAILURES})，继续等待授权: ${(e as Error).message}`)
      if (consecutiveFailures >= MAX_CONSECUTIVE_POLL_FAILURES) {
        throw new GitHubOAuthError(`授权服务连续 ${consecutiveFailures} 次不可达：${(e as Error).message}`, 'http')
      }
      continue
    }
    if (data.access_token) return data.access_token
    switch (data.error) {
      case 'authorization_pending':
        consecutiveFailures = 0
        break
      case 'slow_down':
        consecutiveFailures = 0
        interval += opts.intervalMs ?? 5000
        break
      case 'expired_token':
        throw new GitHubOAuthError('授权码已过期，请重新获取', 'expired')
      case 'access_denied':
        throw new GitHubOAuthError('授权被拒绝', 'denied')
      default: {
        // 未知 error 体（5xx 空体、临时网关错误页等）：按瞬时处理，deadline 兜底
        consecutiveFailures++
        console.warn(`[github-oauth] 轮询收到未知错误( HTTP ${statusCode} / error=${data.error ?? '∅' })，${consecutiveFailures}/${MAX_CONSECUTIVE_POLL_FAILURES}`)
        if (consecutiveFailures >= MAX_CONSECUTIVE_POLL_FAILURES) {
          throw new GitHubOAuthError(oauthErrorMessage(statusCode, data), 'http')
        }
        break
      }
    }
  }
}
