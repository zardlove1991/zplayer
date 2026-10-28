// apps/cli/src/providers/builtin.ts
// 内置源包（spec §6.2）：构建期经 esbuild define 注入（__BUILTIN_SOURCES__）。
// 文件缺失 / 解析失败 / checksum 不匹配 → 空包 + notes 警告，不崩溃
// （fork 者构建出空包是合法状态）。真实清单不进 git。
import { createHash } from 'node:crypto'
import type { LoadOptions, ProviderLoadResult, SourcePack, SourceProvider } from './types'
import { sanitizeLiveEntries, sanitizeSiteEntries } from './types'

// 构建期经 esbuild define 注入；源码态（vitest/tsx）下 undefined → 空包合法状态
declare const __BUILTIN_SOURCES__: string | undefined

let testPack: string | null | undefined
/** 测试换桩：字符串 = 包内容，null = 模拟「未注入」。 */
export function setBuiltinPackForTest(text: string | null): void {
  testPack = text
}

function loadPackText(): string | undefined {
  if (testPack !== undefined) return testPack ?? undefined
  return typeof __BUILTIN_SOURCES__ === 'string' ? __BUILTIN_SOURCES__ : undefined
}

/** domains 的 canonical JSON：键序稳定化（递归排序对象键），checksum 口径。 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    return `{${Object.keys(obj).sort().map(k => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

function emptyPack(): SourcePack {
  return { schemaVersion: 1, packVersion: 'empty', generatedAt: new Date().toISOString(), domains: {} }
}

export function createBuiltinProvider(): SourceProvider {
  return {
    id: 'builtin',
    async load(_opts: LoadOptions): Promise<ProviderLoadResult> {
      const notes: string[] = []
      const text = loadPackText()
      if (!text) {
        return {
          pack: emptyPack(),
          notes: ['内置包未注入（公开仓库形态），builtin 无源'],
        }
      }

      let parsed: any
      try {
        parsed = JSON.parse(text)
      }
      catch (err) {
        return {
          pack: emptyPack(),
          notes: [`内置源包解析失败（${err instanceof Error ? err.message : err}），按空包处理`],
        }
      }

      const video = sanitizeSiteEntries(parsed?.domains?.video)
      const live = sanitizeLiveEntries(parsed?.domains?.live)
      if (video.dropped || live.dropped) {
        notes.push(`内置包脏条目丢弃 video ${video.dropped} / live ${live.dropped}`)
      }
      const pack: SourcePack = {
        schemaVersion: 1,
        packVersion: String(parsed?.packVersion ?? 'unknown'),
        generatedAt: String(parsed?.generatedAt ?? new Date().toISOString()),
        maintainer: parsed?.maintainer,
        domains: { video: video.entries, live: live.entries },
        checksum: parsed?.checksum,
      }

      if (pack.checksum) {
        // 口径必须与 scripts/inject-builtin-pack.mjs 一致：对**原始** domains 数组做 canonical JSON。
        // sanitizeSiteEntries 会补齐归一字段（ext/note/enabled 即使缺省也占键），拿归一后的
        // 条目算 sha256 与注入值必然不等，真实源包会被误判成篡改而整包丢弃。
        const rawDomains = {
          video: Array.isArray(parsed?.domains?.video) ? parsed.domains.video : [],
          live: Array.isArray(parsed?.domains?.live) ? parsed.domains.live : [],
        }
        const actual = createHash('sha256').update(canonicalJson(rawDomains)).digest('hex')
        if (actual !== pack.checksum) {
          return {
            pack: emptyPack(),
            notes: [`内置包 checksum 不匹配（期望 ${pack.checksum.slice(0, 12)}，实得 ${actual.slice(0, 12)}），按空包处理`],
          }
        }
      }
      return { pack, notes }
    },
  }
}
