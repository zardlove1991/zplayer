import type { DesktopPlatform } from './types'

let current: DesktopPlatform | null = null

export function setDesktopPlatform(platform: DesktopPlatform): void { current = platform }
export function getDesktopPlatform(): DesktopPlatform {
  if (!current) throw new Error('DesktopPlatform 尚未注入：请先调用 createDesktopApp(platform)')
  return current
}
export function resetDesktopPlatformForTest(): void { current = null }
