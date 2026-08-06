/**
 * 网络类型 —— 桌面端不计费流量，恒为 wifi（不触发任何流量保护逻辑）。
 */

export function isNonMetered(networkType: string): boolean {
  return networkType === 'wifi' || networkType === 'ethernet'
}

export function isMetered(networkType: string): boolean {
  return !isNonMetered(networkType) && networkType !== 'none'
}

export async function getCurrentNetworkType(): Promise<string> {
  return 'wifi'
}

