import { Capacitor, registerPlugin } from '@capacitor/core'

export interface DesktopPairingEndpoint {
  host: string
  port: number
  instanceId: string
  expiresAt: number
}

interface TvPairingPlugin {
  discover(options: { timeoutMs?: number }): Promise<{ endpoints: DesktopPairingEndpoint[] }>
}

const TvPairing = registerPlugin<TvPairingPlugin>('TvPairing')

export async function discoverDesktopPairingEndpoints(options: { timeoutMs?: number } = {}) {
  // 浏览器 dev 没有原生 UDP 能力；手动填 desktop 显示的 IP:端口仍是兜底路径。
  if (!Capacitor.isNativePlatform()) return { endpoints: [] }
  return TvPairing.discover(options)
}
