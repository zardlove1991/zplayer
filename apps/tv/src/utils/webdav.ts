import type { WebDAVConfig } from '@zplayer/shared/core'
import { TvHttpClient } from '../api/http'

const client = new TvHttpClient()

function utf8ToBase64(value: string): string {
  const bytes = new TextEncoder().encode(value)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

export function basicAuth(config: WebDAVConfig): string {
  return `Basic ${utf8ToBase64(`${config.username}:${config.password}`)}`
}

export function buildWebDAVUrl(config: WebDAVConfig, filename: string): string {
  return `${config.url}${config.remotePath}/${encodeURIComponent(filename)}`
}

/** TV 只需要读取聚合插件；同步快照上传/下载仍留给 desktop/mobile。 */
export async function getWebDAVText(
  config: WebDAVConfig,
  filename: string,
): Promise<string | null> {
  let statusCode: number
  let data: unknown
  try {
    const response = await client.request<string>({
      url: buildWebDAVUrl(config, filename),
      method: 'GET',
      headers: { Authorization: basicAuth(config) },
      timeout: 15000,
    })
    statusCode = response.statusCode
    data = response.data
  }
  catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`下载请求失败：${message}`)
  }

  if (statusCode === 200) return typeof data === 'string' ? data : JSON.stringify(data)
  if (statusCode === 404) return null
  if (statusCode === 401) throw new Error('WebDAV 账号或密码错误')
  if (statusCode === 403) throw new Error('无 WebDAV 读取权限')
  throw new Error(`下载失败 HTTP ${statusCode}`)
}
