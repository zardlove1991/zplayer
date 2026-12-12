// apps/cli/src/platform/assistant-client.ts
// MCP 侧访问桌面端助手接口（第 4 步）。必须走 node:http 直连固定 127.0.0.1 + 固定端口段：
// MCP 进程装了地址门禁（host-gate.ts），环回地址会被拒绝，不能用全局 fetch。目标地址不由模型控制。

import http from 'node:http'
import { clearAssistantToken, readAssistantToken, saveAssistantToken } from '../config/store'

export const ASSISTANT_HOST = '127.0.0.1'
export const ASSISTANT_PORT_START = 28930
export const ASSISTANT_PORT_END = 28949
const ASSISTANT_SERVICE_ID = 'zplayer-assistant-bridge'
const TOKEN_HEADER = 'x-zplayer-assistant-token'
const MAX_BODY = 8 * 1024 * 1024

interface Health {
  ok?: boolean
  service?: string
  shell?: string
  paired?: boolean
}

function request(port: number, method: string, path: string, body?: unknown, token?: string): Promise<{ status: number, json: any }> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body)
    const req = http.request({
      host: ASSISTANT_HOST,
      port,
      path,
      method,
      headers: {
        host: `${ASSISTANT_HOST}:${port}`,
        ...(payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}),
        ...(token ? { [TOKEN_HEADER]: token } : {}),
      },
      timeout: 5000,
    }, (res) => {
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > MAX_BODY) { req.destroy(new Error('响应体过大')); return }
        chunks.push(chunk)
      })
      res.on('end', () => {
        try { resolve({ status: res.statusCode ?? 0, json: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') }) }
        catch { reject(new Error('响应不是合法 JSON')) }
      })
      res.on('error', reject)
    })
    req.setTimeout(5000, () => req.destroy(new Error('请求超时')))
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

/** 找桌面端桥：固定端口段里 /health 报 service 标识的那个。 */
export async function probeAssistant(): Promise<number | null> {
  const ports = Array.from({ length: ASSISTANT_PORT_END - ASSISTANT_PORT_START + 1 }, (_, i) => ASSISTANT_PORT_START + i)
  const found = await Promise.all(ports.map(async (port) => {
    try {
      const { status, json } = await request(port, 'GET', '/health')
      const body = json as Health
      return status === 200 && body.service === ASSISTANT_SERVICE_ID ? port : null
    }
    catch { return null }
  }))
  return found.find(p => p !== null) ?? null
}

export interface AssistantSession {
  port: number
  token: string
  request(method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ status: number, json: any }>
}

/**
 * 取会话：已有 token 直接用；未配对则经 /pair/request 触发桌面确认框。
 * 用户拒绝或桌面未就绪返回 null（MCP 工具回退 CLI 本地能力，不报错）。
 */
export async function connectAssistant(): Promise<AssistantSession | null> {
  const port = await probeAssistant()
  if (port === null) return null
  const stored = readAssistantToken()
  let token: string | null = stored
  if (!token) {
    try {
      const res = await request(port, 'POST', '/pair/request', {})
      if (res.status !== 200 || typeof res.json?.token !== 'string') return null
      const issued: string = res.json.token
      saveAssistantToken(issued)
      token = issued
    }
    catch { return null }
  }
  const activeToken: string = token
  return {
    port,
    token: activeToken,
    request: (method, path, body) => request(port, method, path, body, activeToken),
  }
}

/** 撤销配对：删本机 token（桌面端下次 /pair/request 会重新弹窗）。 */
export function revokeAssistant(): void {
  clearAssistantToken()
}
