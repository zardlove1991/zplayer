// packages/shared/src/drive/index.ts
// 网盘文件源领域入口。provider 注册表 + 类型导出。
// 新增 provider：实现 DriveProvider，在 registry 里登记，并在 types.ts 的
// DriveProviderId 联合类型里加一项。

import { createQuarkProvider } from './providers/quark'
import type { DriveProvider, DriveProviderId } from './types'

export * from './types'

const registry: Record<DriveProviderId, () => DriveProvider> = {
  quark: createQuarkProvider,
}

/** 按 id 取 provider；未知 id 抛出可读错误（调用方不必先判空）。 */
export function getDriveProvider(id: DriveProviderId): DriveProvider {
  const factory = registry[id]
  if (!factory) throw new Error(`未知网盘 provider：${id}`)
  return factory()
}

/** 已注册 provider 描述（供设置页/CLI 列举）。 */
export function listDriveProviders(): Array<{ id: DriveProviderId, label: string }> {
  return (Object.keys(registry) as DriveProviderId[]).map(id => ({
    id,
    label: registry[id]().label,
  }))
}