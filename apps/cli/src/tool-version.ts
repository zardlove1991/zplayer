// apps/cli/src/tool-version.ts
// 工具版本唯一出口：commander --version、报告 toolVersion、MCP serverInfo 共用。
// 读本包 package.json（源码态 = apps/cli/package.json；dist 内 = 同一份；发布包内 npm 必带）。
// 解析不到（极端裁剪的安装）回退到构建时的字面量，不抛。
import { createRequire } from 'node:module'

const FALLBACK_VERSION = '0.2.0'

let cached: string | undefined

export function toolVersion(): string {
  if (cached) return cached
  try {
    const v = createRequire(import.meta.url)('../package.json').version
    cached = typeof v === 'string' && v.trim() ? v : FALLBACK_VERSION
  }
  catch {
    cached = FALLBACK_VERSION
  }
  return cached
}
