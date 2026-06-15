# Video-Cache Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为 APP-VUE 端提供视频缓存能力，覆盖 m3u8 分片和 iframe HTML 页面两类载体，使用户在弱网/离线时能继续观看已缓存剧集。

**Architecture:** 双轨并行 — m3u8 走"分片下载 + 改写本地 m3u8"路径，iframe HTML 走"递归抓取直接引用资源 + 改写为自包含 HTML"路径；两者共用一个下载队列和 Pinia 索引。Pinia store 只存索引，文件存到 `_doc/zplayer-cache-video/` 沙盒；启动时双向核对（store vs 文件系统）识别孤儿/缺失；纯手动触发，软上限提醒 + 手动清理。

**Tech Stack:** uni-app (Vue 3 + Vite + Pinia + TypeScript)、wot-design-uni、cheerio（HTML 资源提取）、vitest（仅 utils 层纯函数）、uni-app 条件编译 (`#ifdef APP-PLUS`)。

**项目约定**：
- `pages-sub/` 子包路由由 `definePage` 宏 + `vite.config.ts` 中 `@uni-helper/vite-plugin-uni-pages` 自动生成
- `useStatusBar()`、`useTheme()` 自动导入，无需 import
- stores 命名 kebab-case + setup 风格 + `persist: true`（参照 `src/stores/music-favorite.ts`）
- composables 命名 `useXxx.ts`，自动扫描 `src/composables/`
- utils 自动扫描 `src/utils/`；本模块用独立子目录 `src/utils/cache-video/`（避免与已有 `src/utils/cache.ts` 命名冲突）
- `formatBytes` 已有（在 `src/utils/cache.ts`），直接复用
- CSS 变量：`--zy-bg`, `--zy-text`, `--zy-text-secondary`, `--zy-text-dim`, `--zy-bg-card`, `--zy-bg-card-hover`, `--zy-border`, `--zy-accent`

**说明**：
- 平台仅 APP-VUE；H5/小程序端入口用 `// #ifdef APP-PLUS` 包裹，功能禁用
- 单元测试范围：仅 `src/utils/cache-video/` 下的纯函数（`paths.ts`、`m3u8.ts`、`html.ts`）。queue/probe/store 走手动验证（依赖 plus.io 难 mock）
- 实施期间不删除/重命名 `src/utils/cache.ts`（已有模块，独立职责）
- 每完成一个 task 立即 commit（按 TDD 节奏：测试 → 实现 → 通过 → commit）

---

## File Structure

### 新增

| 文件 | 职责 |
|------|------|
| `vitest.config.ts` | 最小化 Vitest 配置（仅本模块 utils 层） |
| `src/utils/cache-video/paths.ts` | 路径生成（episodeKey 推导、目录树）+ plus.io 适配 |
| `src/utils/cache-video/queue.ts` | 通用下载队列（concurrency=2、可取消/暂停/续传） |
| `src/utils/cache-video/probe.ts` | HEAD 探测 Content-Type，判定 m3u8 / html / unsupported |
| `src/utils/cache-video/m3u8.ts` | m3u8 解析（RFC 8216 子集）+ 改写器 |
| `src/utils/cache-video/html.ts` | HTML 资源扫描（cheerio）+ URL 改写 |
| `src/utils/cache-video/index.ts` | 公共导出 |
| `src/utils/cache-video/__tests__/paths.test.ts` | paths 单元测试 |
| `src/utils/cache-video/__tests__/m3u8.test.ts` | m3u8 解析/改写单元测试 |
| `src/utils/cache-video/__tests__/html.test.ts` | HTML 提取单元测试 |
| `src/stores/video-cache.ts` | Pinia store：索引 + reconcileOnBoot + 删除 |
| `src/composables/useVideoCache.ts` | 协调：下载入口、状态查询、删除、续传 |
| `src/composables/useCachedVideoPlayer.ts` | 播放命中决策（cache vs online） |
| `src/composables/useCacheQuota.ts` | 容量统计 + 软上限提醒 |
| `src/pages-sub/my-video-cache/index.vue` | 主页面（quota bar + 列表 + 清空） |
| `src/pages-sub/my-video-cache/components/QuotaBar.vue` | 顶部：总大小/软上限/警告条 |
| `src/pages-sub/my-video-cache/components/CacheItem.vue` | 列表项（剧名/集名/大小/类型/状态/删除） |

### 修改

| 文件 | 变更 |
|------|------|
| `package.json` | 新增 `cheerio`、`vitest` 依赖；新增 `test` / `test:run` scripts |
| `src/pages/my/index.vue` | 在「功能」section 下加「视频缓存」入口 |
| `src/pages-sub/detail/index.vue` | 集列表项右侧加缓存按钮（三态） |
| `src/pages-sub/player/index.vue` | 顶栏「⋯」菜单加「缓存此集」 |
| `src/App.vue` | `onLaunch` 异步触发 `reconcileOnBoot()` |
| `src/auto-imports.d.ts` | 让新增的 composable 自动导入（如果 vite.config.ts 扫描 composables/ 目录则无需手动注册） |

### 不修改

- `src/utils/cache.ts`（已有，独立职责）
- 任何 `src/adapters/**`（缓存层在适配器之上）
- 任何 `src/stores/player.ts`、`history.ts`、`favorite.ts`（缓存命中时只读 `lastAccessedAt`）

---

## Task 1: 添加 cheerio + vitest 依赖与配置

**Files:**
- Modify: `package.json`（dependencies + devDependencies + scripts）
- Create: `vitest.config.ts`

- [ ] **Step 1: 安装依赖**

Run:
```bash
pnpm add cheerio
pnpm add -D vitest @types/cheerio
```

Expected: `package.json` 新增 cheerio 到 dependencies；vitest 与 @types/cheerio 到 devDependencies。

- [ ] **Step 2: 在 `package.json` 中新增 test scripts**

打开 `package.json`，在 `scripts` 块里 `lint:fix` 之后追加：

```json
    "test": "vitest",
    "test:run": "vitest run",
```

最终 scripts 段（节选）：

```json
  "scripts": {
    "dev:h5": "...",
    "dev:app": "...",
    ...
    "lint:fix": "...",
    "type-check": "vue-tsc --noEmit",
    "test": "vitest",
    "test:run": "vitest run"
  },
```

- [ ] **Step 3: 创建 `vitest.config.ts`**

新建 `vitest.config.ts`（项目根目录）：

```ts
import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  test: {
    include: ['src/utils/cache-video/__tests__/**/*.test.ts'],
    environment: 'node',
    globals: false,
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
})
```

- [ ] **Step 4: 验证 vitest 启动但无测试不报错**

Run: `pnpm test:run`
Expected: 输出 "No test files found, exiting with code 0" 之类的成功消息（具体提示以 vitest 版本为准），退出码 0。

- [ ] **Step 5: 提交**

```bash
git add package.json pnpm-lock.yaml vitest.config.ts
git commit -m "chore(test): add vitest + cheerio deps for cache-video utils"
```

---

## Task 2: paths.ts（路径生成 + plus.io 适配）

**Files:**
- Create: `src/utils/cache-video/paths.ts`
- Create: `src/utils/cache-video/__tests__/paths.test.ts`

- [ ] **Step 1: 写失败的测试**

新建 `src/utils/cache-video/__tests__/paths.test.ts`：

```ts
import { describe, it, expect } from 'vitest'
import {
  cacheRoot,
  deriveEpisodeKey,
  episodeDir,
  m3u8LocalManifestPath,
  m3u8SegmentPath,
  htmlLocalIndexPath,
  htmlAssetPath,
  assetHashForUrl,
  resolveAssetRelativePath,
} from '../paths'

describe('cache-video/paths', () => {
  it('cacheRoot is sandbox path', () => {
    expect(cacheRoot()).toBe('_doc/zplayer-cache-video')
  })

  it('deriveEpisodeKey prefers episodeId', () => {
    expect(deriveEpisodeKey({ episodeId: 'ep-001', playFlag: 'pf', epIndex: 0 })).toBe('ep-001')
  })

  it('deriveEpisodeKey falls back to playFlag', () => {
    expect(deriveEpisodeKey({ episodeId: '', playFlag: 'flag-x', epIndex: 2 })).toBe('flag-x')
  })

  it('deriveEpisodeKey falls back to epIndex', () => {
    expect(deriveEpisodeKey({ episodeId: '', playFlag: '', epIndex: 7 })).toBe('7')
  })

  it('episodeDir is siteId/videoId/key', () => {
    expect(episodeDir('s1', 'v1', 'k1', 'm3u8'))
      .toBe('_doc/zplayer-cache-video/m3u8/s1/v1/k1')
  })

  it('m3u8LocalManifestPath is manifest.m3u8 under episode dir', () => {
    expect(m3u8LocalManifestPath('s1', 'v1', 'k1'))
      .toBe('_doc/zplayer-cache-video/m3u8/s1/v1/k1/manifest.m3u8')
  })

  it('m3u8SegmentPath uses 5-digit zero-padded index', () => {
    expect(m3u8SegmentPath('s1', 'v1', 'k1', 0))
      .toBe('_doc/zplayer-cache-video/m3u8/s1/v1/k1/segments/00000.ts')
    expect(m3u8SegmentPath('s1', 'v1', 'k1', 42))
      .toBe('_doc/zplayer-cache-video/m3u8/s1/v1/k1/segments/00042.ts')
  })

  it('htmlLocalIndexPath is index.html under episode dir', () => {
    expect(htmlLocalIndexPath('s1', 'v1', 'k1'))
      .toBe('_doc/zplayer-cache-video/html/s1/v1/k1/index.html')
  })

  it('htmlAssetPath is under _assets', () => {
    const p = htmlAssetPath('s1', 'v1', 'k1', 'abc123')
    expect(p).toBe('_doc/zplayer-cache-video/html/s1/v1/k1/_assets/abc123')
  })

  it('assetHashForUrl is stable for same URL', () => {
    const h1 = assetHashForUrl('https://cdn.example.com/player.js')
    const h2 = assetHashForUrl('https://cdn.example.com/player.js')
    expect(h1).toBe(h2)
    expect(h1).toMatch(/^[a-f0-9]{8}$/)
  })

  it('assetHashForUrl differs for different URLs', () => {
    const h1 = assetHashForUrl('https://cdn.example.com/a.js')
    const h2 = assetHashForUrl('https://cdn.example.com/b.js')
    expect(h1).not.toBe(h2)
  })

  it('resolveAssetRelativePath returns relative ./ _assets/...', () => {
    expect(resolveAssetRelativePath('abc123')).toBe('./_assets/abc123')
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm test:run paths`
Expected: FAIL — module '../paths' not found。

- [ ] **Step 3: 实现 `paths.ts`**

新建 `src/utils/cache-video/paths.ts`：

```ts
/**
 * 视频缓存路径生成 + episodeKey 推导 + plus.io 沙盒根。
 *
 * 所有路径都是相对于 `plus.io` 沙盒的逻辑路径（不包含 `file://` 前缀）。
 * 真实 IO 时调用方自行用 `plus.io.convertLocalFileSystemURL` 转成 file URL。
 */

import { createHash } from 'node:crypto'

/** 沙盒根目录。 */
export function cacheRoot(): string {
  return '_doc/zplayer-cache-video'
}

export type DeriveInput = {
  episodeId?: string
  playFlag?: string
  epIndex: number
}

/** 推导 episodeKey（目录名），按优先级 episodeId → playFlag → epIndex。 */
export function deriveEpisodeKey(input: DeriveInput): string {
  if (input.episodeId && input.episodeId.length > 0) return input.episodeId
  if (input.playFlag && input.playFlag.length > 0) return input.playFlag
  return String(input.episodeId ?? '') === '' && (input.playFlag ?? '') === ''
    ? String(input.epIndex)
    : String(input.epIndex)
}

/** 单集目录路径。 */
export function episodeDir(siteId: string, videoId: string, epKey: string, type: 'm3u8' | 'html'): string {
  return `${cacheRoot()}/${type}/${siteId}/${videoId}/${epKey}`
}

/** m3u8 改写后的本地清单路径。 */
export function m3u8LocalManifestPath(siteId: string, videoId: string, epKey: string): string {
  return `${episodeDir(siteId, videoId, epKey, 'm3u8')}/manifest.m3u8`
}

/** m3u8 分片路径（5 位零填充）。 */
export function m3u8SegmentPath(siteId: string, videoId: string, epKey: string, index: number): string {
  return `${episodeDir(siteId, videoId, epKey, 'm3u8')}/segments/${String(index).padStart(5, '0')}.ts`
}

/** iframe HTML 改写后的入口路径。 */
export function htmlLocalIndexPath(siteId: string, videoId: string, epKey: string): string {
  return `${episodeDir(siteId, videoId, epKey, 'html')}/index.html`
}

/** iframe HTML 单个资源本地路径（无扩展名，由调用方按需追加）。 */
export function htmlAssetPath(siteId: string, videoId: string, epKey: string, hash: string): string {
  return `${episodeDir(siteId, videoId, epKey, 'html')}/_assets/${hash}`
}

/** URL → 8 字符 hash。稳定映射，相同 URL 必然相同 hash。 */
export function assetHashForUrl(url: string): string {
  return createHash('md5').update(url).digest('hex').slice(0, 8)
}

/** HTML 内改写时使用的相对路径（相对 index.html 而言）。 */
export function resolveAssetRelativePath(hash: string): string {
  return `./_assets/${hash}`
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm test:run paths`
Expected: PASS — 11 个测试全部通过。

- [ ] **Step 5: 跑 type-check**

Run: `pnpm type-check`
Expected: 无错误。

- [ ] **Step 6: 提交**

```bash
git add src/utils/cache-video/paths.ts src/utils/cache-video/__tests__/paths.test.ts
git commit -m "feat(cache-video): add paths module with episodeKey derivation"
```

---

## Task 3: m3u8.ts（解析器 + 改写器，TDD）

**Files:**
- Create: `src/utils/cache-video/__tests__/m3u8.test.ts`
- Create: `src/utils/cache-video/m3u8.ts`

- [ ] **Step 1: 写解析器失败的测试**

新建 `src/utils/cache-video/__tests__/m3u8.test.ts`：

```ts
import { describe, it, expect } from 'vitest'
import { parseM3U8, rewriteM3U8, ParsedM3U8 } from '../m3u8'

const SAMPLE_VOD = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:10
#EXT-X-MEDIA-SEQUENCE:0
#EXTINF:9.009,
https://cdn.example.com/v/seg0.ts
#EXTINF:9.009,
https://cdn.example.com/v/seg1.ts
#EXT-X-ENDLIST
`

const SAMPLE_LIVE = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:10
#EXT-X-MEDIA-SEQUENCE:0
#EXTINF:9.009,
https://cdn.example.com/v/seg0.ts
`

const SAMPLE_ENCRYPTED = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:10
#EXT-X-MEDIA-SEQUENCE:0
#EXT-X-KEY:METHOD=AES-128,URI="https://cdn.example.com/key.bin"
#EXTINF:9.009,
https://cdn.example.com/v/seg0.ts
#EXT-X-ENDLIST
`

const SAMPLE_RELATIVE = `#EXTM3U
#EXT-X-TARGETDURATION:10
#EXTINF:9.0,
seg0.ts
#EXTINF:9.0,
seg1.ts
#EXT-X-ENDLIST
`

describe('cache-video/m3u8::parseM3U8', () => {
  it('parses VOD and reports isVOD=true', () => {
    const p = parseM3U8(SAMPLE_VOD, 'https://cdn.example.com/v/playlist.m3u8')
    expect(p.isVOD).toBe(true)
    expect(p.segments).toHaveLength(2)
    expect(p.segments[0].duration).toBeCloseTo(9.009)
    expect(p.segments[0].uri).toBe('https://cdn.example.com/v/seg0.ts')
    expect(p.segments[0].hasKey).toBe(false)
  })

  it('detects live (no ENDLIST)', () => {
    const p = parseM3U8(SAMPLE_LIVE, 'https://cdn.example.com/v/live.m3u8')
    expect(p.isVOD).toBe(false)
  })

  it('detects encrypted segments', () => {
    const p = parseM3U8(SAMPLE_ENCRYPTED, 'https://cdn.example.com/v/enc.m3u8')
    expect(p.segments).toHaveLength(1)
    expect(p.segments[0].hasKey).toBe(true)
    expect(p.segments[0].keyMethod).toBe('AES-128')
  })

  it('resolves relative URIs against baseUrl', () => {
    const p = parseM3U8(SAMPLE_RELATIVE, 'https://cdn.example.com/v/playlist.m3u8')
    expect(p.segments[0].uri).toBe('https://cdn.example.com/v/seg0.ts')
    expect(p.segments[1].uri).toBe('https://cdn.example.com/v/seg1.ts')
  })

  it('reads version, targetDuration, mediaSequence', () => {
    const p = parseM3U8(SAMPLE_VOD, 'https://cdn.example.com/v/playlist.m3u8')
    expect(p.version).toBe(3)
    expect(p.targetDuration).toBe(10)
    expect(p.mediaSequence).toBe(0)
  })

  it('handles CRLF line endings', () => {
    const text = SAMPLE_VOD.replace(/\n/g, '\r\n')
    const p = parseM3U8(text, 'https://cdn.example.com/v/playlist.m3u8')
    expect(p.segments).toHaveLength(2)
  })

  it('strips UTF-8 BOM', () => {
    const text = '﻿' + SAMPLE_VOD
    const p = parseM3U8(text, 'https://cdn.example.com/v/playlist.m3u8')
    expect(p.segments).toHaveLength(2)
  })
})

describe('cache-video/m3u8::rewriteM3U8', () => {
  it('rewrites segment URIs to relative paths and preserves headers', () => {
    const parsed = parseM3U8(SAMPLE_VOD, 'https://cdn.example.com/v/playlist.m3u8')
    const out = rewriteM3U8(parsed, (i) => `segments/${String(i).padStart(5, '0')}.ts`)
    expect(out).toContain('#EXT-X-VERSION:3')
    expect(out).toContain('#EXT-X-TARGETDURATION:10')
    expect(out).toContain('#EXT-X-MEDIA-SEQUENCE:0')
    expect(out).toContain('#EXT-X-ENDLIST')
    expect(out).toContain('segments/00000.ts')
    expect(out).toContain('segments/00001.ts')
    expect(out).not.toContain('cdn.example.com')
  })

  it('does not emit EXT-X-KEY', () => {
    const parsed = parseM3U8(SAMPLE_ENCRYPTED, 'https://cdn.example.com/v/enc.m3u8')
    const out = rewriteM3U8(parsed, i => `segments/${i}.ts`)
    expect(out).not.toContain('EXT-X-KEY')
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm test:run m3u8`
Expected: FAIL — module '../m3u8' not found。

- [ ] **Step 3: 实现 `m3u8.ts`**

新建 `src/utils/cache-video/m3u8.ts`：

```ts
/**
 * m3u8 (HLS) 解析与改写 —— RFC 8216 子集。
 *
 * 解析器是纯函数；不依赖第三方库；处理 BOM/CRLF/相对 URL。
 * 改写器保留主要 header 但不写 EXT-X-KEY（加密集整集拒绝缓存）。
 */

export interface ParsedSegment {
  index: number
  duration: number
  uri: string                 // 已用 baseUrl 解析为绝对 URL
  hasKey: boolean
  keyMethod?: 'AES-128' | 'SAMPLE-AES' | 'NONE'
}

export interface ParsedM3U8 {
  isVOD: boolean              // 有 EXT-X-ENDLIST
  version?: number
  targetDuration: number
  mediaSequence: number
  segments: ParsedSegment[]
}

const stripBom = (s: string) => s.replace(/^﻿/, '')

export function parseM3U8(text: string, baseUrl: string): ParsedM3U8 {
  const raw = stripBom(text).replace(/\r\n/g, '\n').split('\n')
  const result: ParsedM3U8 = {
    isVOD: false,
    targetDuration: 0,
    mediaSequence: 0,
    segments: [],
  }

  let pendingDuration: number | null = null
  let currentKeyMethod: ParsedSegment['keyMethod'] | undefined
  let segIndex = 0

  for (const line of raw) {
    if (!line) continue

    if (line.startsWith('#EXT-X-ENDLIST')) {
      result.isVOD = true
    }
    else if (line.startsWith('#EXT-X-VERSION:')) {
      result.version = Number(line.slice('#EXT-X-VERSION:'.length))
    }
    else if (line.startsWith('#EXT-X-TARGETDURATION:')) {
      result.targetDuration = Number(line.slice('#EXT-X-TARGETDURATION:'.length))
    }
    else if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      result.mediaSequence = Number(line.slice('#EXT-X-MEDIA-SEQUENCE:'.length))
    }
    else if (line.startsWith('#EXT-X-KEY:')) {
      const m = line.match(/METHOD=([^,]+)/)
      if (m) {
        const method = m[1].trim() as ParsedSegment['keyMethod']
        currentKeyMethod = method
        if (method !== 'NONE') {
          // 立即给所有后续段打上 hasKey=true；调用方负责整集拒绝
          for (const s of result.segments) s.hasKey = true
        }
      }
    }
    else if (line.startsWith('#EXTINF:')) {
      const m = line.match(/#EXTINF:([0-9.]+)/)
      if (m) pendingDuration = Number(m[1])
    }
    else if (line.startsWith('#')) {
      // 其他注释行忽略
    }
    else {
      // URI 行
      const abs = new URL(line, baseUrl).toString()
      const hasKey = currentKeyMethod !== undefined && currentKeyMethod !== 'NONE'
      result.segments.push({
        index: segIndex++,
        duration: pendingDuration ?? 0,
        uri: abs,
        hasKey,
        keyMethod: currentKeyMethod,
      })
      pendingDuration = null
    }
  }

  return result
}

export function rewriteM3U8(
  parsed: ParsedM3U8,
  segmentRelPath: (index: number) => string,
): string {
  const out: string[] = ['#EXTM3U']
  if (parsed.version !== undefined) out.push(`#EXT-X-VERSION:${parsed.version}`)
  out.push(`#EXT-X-TARGETDURATION:${parsed.targetDuration}`)
  out.push(`#EXT-X-MEDIA-SEQUENCE:${parsed.mediaSequence}`)

  for (const seg of parsed.segments) {
    out.push(`#EXTINF:${seg.duration},`)
    out.push(segmentRelPath(seg.index))
  }
  if (parsed.isVOD) out.push('#EXT-X-ENDLIST')
  return out.join('\n') + '\n'
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm test:run m3u8`
Expected: PASS — 9 个测试全部通过。

- [ ] **Step 5: 跑 type-check**

Run: `pnpm type-check`
Expected: 无错误。

- [ ] **Step 6: 提交**

```bash
git add src/utils/cache-video/m3u8.ts src/utils/cache-video/__tests__/m3u8.test.ts
git commit -m "feat(cache-video): add m3u8 parser and rewriter (RFC 8216 subset)"
```

---

## Task 4: html.ts（资源提取器，TDD）

**Files:**
- Create: `src/utils/cache-video/__tests__/html.test.ts`
- Create: `src/utils/cache-video/html.ts`

- [ ] **Step 1: 写失败的测试**

新建 `src/utils/cache-video/__tests__/html.test.ts`：

```ts
import { describe, it, expect } from 'vitest'
import { extractResourceRefs, rewriteHtmlRefs } from '../html'

const SAMPLE_HTML = `<!doctype html>
<html>
<head>
  <link rel="stylesheet" href="https://cdn.example.com/style.css">
  <script src="https://cdn.example.com/player.js"></script>
  <style>body { background: url("https://img.example.com/bg.png"); }</style>
</head>
<body>
  <img src="https://img.example.com/poster.jpg" />
  <video src="https://cdn.example.com/master.m3u8" poster="https://img.example.com/p.jpg"></video>
  <iframe src="https://embed.other.com/x?id=1"></iframe>
  <a href="https://www.example.com/about">About</a>
</body>
</html>`

describe('cache-video/html::extractResourceRefs', () => {
  it('extracts script/link/img/video/iframe refs', () => {
    const refs = extractResourceRefs(SAMPLE_HTML, 'https://cdn.example.com/page.html')
    const kinds = refs.map(r => r.kind).sort()
    expect(kinds).toContain('script')
    expect(kinds).toContain('style')
    expect(kinds).toContain('image')
    expect(kinds).toContain('media')
    expect(kinds).toContain('iframe')
  })

  it('does not extract anchor hrefs', () => {
    const refs = extractResourceRefs(SAMPLE_HTML, 'https://cdn.example.com/page.html')
    const about = refs.find(r => r.rawUrl.includes('about'))
    expect(about).toBeUndefined()
  })

  it('extracts inline-style url()', () => {
    const refs = extractResourceRefs(SAMPLE_HTML, 'https://cdn.example.com/page.html')
    const bg = refs.find(r => r.attr === 'inline-url' && r.rawUrl.includes('bg.png'))
    expect(bg).toBeDefined()
    expect(bg!.absoluteUrl).toBe('https://img.example.com/bg.png')
  })

  it('resolves relative URLs against baseUrl', () => {
    const html = `<img src="../img/foo.png">`
    const refs = extractResourceRefs(html, 'https://cdn.example.com/sub/page.html')
    const img = refs.find(r => r.kind === 'image')!
    expect(img.absoluteUrl).toBe('https://cdn.example.com/img/foo.png')
  })

  it('skips javascript: / data: / mailto: / #anchor', () => {
    const html = `<a href="javascript:void(0)">x</a><a href="data:text/plain,abc">y</a><a href="mailto:a@b.com">z</a><a href="#sec">w</a>`
    const refs = extractResourceRefs(html, 'https://cdn.example.com/page.html')
    expect(refs).toHaveLength(0)
  })
})

describe('cache-video/html::rewriteHtmlRefs', () => {
  it('rewrites known URLs to relative paths and leaves others alone', () => {
    const map: Record<string, string> = {
      'https://cdn.example.com/player.js': './_assets/aaaa1111',
      'https://cdn.example.com/style.css': './_assets/bbbb2222',
      'https://img.example.com/poster.jpg': './_assets/cccc3333',
    }
    const out = rewriteHtmlRefs(SAMPLE_HTML, map, 'https://cdn.example.com/page.html')
    expect(out).toContain('src="./_assets/aaaa1111"')
    expect(out).toContain('href="./_assets/bbbb2222"')
    expect(out).toContain('src="./_assets/cccc3333"')
    // 未在 map 中的跨域 iframe 保留原样
    expect(out).toContain('iframe src="https://embed.other.com/x?id=1"')
  })

  it('does not rewrite links in the map', () => {
    const map: Record<string, string> = {
      'https://www.example.com/about': './_assets/deadbeef',
    }
    const out = rewriteHtmlRefs(SAMPLE_HTML, map, 'https://cdn.example.com/page.html')
    expect(out).toContain('href="https://www.example.com/about"')
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm test:run html`
Expected: FAIL — module '../html' not found。

- [ ] **Step 3: 安装 cheerio 类型（如果 Step 1 的 `pnpm add cheerio` 已自动带 types，可跳过）**

Run: `pnpm add -D @types/cheerio`
Expected: 已存在则跳过；不存在则添加。

- [ ] **Step 4: 实现 `html.ts`**

新建 `src/utils/cache-video/html.ts`：

```ts
/**
 * HTML 资源提取与 URL 改写 —— 用于 iframe HTML 缓存的"自包含"生成。
 *
 * 提取器用 cheerio 解析 DOM；改写器基于传入的 map 替换已知 URL。
 * 未在 map 中的 URL 保留原样（运行时回退在线）。
 */

import { load } from 'cheerio'

export type ResourceKind = 'script' | 'style' | 'image' | 'media' | 'iframe' | 'font' | 'other'
export type ResourceAttr = 'src' | 'href' | 'srcset' | 'poster' | 'inline-url'

export interface ResourceRef {
  attr: ResourceAttr
  rawUrl: string
  absoluteUrl: string
  kind: ResourceKind
}

const SKIP_SCHEMES = /^(javascript|data|mailto|about|blob):/i

function classify(tag: string): ResourceKind {
  if (tag === 'script') return 'script'
  if (tag === 'link' || tag === 'style') return 'style'
  if (tag === 'img') return 'image'
  if (tag === 'video' || tag === 'audio' || tag === 'source') return 'media'
  if (tag === 'iframe') return 'iframe'
  return 'other'
}

export function extractResourceRefs(html: string, baseUrl: string): ResourceRef[] {
  const $ = load(html)
  const refs: ResourceRef[] = []
  const seen = new Set<string>()

  const push = (ref: Omit<ResourceRef, 'absoluteUrl'> & { absoluteUrl?: string }) => {
    if (SKIP_SCHEMES.test(ref.rawUrl)) return
    if (ref.rawUrl.startsWith('#')) return
    try {
      const abs = new URL(ref.rawUrl, baseUrl).toString()
      if (seen.has(abs)) return
      seen.add(abs)
      refs.push({ ...ref, absoluteUrl: abs })
    }
    catch {
      // 解析失败：忽略
    }
  }

  $('script[src]').each((_, el) => {
    const v = $(el).attr('src')
    if (v) push({ attr: 'src', rawUrl: v, kind: 'script' })
  })

  $('link[href]').each((_, el) => {
    const v = $(el).attr('href')
    if (v) push({ attr: 'href', rawUrl: v, kind: 'style' })
  })

  $('img[src]').each((_, el) => {
    const v = $(el).attr('src')
    if (v) push({ attr: 'src', rawUrl: v, kind: 'image' })
  })

  $('video[src]').each((_, el) => {
    const v = $(el).attr('src')
    if (v) push({ attr: 'src', rawUrl: v, kind: 'media' })
  })

  $('video[poster]').each((_, el) => {
    const v = $(el).attr('poster')
    if (v) push({ attr: 'poster', rawUrl: v, kind: 'image' })
  })

  $('audio[src]').each((_, el) => {
    const v = $(el).attr('src')
    if (v) push({ attr: 'src', rawUrl: v, kind: 'media' })
  })

  $('source[src]').each((_, el) => {
    const v = $(el).attr('src')
    if (v) push({ attr: 'src', rawUrl: v, kind: classify($(el).prop('tagName')?.toLowerCase() || 'source') })
  })

  $('iframe[src]').each((_, el) => {
    const v = $(el).attr('src')
    if (v) push({ attr: 'src', rawUrl: v, kind: 'iframe' })
  })

  // inline style url(...)
  $('style').each((_, el) => {
    const css = $(el).html() || ''
    const re = /url\(\s*(['"]?)([^'")]+)\1\s*\)/g
    let m: RegExpExecArray | null
    while ((m = re.exec(css)) !== null) {
      push({ attr: 'inline-url', rawUrl: m[2], kind: 'image' })
    }
  })

  return refs
}

/**
 * 根据 url → localRelPath 映射改写 HTML 中的引用。
 * 仅替换在 map 中的 URL（精确字符串匹配）；未在 map 中的保持原样。
 */
export function rewriteHtmlRefs(html: string, urlMap: Record<string, string>, _baseUrl: string): string {
  // 顺序保证：长 URL 优先（避免部分匹配）
  const keys = Object.keys(urlMap).sort((a, b) => b.length - a.length)
  let out = html
  for (const url of keys) {
    const local = urlMap[url]
    // 替换出现在 attr="..." 或 attr='...' 中的精确 URL
    const escaped = url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const re = new RegExp(`(=["'])${escaped}(["'])`, 'g')
    out = out.replace(re, `$1${local}$2`)
  }
  return out
}
```

- [ ] **Step 5: 跑测试确认通过**

Run: `pnpm test:run html`
Expected: PASS — 7 个测试全部通过。

- [ ] **Step 6: 跑 type-check**

Run: `pnpm type-check`
Expected: 无错误。

- [ ] **Step 7: 提交**

```bash
git add src/utils/cache-video/html.ts src/utils/cache-video/__tests__/html.test.ts
git commit -m "feat(cache-video): add HTML resource extractor and rewriter"
```

---

## Task 5: probe.ts（HEAD 探测）

**Files:**
- Create: `src/utils/cache-video/probe.ts`

- [ ] **Step 1: 实现 `probe.ts`**

新建 `src/utils/cache-video/probe.ts`：

```ts
/**
 * URL 类型探测 —— 用 HEAD 请求 Content-Type 判定 m3u8 / html / unsupported。
 *
 * 仅 APP-PLUS 端有意义（H5 不缓存整个视频）。非 APP 端导出仍可调用但返回 unsupported。
 */

export type DetectedType = 'm3u8' | 'html' | 'unsupported'

// #ifdef APP-PLUS
declare const plus: any
// #endif

export async function headContentType(url: string): Promise<string | undefined> {
  // #ifdef APP-PLUS
  return new Promise<string | undefined>((resolve) => {
    const xhr = new plus.net.XMLHttpRequest()
    xhr.open('HEAD', url, true)
    xhr.onreadystatechange = () => {
      if (xhr.readyState === 4) {
        resolve(xhr.getResponseHeader('Content-Type') || undefined)
      }
    }
    xhr.onerror = () => resolve(undefined)
    xhr.send()
  })
  // #endif
}

export async function detectCacheType(playUrl: string, contentType?: string): Promise<DetectedType> {
  // 扩展名快速路径
  if (/\.m3u8(\?.*)?$/i.test(playUrl)) return 'm3u8'
  if (/\.html?(\?.*)?$/i.test(playUrl)) return 'html'

  if (contentType) {
    if (contentType.includes('application/vnd.apple.mpegurl')) return 'm3u8'
    if (contentType.startsWith('text/html')) return 'html'
    return 'unsupported'
  }

  // HEAD 探测
  const ct = await headContentType(playUrl)
  if (!ct) return 'unsupported'
  if (ct.includes('application/vnd.apple.mpegurl')) return 'm3u8'
  if (ct.startsWith('text/html')) return 'html'
  return 'unsupported'
}
```

- [ ] **Step 2: 跑 type-check**

Run: `pnpm type-check`
Expected: 无错误。`// #ifdef APP-PLUS` 在非 APP 构建时被剥离，`plus.net.XMLHttpRequest` 不可见。

- [ ] **Step 3: 提交**

```bash
git add src/utils/cache-video/probe.ts
git commit -m "feat(cache-video): add HEAD probe for content-type detection"
```

---

## Task 6: queue.ts（通用下载队列）

**Files:**
- Create: `src/utils/cache-video/queue.ts`

- [ ] **Step 1: 实现 `queue.ts`**

新建 `src/utils/cache-video/queue.ts`：

```ts
/**
 * 通用下载队列 —— 跨 m3u8 分片与 HTML 资源共用。
 *
 * 特性：
 * - 全局 concurrency=2
 * - 按 episodeKey 整体取消
 * - 单文件超时 30s，失败指数退避重试 3 次（1s/2s/4s）
 * - 暂停/恢复
 * - 不持久化（重启后任务丢失；store 用 `partial` 兜底）
 */

export interface DownloadJob {
  episodeKey: string
  url: string
  destPath: string             // plus.io 沙盒路径（不含 file://）
  onDone: (bytes: number) => void
  onError: (err: Error) => void
}

interface InternalJob extends DownloadJob {
  retries: number
  status: 'pending' | 'running' | 'done' | 'failed' | 'cancelled'
}

const MAX_CONCURRENCY = 2
const TIMEOUT_MS = 30000
const RETRY_DELAYS = [1000, 2000, 4000]

// #ifdef APP-PLUS
declare const plus: any
declare const uni: any
// #endif

function sleep(ms: number) {
  return new Promise<void>(r => setTimeout(r, ms))
}

async function downloadOnce(job: InternalJob): Promise<number> {
  // #ifdef APP-PLUS
  return new Promise<number>((resolve, reject) => {
    const task = uni.downloadFile({
      url: job.url,
      timeout: TIMEOUT_MS,
      success: (res: any) => {
        if (res.statusCode >= 200 && res.statusCode < 300 && res.tempFilePath) {
          // 移动到目标路径
          const fs = plus.io.resolveLocalFileSystemURL(res.tempFilePath, (entry: any) => {
            entry.moveTo(
              plus.io.resolveLocalFileSystemURL(job.destPath.replace(/\/[^/]+$/, '')),
              job.destPath.split('/').pop(),
              (newEntry: any) => {
                newEntry.getMetadata(
                  (meta: any) => resolve(meta.size || 0),
                  (err: any) => reject(new Error(`getMetadata failed: ${err.message || err}`)),
                )
              },
              (err: any) => reject(new Error(`moveTo failed: ${err.message || err}`)),
            )
          }, (err: any) => reject(new Error(`resolveLocalFileSystemURL failed: ${err.message || err}`)))
        }
        else {
          reject(new Error(`HTTP ${res.statusCode}`))
        }
      },
      fail: (err: any) => reject(new Error(err.errMsg || 'downloadFile failed')),
    })
    // 任务可能被外部取消
    if (task && typeof (task as any).abort === 'function') {
      ;(job as any)._abort = () => (task as any).abort()
    }
  })
  // #endif
  // 非 APP 端：不支持
  throw new Error('download not supported in this environment')
}

class DownloadQueueImpl {
  private jobs: InternalJob[] = []
  private active = 0
  private paused = false
  private cancelledKeys = new Set<string>()

  enqueue(job: DownloadJob): void {
    this.jobs.push({ ...job, retries: 0, status: 'pending' })
    this.tick()
  }

  cancel(episodeKey: string): void {
    this.cancelledKeys.add(episodeKey)
    for (const j of this.jobs) {
      if (j.episodeKey === episodeKey) {
        if (j.status === 'running' && (j as any)._abort) (j as any)._abort()
        j.status = 'cancelled'
      }
    }
    this.jobs = this.jobs.filter(j => j.episodeKey !== episodeKey)
  }

  pause(): void { this.paused = true }

  resume(): void {
    this.paused = false
    this.tick()
  }

  private async tick(): Promise<void> {
    if (this.paused) return
    while (this.active < MAX_CONCURRENCY) {
      const job = this.jobs.find(j => j.status === 'pending')
      if (!job) return
      job.status = 'running'
      this.active++
      this.runOne(job).finally(() => {
        this.active--
        this.tick()
      })
    }
  }

  private async runOne(job: InternalJob): Promise<void> {
    if (this.cancelledKeys.has(job.episodeKey) || job.status === 'cancelled') return
    try {
      const bytes = await downloadOnce(job)
      job.status = 'done'
      job.onDone(bytes)
    }
    catch (err) {
      if (this.cancelledKeys.has(job.episodeKey) || job.status === 'cancelled') return
      if (job.retries < RETRY_DELAYS.length) {
        await sleep(RETRY_DELAYS[job.retries])
        job.retries++
        job.status = 'pending'
        this.tick()
      }
      else {
        job.status = 'failed'
        job.onError(err as Error)
      }
    }
  }
}

export const downloadQueue = new DownloadQueueImpl()
```

- [ ] **Step 2: 跑 type-check**

Run: `pnpm type-check`
Expected: 无错误。

- [ ] **Step 3: 提交**

```bash
git add src/utils/cache-video/queue.ts
git commit -m "feat(cache-video): add download queue with concurrency and cancel"
```

---

## Task 7: video-cache Pinia store

**Files:**
- Create: `src/stores/video-cache.ts`

- [ ] **Step 1: 实现 store**

新建 `src/stores/video-cache.ts`：

```ts
import { defineStore } from 'pinia'

export type CacheStatus =
  | 'downloading'
  | 'completed'
  | 'partial'
  | 'corrupted'
  | 'failed'

export interface CachedEpisode {
  key: string
  siteId: string
  videoId: string
  videoName: string
  epIndex: number
  epName: string
  type: 'm3u8' | 'html'
  status: CacheStatus
  totalBytes: number
  cachedBytes: number
  segmentCount?: number
  downloadedSegments?: number
  startedAt: number
  updatedAt: number
  lastAccessedAt: number
  error?: string
}

export interface VideoCacheState {
  entries: Record<string, CachedEpisode>
  softLimitBytes: number
  showLimitWarning: boolean
  removedKeys: Array<{ key: string; removedAt: number }>
}

const DEFAULT_SOFT_LIMIT = 1024 * 1024 * 1024 // 1 GiB
const REMOVED_KEY_TTL_MS = 7 * 24 * 60 * 60 * 1000 // 7 days

function makeKey(siteId: string, videoId: string, epKey: string): string {
  return `${siteId}::${videoId}::${epKey}`
}

export const useVideoCacheStore = defineStore('video-cache', () => {
  const entries = ref<Record<string, CachedEpisode>>({})
  const softLimitBytes = ref(DEFAULT_SOFT_LIMIT)
  const showLimitWarning = ref(false)
  const removedKeys = ref<Array<{ key: string; removedAt: number }>>([])

  function lookup(siteId: string, videoId: string, epKey: string): CachedEpisode | undefined {
    return entries.value[makeKey(siteId, videoId, epKey)]
  }

  function upsert(entry: CachedEpisode): void {
    const k = makeKey(entry.siteId, entry.videoId, entry.key)
    entry.updatedAt = Date.now()
    entries.value[k] = entry
  }

  function remove(siteId: string, videoId: string, epKey: string): void {
    const k = makeKey(siteId, videoId, epKey)
    delete entries.value[k]
    removedKeys.value.push({ key: k, removedAt: Date.now() })
  }

  function clearAll(): void {
    entries.value = {}
    removedKeys.value = []
  }

  function setSoftLimit(bytes: number): void {
    softLimitBytes.value = bytes
  }

  function updateQuotaWarning(): void {
    const total = Object.values(entries.value).reduce((s, e) => s + e.cachedBytes, 0)
    showLimitWarning.value = total > softLimitBytes.value
  }

  function touchAccess(siteId: string, videoId: string, epKey: string): void {
    const e = lookup(siteId, videoId, epKey)
    if (e) e.lastAccessedAt = Date.now()
  }

  function pruneRemovedKeys(): void {
    const now = Date.now()
    removedKeys.value = removedKeys.value.filter(r => now - r.removedAt < REMOVED_KEY_TTL_MS)
  }

  function isRemoved(k: string): boolean {
    return removedKeys.value.some(r => r.key === k)
  }

  const totalBytes = computed(() =>
    Object.values(entries.value).reduce((s, e) => s + e.cachedBytes, 0),
  )

  return {
    entries,
    softLimitBytes,
    showLimitWarning,
    removedKeys,
    totalBytes,
    lookup,
    upsert,
    remove,
    clearAll,
    setSoftLimit,
    updateQuotaWarning,
    touchAccess,
    pruneRemovedKeys,
    isRemoved,
  }
}, {
  persist: true,
})
```

- [ ] **Step 2: 跑 type-check**

Run: `pnpm type-check`
Expected: 无错误。

- [ ] **Step 3: 提交**

```bash
git add src/stores/video-cache.ts
git commit -m "feat(video-cache): add Pinia store with persist"
```

---

## Task 8: 三个 composables

**Files:**
- Create: `src/composables/useVideoCache.ts`
- Create: `src/composables/useCacheQuota.ts`
- Create: `src/composables/useCachedVideoPlayer.ts`
- Create: `src/utils/cache-video/index.ts`

- [ ] **Step 1: 公共导出**

新建 `src/utils/cache-video/index.ts`：

```ts
export * from './paths'
export * from './probe'
export * from './m3u8'
export * from './html'
export { downloadQueue } from './queue'
```

- [ ] **Step 2: 实现 `useVideoCache.ts`**

新建 `src/composables/useVideoCache.ts`：

```ts
/**
 * 视频缓存入口 composable —— 给详情页/播放页/缓存页面使用。
 *
 * 责任：
 * - 启动下载（判定类型 → 创建目录 → 派发任务到 queue）
 * - 查询状态
 * - 删除单集
 * - 取消下载中
 *
 * 不直接触碰 plus.io 文件系统（除通过 queue 移动文件）。
 */

import { useVideoCacheStore } from '@/stores/video-cache'
import {
  detectCacheType,
  parseM3U8,
  rewriteM3U8,
  episodeDir,
  m3u8LocalManifestPath,
  m3u8SegmentPath,
  htmlLocalIndexPath,
  htmlAssetPath,
  assetHashForUrl,
  resolveAssetRelativePath,
  extractResourceRefs,
  rewriteHtmlRefs,
  downloadQueue,
} from '@/utils/cache-video'

// #ifdef APP-PLUS
declare const plus: any
declare const uni: any
// #endif

type DownloadInput = {
  siteId: string
  videoId: string
  videoName: string
  epIndex: number
  epName: string
  epKey: string
  playUrl: string
}

function ensureDir(path: string): Promise<void> {
  // #ifdef APP-PLUS
  return new Promise((resolve, reject) => {
    plus.io.resolveLocalFileSystemURL(
      path,
      () => resolve(),
      () => {
        // 不存在则创建
        plus.io.resolveLocalFileSystemURL(
          '_doc/',
          (root: any) => {
            const segs = path.replace(/^_doc\//, '').split('/')
            let cur = root
            const next = (i: number) => {
              if (i >= segs.length) {
                resolve()
                return
              }
              cur.getDirectory(
                segs[i],
                { create: true, exclusive: false },
                (dir: any) => { cur = dir; next(i + 1) },
                (err: any) => reject(new Error(`mkdir ${segs[i]} failed: ${err.message || err}`)),
              )
            }
            next(0)
          },
          (err: any) => reject(new Error(`resolve _doc failed: ${err.message || err}`)),
        )
      },
    )
  })
  // #endif
  return Promise.resolve()
}

async function writeTextFile(path: string, content: string): Promise<void> {
  // #ifdef APP-PLUS
  return new Promise((resolve, reject) => {
    plus.io.resolveLocalFileSystemURL(
      path,
      (entry: any) => {
        entry.createWriter(
          (writer: any) => {
            writer.onwrite = () => resolve()
            writer.onerror = (e: any) => reject(new Error(`write ${path} failed: ${e}`))
            writer.write(new Blob([content], { type: 'text/plain' }))
          },
          (err: any) => reject(new Error(`createWriter failed: ${err.message || err}`)),
        )
      },
      (err: any) => reject(new Error(`resolveLocalFileSystemURL ${path} failed: ${err.message || err}`)),
    )
  })
  // #endif
  return Promise.resolve()
}

export function useVideoCache() {
  const store = useVideoCacheStore()

  function isSupported(): boolean {
    // #ifdef APP-PLUS
    return true
    // #endif
    return false
  }

  async function download(input: DownloadInput): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (!isSupported()) return { ok: false, reason: '当前平台不支持视频缓存' }

    const existing = store.lookup(input.siteId, input.videoId, input.epKey)
    if (existing && (existing.status === 'downloading' || existing.status === 'completed')) {
      return { ok: false, reason: '已在缓存中' }
    }

    const detected = await detectCacheType(input.playUrl)
    if (detected === 'unsupported') return { ok: false, reason: '当前源不支持缓存' }

    // 创建占位 entry
    store.upsert({
      key: input.epKey,
      siteId: input.siteId,
      videoId: input.videoId,
      videoName: input.videoName,
      epIndex: input.epIndex,
      epName: input.epName,
      type: detected,
      status: 'downloading',
      totalBytes: 0,
      cachedBytes: 0,
      startedAt: Date.now(),
      updatedAt: Date.now(),
      lastAccessedAt: Date.now(),
    })

    try {
      if (detected === 'm3u8') {
        await downloadM3U8(input)
      }
      else {
        await downloadHtml(input)
      }
      store.updateQuotaWarning()
      return { ok: true }
    }
    catch (err) {
      const e = store.lookup(input.siteId, input.videoId, input.epKey)
      if (e) {
        e.status = 'failed'
        e.error = (err as Error).message
      }
      return { ok: false, reason: (err as Error).message }
    }
  }

  async function downloadM3U8(input: DownloadInput): Promise<void> {
    // 1. 抓取 m3u8 文本（uni.request 走文本路径，proxyUrl 适配）
    const res: any = await new Promise((resolve, reject) => {
      uni.request({ url: input.playUrl, success: resolve, fail: reject })
    })
    if (res.statusCode < 200 || res.statusCode >= 300) throw new Error(`m3u8 HTTP ${res.statusCode}`)
    const text: string = res.data
    const parsed = parseM3U8(text, input.playUrl)
    if (!parsed.isVOD) throw new Error('直播流不支持缓存')
    if (parsed.segments.some(s => s.hasKey)) throw new Error('加密流不支持缓存')
    if (parsed.segments.length === 0 || parsed.segments.length > 5000) throw new Error('段数异常')

    const dir = episodeDir(input.siteId, input.videoId, input.epKey, 'm3u8')
    await ensureDir(dir)
    await ensureDir(`${dir}/segments`)

    // 2. 入队分片
    let cachedBytes = 0
    let done = 0
    await new Promise<void>((resolve, reject) => {
      const total = parsed.segments.length
      parsed.segments.forEach((seg) => {
        const dest = m3u8SegmentPath(input.siteId, input.videoId, input.epKey, seg.index)
        downloadQueue.enqueue({
          episodeKey: input.epKey,
          url: seg.uri,
          destPath: dest,
          onDone: (bytes) => {
            cachedBytes += bytes
            done++
            const e = store.lookup(input.siteId, input.videoId, input.epKey)
            if (e) {
              e.cachedBytes = cachedBytes
              e.downloadedSegments = done
              e.segmentCount = total
            }
            if (done === total) resolve()
          },
          onError: (err) => reject(err),
        })
      })
    })

    // 3. 写本地 m3u8
    const manifest = rewriteM3U8(parsed, i => `segments/${String(i).padStart(5, '0')}.ts`)
    await writeTextFile(m3u8LocalManifestPath(input.siteId, input.videoId, input.epKey), manifest)

    // 4. 标完成
    const e = store.lookup(input.siteId, input.videoId, input.epKey)
    if (e) {
      e.status = 'completed'
      e.totalBytes = cachedBytes
      e.downloadedSegments = parsed.segments.length
      e.segmentCount = parsed.segments.length
    }
  }

  async function downloadHtml(input: DownloadInput): Promise<void> {
    // 1. 抓 HTML
    const res: any = await new Promise((resolve, reject) => {
      uni.request({ url: input.playUrl, success: resolve, fail: reject })
    })
    if (res.statusCode < 200 || res.statusCode >= 300) throw new Error(`HTML HTTP ${res.statusCode}`)
    if (typeof res.data !== 'string') throw new Error('响应不是 HTML 文本')
    if (res.data.length > 5 * 1024 * 1024) throw new Error('HTML 过大 (>5 MiB)')

    const refs = extractResourceRefs(res.data, input.playUrl)
    if (refs.length > 200) throw new Error('引用资源过多 (>200)')

    const dir = episodeDir(input.siteId, input.videoId, input.epKey, 'html')
    await ensureDir(dir)
    await ensureDir(`${dir}/_assets`)

    // 2. 入队资源抓取
    let cachedBytes = res.data.length
    let done = 0
    const urlMap: Record<string, string> = {}

    await new Promise<void>((resolve, reject) => {
      if (refs.length === 0) { resolve(); return }
      refs.forEach((ref) => {
        const hash = assetHashForUrl(ref.absoluteUrl)
        const dest = htmlAssetPath(input.siteId, input.videoId, input.epKey, hash)
        urlMap[ref.absoluteUrl] = resolveAssetRelativePath(hash)
        downloadQueue.enqueue({
          episodeKey: input.epKey,
          url: ref.absoluteUrl,
          destPath: dest,
          onDone: (bytes) => {
            cachedBytes += bytes
            done++
            const e = store.lookup(input.siteId, input.videoId, input.epKey)
            if (e) e.cachedBytes = cachedBytes
            if (done === refs.length) resolve()
          },
          onError: (err) => reject(err),
        })
      })
    })

    // 3. 改写并写 index.html
    const rewritten = rewriteHtmlRefs(res.data, urlMap, input.playUrl)
    await writeTextFile(htmlLocalIndexPath(input.siteId, input.videoId, input.epKey), rewritten)

    // 4. 标完成
    const e = store.lookup(input.siteId, input.videoId, input.epKey)
    if (e) {
      e.status = 'completed'
      e.totalBytes = cachedBytes
    }
  }

  function cancel(siteId: string, videoId: string, epKey: string): void {
    downloadQueue.cancel(epKey)
    const e = store.lookup(siteId, videoId, epKey)
    if (e) e.status = 'partial'
  }

  function removeOne(siteId: string, videoId: string, epKey: string): void {
    downloadQueue.cancel(epKey)
    const dir = episodeDir(siteId, videoId, epKey, store.lookup(siteId, videoId, epKey)?.type || 'm3u8')
    // 异步删目录（不阻塞 store）
    // #ifdef APP-PLUS
    plus.io.resolveLocalFileSystemURL(
      dir,
      (entry: any) => {
        entry.removeRecursively(
          () => { /* ok */ },
          (err: any) => console.warn('[video-cache] remove dir failed:', err.message || err),
        )
      },
      () => { /* 目录不存在也 ok */ },
    )
    // #endif
    store.remove(siteId, videoId, epKey)
  }

  function clearAll(): void {
    const root = '_doc/zplayer-cache-video'
    // #ifdef APP-PLUS
    plus.io.resolveLocalFileSystemURL(
      root,
      (entry: any) => {
        entry.removeRecursively(
          () => { /* ok */ },
          (err: any) => console.warn('[video-cache] clear all failed:', err.message || err),
        )
      },
      () => { /* 不存在也 ok */ },
    )
    // #endif
    store.clearAll()
  }

  return {
    isSupported,
    download,
    cancel,
    removeOne,
    clearAll,
  }
}
```

- [ ] **Step 3: 实现 `useCacheQuota.ts`**

新建 `src/composables/useCacheQuota.ts`：

```ts
import { useVideoCacheStore } from '@/stores/video-cache'
import { formatBytes } from '@/utils/cache'

export function useCacheQuota() {
  const store = useVideoCacheStore()

  const totalLabel = computed(() => formatBytes(store.totalBytes))
  const softLimitLabel = computed(() => formatBytes(store.softLimitBytes))

  function setSoftLimit(bytes: number): void {
    store.setSoftLimit(bytes)
    store.updateQuotaWarning()
  }

  return {
    totalLabel,
    softLimitLabel,
    showLimitWarning: computed(() => store.showLimitWarning),
    setSoftLimit,
  }
}
```

- [ ] **Step 4: 实现 `useCachedVideoPlayer.ts`**

新建 `src/composables/useCachedVideoPlayer.ts`：

```ts
import { useVideoCacheStore } from '@/stores/video-cache'
import { m3u8LocalManifestPath, htmlLocalIndexPath } from '@/utils/cache-video'

export type PlaybackSource = {
  type: 'hls' | 'webview' | 'online'
  url: string
  source: 'cache' | 'online'
  entryKey?: string
}

// #ifdef APP-PLUS
declare const plus: any
// #endif

export function useCachedVideoPlayer() {
  const store = useVideoCacheStore()

  function resolve(siteId: string, videoId: string, epKey: string, onlineUrl: string): PlaybackSource {
    // #ifdef APP-PLUS
    const entry = store.lookup(siteId, videoId, epKey)
    if (entry && entry.status === 'completed') {
      store.touchAccess(siteId, videoId, epKey)
      if (entry.type === 'm3u8') {
        const localPath = m3u8LocalManifestPath(siteId, videoId, epKey)
        return {
          type: 'hls',
          url: plus.io.convertLocalFileSystemURL(localPath),
          source: 'cache',
          entryKey: entry.key,
        }
      }
      else {
        const localPath = htmlLocalIndexPath(siteId, videoId, epKey)
        return {
          type: 'webview',
          url: plus.io.convertLocalFileSystemURL(localPath),
          source: 'cache',
          entryKey: entry.key,
        }
      }
    }
    // #endif
    return { type: 'hls', url: onlineUrl, source: 'online' }
  }

  return { resolve }
}
```

- [ ] **Step 5: 跑 type-check**

Run: `pnpm type-check`
Expected: 无错误。

- [ ] **Step 6: 提交**

```bash
git add src/composables/useVideoCache.ts src/composables/useCacheQuota.ts src/composables/useCachedVideoPlayer.ts src/utils/cache-video/index.ts
git commit -m "feat(cache-video): add composables and public exports"
```

---

## Task 9: 「我的 → 视频缓存」主页面

**Files:**
- Create: `src/pages-sub/my-video-cache/index.vue`
- Create: `src/pages-sub/my-video-cache/components/QuotaBar.vue`
- Create: `src/pages-sub/my-video-cache/components/CacheItem.vue`

- [ ] **Step 1: 创建 `QuotaBar.vue`**

新建 `src/pages-sub/my-video-cache/components/QuotaBar.vue`：

```vue
<script setup lang="ts">
import { useCacheQuota } from '@/composables/useCacheQuota'
import { useVideoCache } from '@/composables/useVideoCache'

const { totalLabel, softLimitLabel, showLimitWarning } = useCacheQuota()
const { setSoftLimit, clearAll } = useVideoCache()

const showLimitPicker = ref(false)
const presetLimits = [
  { label: '512 MB', value: 512 * 1024 * 1024 },
  { label: '1 GB', value: 1024 * 1024 * 1024 },
  { label: '2 GB', value: 2 * 1024 * 1024 * 1024 },
  { label: '5 GB', value: 5 * 1024 * 1024 * 1024 },
]

function onPickLimit(bytes: number) {
  setSoftLimit(bytes)
  showLimitPicker.value = false
}

async function onClearAll() {
  const { confirm } = await uni.showModal({
    title: '清空全部缓存',
    content: `将删除 ${totalLabel.value} 缓存，不可恢复。`,
    confirmText: '清空',
  })
  if (!confirm) return
  clearAll()
  uni.showToast({ title: '已清空', icon: 'none' })
}
</script>

<template>
  <view class="quota-bar">
    <view class="quota-row">
      <text class="quota-label">已用</text>
      <text class="quota-value">{{ totalLabel }} / {{ softLimitLabel }}</text>
      <view class="quota-edit" @tap="showLimitPicker = true">
        <wd-icon name="setting" size="14px" color="var(--zy-text-dim)" />
      </view>
    </view>
    <view v-if="showLimitWarning" class="quota-warning">
      缓存已超过软上限，建议手动清理
    </view>
    <view class="quota-clear" @tap="onClearAll">
      <wd-icon name="delete" size="16px" color="var(--zy-text-secondary)" />
      <text class="quota-clear-text">清空全部</text>
    </view>
  </view>

  <wd-action-sheet v-model="showLimitPicker" title="软上限设置">
    <view class="limit-picker">
      <view
        v-for="opt in presetLimits"
        :key="opt.value"
        class="limit-item"
        @tap="onPickLimit(opt.value)"
      >
        <text class="limit-label">{{ opt.label }}</text>
      </view>
    </view>
  </wd-action-sheet>
</template>

<style lang="scss" scoped>
.quota-bar {
  margin: 20rpx 32rpx;
  padding: 24rpx 28rpx;
  background: var(--zy-bg-card);
  border-radius: 16rpx;
  border: 1rpx solid var(--zy-border);
}
.quota-row {
  display: flex;
  align-items: center;
  gap: 16rpx;
}
.quota-label { font-size: 26rpx; color: var(--zy-text-secondary); }
.quota-value { flex: 1; font-size: 28rpx; color: var(--zy-text); font-weight: 600; }
.quota-edit { padding: 8rpx; }
.quota-warning {
  margin-top: 16rpx;
  padding: 12rpx 16rpx;
  background: rgba(232, 168, 56, 0.1);
  border: 1rpx solid rgba(232, 168, 56, 0.3);
  border-radius: 8rpx;
  font-size: 24rpx;
  color: var(--zy-accent);
}
.quota-clear {
  margin-top: 20rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8rpx;
  padding: 16rpx 0;
  border-top: 1rpx solid var(--zy-border);
}
.quota-clear-text { font-size: 26rpx; color: var(--zy-text-secondary); }
.limit-picker { padding: 0 32rpx; }
.limit-item { padding: 28rpx 0; border-bottom: 1rpx solid var(--zy-border); }
.limit-item:last-child { border-bottom: none; }
.limit-label { font-size: 28rpx; color: var(--zy-text); }
</style>
```

- [ ] **Step 2: 创建 `CacheItem.vue`**

新建 `src/pages-sub/my-video-cache/components/CacheItem.vue`：

```vue
<script setup lang="ts">
import type { CachedEpisode } from '@/stores/video-cache'
import { useVideoCache } from '@/composables/useVideoCache'
import { formatBytes } from '@/utils/cache'

const props = defineProps<{ entry: CachedEpisode }>()
const emit = defineEmits<{ (e: 'removed'): void }>()
const { removeOne } = useVideoCache()

const statusLabel = computed(() => {
  switch (props.entry.status) {
    case 'downloading': return '下载中'
    case 'completed': return '已缓存'
    case 'partial': return '部分下载'
    case 'corrupted': return '已损坏'
    case 'failed': return '下载失败'
    default: return ''
  }
})

const typeLabel = computed(() => props.entry.type === 'm3u8' ? 'HLS' : 'HTML')

async function onRemove() {
  const { confirm } = await uni.showModal({
    title: '删除缓存',
    content: `将删除「${props.entry.videoName} · ${props.entry.epName}」的本地缓存`,
    confirmText: '删除',
  })
  if (!confirm) return
  removeOne(props.entry.siteId, props.entry.videoId, props.entry.key)
  emit('removed')
}
</script>

<template>
  <view class="cache-item">
    <view class="cache-meta">
      <text class="cache-title">{{ entry.videoName }}</text>
      <text class="cache-ep">{{ entry.epName }}</text>
    </view>
    <view class="cache-info">
      <text class="cache-type">{{ typeLabel }}</text>
      <text class="cache-size">{{ formatBytes(entry.cachedBytes) }}</text>
      <text class="cache-status" :class="`status-${entry.status}`">{{ statusLabel }}</text>
    </view>
    <view class="cache-actions" @tap="onRemove">
      <wd-icon name="delete" size="20px" color="var(--zy-text-dim)" />
    </view>
  </view>
</template>

<style lang="scss" scoped>
.cache-item {
  display: flex;
  align-items: center;
  gap: 16rpx;
  padding: 24rpx 28rpx;
  border-bottom: 1rpx solid var(--zy-border);
  &:last-child { border-bottom: none; }
}
.cache-meta { flex: 1; display: flex; flex-direction: column; gap: 4rpx; min-width: 0; }
.cache-title { font-size: 28rpx; color: var(--zy-text); }
.cache-ep { font-size: 24rpx; color: var(--zy-text-dim); }
.cache-info { display: flex; align-items: center; gap: 12rpx; }
.cache-type {
  font-size: 20rpx; padding: 2rpx 8rpx;
  background: rgba(232, 168, 56, 0.15);
  color: var(--zy-accent);
  border-radius: 4rpx;
}
.cache-size { font-size: 22rpx; color: var(--zy-text-secondary); font-family: 'SF Mono', monospace; }
.cache-status { font-size: 22rpx; }
.status-downloading { color: var(--zy-accent); }
.status-completed { color: #4caf50; }
.status-failed, .status-corrupted { color: #f44336; }
.status-partial { color: var(--zy-text-dim); }
.cache-actions { padding: 12rpx; }
</style>
```

- [ ] **Step 3: 创建主页面 `index.vue`**

新建 `src/pages-sub/my-video-cache/index.vue`：

```vue
<script setup lang="ts">
import { useVideoCacheStore } from '@/stores/video-cache'

definePage({
  layout: 'default',
  style: { navigationBarTitleText: '视频缓存', navigationStyle: 'custom' },
})

const store = useVideoCacheStore()
const { statusBarHeight } = useStatusBar()

const sortedEntries = computed(() => {
  return Object.values(store.entries).sort((a, b) => b.lastAccessedAt - a.lastAccessedAt)
})

function onRemoved() {
  store.updateQuotaWarning()
}

onShow(() => { store.updateQuotaWarning() })
</script>

<template>
  <view class="page" :style="{ paddingTop: `${statusBarHeight + 12}px` }">
    <view class="header">
      <text class="title">视频缓存</text>
    </view>

    <QuotaBar @removed="onRemoved" />

    <view v-if="sortedEntries.length" class="list">
      <CacheItem
        v-for="entry in sortedEntries"
        :key="entry.key"
        :entry="entry"
        @removed="onRemoved"
      />
    </view>
    <view v-else class="empty">
      <text class="empty-text">还没有缓存</text>
      <text class="empty-hint">在详情页或播放页点"缓存"按钮下载</text>
    </view>
  </view>
</template>

<style lang="scss" scoped>
.page { min-height: 100vh; background: var(--zy-bg); }
.header { padding: 12rpx 32rpx 20rpx; }
.title { font-size: 44rpx; font-weight: 800; color: var(--zy-text); }
.list { margin: 0 32rpx; background: var(--zy-bg-card); border-radius: 16rpx; overflow: hidden; border: 1rpx solid var(--zy-border); }
.empty { padding: 120rpx 32rpx; display: flex; flex-direction: column; align-items: center; gap: 12rpx; }
.empty-text { font-size: 32rpx; color: var(--zy-text-secondary); }
.empty-hint { font-size: 24rpx; color: var(--zy-text-dim); }
</style>
```

- [ ] **Step 4: 跑 type-check**

Run: `pnpm type-check`
Expected: 无错误。`@uni-helper/vite-plugin-uni-pages` 会自动把 `pages-sub/my-video-cache/index.vue` 注册为路由。

- [ ] **Step 7: 提交**

```bash
git add src/pages-sub/my-video-cache/
git commit -m "feat(my-video-cache): add main page with QuotaBar and CacheItem"
```

---

## Task 10: 「我的」页面加入口

**Files:**
- Modify: `src/pages/my/index.vue:60-72`（在「外观」section 之前新增 section）

- [ ] **Step 1: 在「外观」section 之前插入「视频缓存」section**

打开 `src/pages/my/index.vue`，找到：

```html
    <view class="section">
      <view class="section-bar">
        <text class="section-label">外观</text>
      </view>
```

在它**之前**插入：

```html
    <view v-if="isCacheEnabled" class="section">
      <view class="section-bar">
        <text class="section-label">数据</text>
      </view>
      <view class="setting-row" @tap="goToVideoCache">
        <view class="setting-label-with-icon">
          <wd-icon name="video" size="20px" color="var(--zy-accent)" />
          <text class="setting-label">视频缓存</text>
        </view>
        <view class="setting-value">
          <text class="setting-val-dim">{{ videoCacheSize }}</text>
          <wd-icon name="arrow-right" size="14px" color="var(--zy-text-dim)" />
        </view>
      </view>
    </view>

```

- [ ] **Step 2: 在 `<script setup>` 末尾（`onMounted(refreshCacheSize)` 之后）追加**

```ts
// #ifdef APP-PLUS
const isCacheEnabled = true
// #endif
// #ifndef APP-PLUS
const isCacheEnabled = false
// #endif

const videoCacheSize = ref('--')

function goToVideoCache() {
  uni.navigateTo({ url: '/pages-sub/my-video-cache/index' })
}

onMounted(async () => {
  // #ifdef APP-PLUS
  const { useVideoCacheStore } = await import('@/stores/video-cache')
  const { formatBytes } = await import('@/utils/cache')
  const store = useVideoCacheStore()
  videoCacheSize.value = formatBytes(store.totalBytes)
  // #endif
})
```

- [ ] **Step 3: 跑 type-check**

Run: `pnpm type-check`
Expected: 无错误。

- [ ] **Step 4: 提交**

```bash
git add src/pages/my/index.vue
git commit -m "feat(my): add video cache entry"
```

---

## Task 11: 详情页加缓存按钮

**Files:**
- Modify: `src/pages-sub/detail/index.vue:276-`（Episodes 区域）

- [ ] **Step 1: 在 Episodes 列表项后追加缓存按钮**

打开 `src/pages-sub/detail/index.vue`，找到 Episodes 区域（搜索 `<!-- Episodes -->` 注释）。**保持原模板不变**，在每个集项的右侧加一个按钮。简化做法：在 `episodes` 列表渲染块**外面**加一行展示当前选中集的缓存状态。

找到 Episodes 区域的集列表项，**在每项右侧**（在 v-for 内部）追加一个图标按钮。具体操作：找到形如：

```html
<view v-for="ep in episodes" :key="ep.index" class="episode-item" ...>
  <text>... {{ ep.name }} ...</text>
</view>
```

在 `</view>` 之前追加：

```html
  <view class="ep-actions" @tap.stop="onCacheEpisode(ep)">
    <wd-icon :name="cacheIconFor(ep)" size="18px" :color="cacheColorFor(ep)" />
  </view>
```

（如项目原模板结构不同，按实际找到的最近 `</view>` 插入并适配。）

- [ ] **Step 2: 在 `<script setup>` 末尾追加缓存相关逻辑**

```ts
import { useVideoCache } from '@/composables/useVideoCache'
import { useVideoCacheStore } from '@/stores/video-cache'
import { deriveEpisodeKey } from '@/utils/cache-video'

const cache = useVideoCache()
const cacheStore = useVideoCacheStore()

function epKeyOf(ep: { index: number }): string {
  return deriveEpisodeKey({ epIndex: ep.index })
}

function cacheEntryOf(ep: { index: number }) {
  return cacheStore.lookup(siteStore.currentSiteId || '', detail.value?.id || '', epKeyOf(ep))
}

function cacheIconFor(ep: { index: number }): string {
  const e = cacheEntryOf(ep)
  if (!e) return 'download'
  if (e.status === 'downloading') return 'loading'
  if (e.status === 'completed') return 'check'
  return 'download'
}

function cacheColorFor(ep: { index: number }): string {
  const e = cacheEntryOf(ep)
  if (e?.status === 'completed') return 'var(--zy-accent)'
  return 'var(--zy-text-dim)'
}

async function onCacheEpisode(ep: { index: number; name: string; url: string }) {
  if (!detail.value) return
  const supported = cache.isSupported()
  if (!supported) {
    uni.showToast({ title: '仅 APP 端支持', icon: 'none' })
    return
  }
  const result = await cache.download({
    siteId: siteStore.currentSiteId || '',
    videoId: detail.value.id,
    videoName: detail.value.name || '',
    epIndex: ep.index,
    epName: ep.name,
    epKey: epKeyOf(ep),
    playUrl: ep.url,
  })
  uni.showToast({ title: result.ok ? '已加入下载' : result.reason, icon: 'none' })
}
```

- [ ] **Step 3: 在 `<style scoped>` 中加 `.ep-actions` 样式**

找到 `/* Episodes */` 注释块，**末尾**追加：

```scss
.ep-actions {
  padding: 12rpx;
  flex-shrink: 0;
}
```

- [ ] **Step 4: 跑 type-check + 手动验证**

Run: `pnpm type-check`
Expected: 无错误。

Run: `pnpm dev:h5`（仅 H5 端验证编译通过；APP 端真机测见 Task 14）

Expected: 详情页能正常打开，按钮在 H5 上也会出现但点击会提示"仅 APP 端支持"。

- [ ] **Step 5: 提交**

```bash
git add src/pages-sub/detail/index.vue
git commit -m "feat(detail): add per-episode cache button"
```

---

## Task 12: 播放页加「缓存此集」菜单项

**Files:**
- Modify: `src/pages-sub/player/index.vue`（找到「⋯」菜单区域）

- [ ] **Step 1: 在菜单中追加「缓存此集」**

打开 `src/pages-sub/player/index.vue`，找到「⋯」菜单（通常在 `<wd-dropdown>` / `<wd-popover>` / `<view class="more-menu">` 之类）。**保持原菜单结构**，在其中追加一项：

```html
<view class="menu-item" @tap="onCacheCurrent">
  <wd-icon name="download" size="18px" color="var(--zy-text)" />
  <text class="menu-text">缓存此集</text>
</view>
```

（如项目原菜单项是数组驱动的 `v-for`，改在数组里 push 一项；最终渲染结构按项目实际风格走。）

- [ ] **Step 2: 在 `<script setup>` 末尾追加**

```ts
import { useVideoCache } from '@/composables/useVideoCache'
import { deriveEpisodeKey } from '@/utils/cache-video'

const cache = useVideoCache()

async function onCacheCurrent() {
  if (!currentEpisode.value) return
  const result = await cache.download({
    siteId: siteStore.currentSiteId || '',
    videoId: currentEpisode.value.videoId,
    videoName: currentEpisode.value.videoName,
    epIndex: currentEpisode.value.epIndex,
    epName: currentEpisode.value.epName,
    epKey: deriveEpisodeKey({ epIndex: currentEpisode.value.epIndex }),
    playUrl: currentEpisode.value.playUrl,
  })
  uni.showToast({ title: result.ok ? '已加入下载' : result.reason, icon: 'none' })
}
```

> `currentEpisode` 的实际变量名 / 形状以 player/index.vue 现状为准。**实施时根据代码调整字段**（保持 cache.download 输入 schema 不变）。

- [ ] **Step 3: 跑 type-check**

Run: `pnpm type-check`
Expected: 无错误。

- [ ] **Step 4: 提交**

```bash
git add src/pages-sub/player/index.vue
git commit -m "feat(player): add cache-this-episode menu item"
```

---

## Task 13: App.vue 启动时触发 reconcileOnBoot

**Files:**
- Modify: `src/App.vue`（在 `<script setup>` 末尾追加）

- [ ] **Step 1: 实现 `reconcileOnBoot`**

打开 `src/App.vue`，在 `<script setup>` 末尾追加：

```ts
import { onLaunch } from '@dcloudio/uni-app'
import { useVideoCacheStore } from '@/stores/video-cache'

async function reconcileOnBoot() {
  // #ifdef APP-PLUS
  const store = useVideoCacheStore()
  store.pruneRemovedKeys()
  const declare = plus.io as any
  if (!declare?.resolveLocalFileSystemURL) return

  const checkDir = (path: string): Promise<boolean> =>
    new Promise((resolve) => {
      declare.resolveLocalFileSystemURL(
        path,
        () => resolve(true),
        () => resolve(false),
      )
    })

  for (const entry of Object.values(store.entries)) {
    const dir = entry.type === 'm3u8'
      ? `_doc/zplayer-cache-video/m3u8/${entry.siteId}/${entry.videoId}/${entry.key}`
      : `_doc/zplayer-cache-video/html/${entry.siteId}/${entry.videoId}/${entry.key}`
    const exists = await checkDir(dir)
    if (!exists && entry.status === 'completed') {
      entry.status = 'corrupted'
    }
    else if (exists) {
      entry.lastAccessedAt = Date.now()
    }
  }
  store.updateQuotaWarning()
  // #endif
}

onLaunch(() => {
  // 异步执行，不阻塞启动
  reconcileOnBoot().catch((e) => console.warn('[video-cache] reconcile failed:', e))
})
```

- [ ] **Step 2: 跑 type-check**

Run: `pnpm type-check`
Expected: 无错误。

- [ ] **Step 3: 提交**

```bash
git add src/App.vue
git commit -m "feat(app): reconcile video cache on launch"
```

---

## Task 14: 手动验证（真机 + H5 占位）

> 此 task 不写代码，**纯手动验证**。每条 check 完在 `[ ]` 勾选。

**Files:** 无

- [ ] **H5 编译通过**

Run: `pnpm dev:h5`
Expected: 编译无错；H5 详情页缓存按钮存在但点击提示"仅 APP 端支持"。

- [ ] **H5 类型检查**

Run: `pnpm type-check && pnpm lint`
Expected: 无错误。

- [ ] **Vitest 全部通过**

Run: `pnpm test:run`
Expected: 27 个测试全部通过（paths:11 + m3u8:9 + html:7）。

- [ ] **APP 真机测：详情页点缓存（m3u8 源）**

预期：
1. 点缓存按钮 → toast "已加入下载"
2. 「我的 → 视频缓存」页出现该项，状态"下载中"
3. 进度推进直至"已缓存"
4. 杀进程冷启动 → 重进详情 → 状态保持"已缓存"
5. 点击进入播放页 → 走本地 m3u8（不发起新网络请求，可用 Charles/Stream 验证）

- [ ] **APP 真机测：iframe HTML 源**

预期：同 m3u8 流程，type 标签显示 HTML；播放页切换 `<web-view>` 加载本地文件。

- [ ] **APP 真机测：软上限警告**

在「我的 → 视频缓存」顶部把软上限改到 1 MB，缓存 → 警告条出现。

- [ ] **APP 真机测：拒绝场景**

- 加密 m3u8 源：按钮应提示不支持
- 直播流源：按钮应提示不支持

- [ ] **APP 真机测：删除**

单条删除 + 二次确认；清空全部 + 二次确认。删除后 store 不再包含该条；同集重新点缓存能正常下载。

- [ ] **iOS 真机**

iOS Safari WebView 加载本地 m3u8 正常播放。

- [ ] **Android 真机（至少 2 个 API 等级）**

API 21+ 上 plus.io 行为一致。

- [ ] **弱网 / 飞行模式**

缓存后飞行模式杀进程，重进 → 仍能打开本地缓存。

- [ ] **提交验证记录**

```bash
git log --oneline | head -20
```

确认 14 个 task 全部 commit 后，append 验证记录：

```bash
echo "## 手动验证完成 $(date -I)" >> docs/superpowers/plans/2026-06-15-video-cache-verify.md
git add docs/superpowers/plans/2026-06-15-video-cache-verify.md
git commit -m "docs: mark video cache plan manual verification complete"
```

---

## 已知不在本 plan 范围

- ❌ LRU 自动清理（spec 明确不做）
- ❌ 跨设备同步
- ❌ 加密 m3u8 / 直播流（整集拒绝）
- ❌ 跨域 iframe HTML（保留原样）
- ❌ Vitest 覆盖 queue / probe / store（依赖 plus.io，手动测）
- ❌ 全项目启用 vitest（仅本模块 utils）
