// apps/desktop/electron/share-server.d.ts
// CLI 复用 share-server.js 时的最小类型面（CLI 经相对路径 import，esbuild 打进 bundle）。
export interface ShareServerInstance {
  readonly token: string
  readonly port: number
  start(): Promise<number>
  prepare(payload: unknown): { ok: false, error: string } | { ok: true, id: string, url: string, lanHost: string }
  stop(): void
  onResolveResult(reqId: string, result: { url?: string, content?: string, pages?: string[], error?: string }): void
  listShares(): unknown[]
}

export interface CreateShareServerOptions {
  port?: number
  host?: string
  resolveLanAddresses?: () => string[]
  resolveHostname?: (host: string) => Promise<Array<{ address: string, family: number }>>
  resolveTimeoutMs?: number
  fetchUpstream?: (url: string, init?: unknown) => Promise<Response>
  requestResolve?: (req: { reqId: string, shareId: string, epIndex: number }) => void
  requestCmd?: (req: { reqId: string, shareId: string, cmd: { type: string, ep?: number, t?: number, dur?: number } }) => void
}

export function createShareServer(options?: CreateShareServerOptions): ShareServerInstance & {
  onResolveResult: (reqId: string, result: { url?: string, content?: string, pages?: string[], error?: string }) => void
}
