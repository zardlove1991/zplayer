# WebDAV 媒体墙实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 给桌面端 WebDAV 浏览加海报墙视图（sidecar → TMDB → 抽帧 → 图标）与空目录隐藏，默认启用。

**Architecture:** 纯函数（文件名解析、目录探测）与 DOM 能力（抽帧）分层；composable 负责每张卡的取图状态机、队列与代际取消；卡片组件只渲染并上报可见/图片错误；LocalPlay 负责视图切换、探测调度与缓存接线。代理层（Electron + Tauri）补 CORS 以允许 canvas 读帧。

**Tech Stack:** Vue 3 `<script setup>` + TypeScript、Vitest + happy-dom、Naive UI、Electron Node/undici、Tauri/Rust reqwest。

**Spec:** `docs/superpowers/specs/2026-12-04-webdav-media-wall-design.md`

## Global Constraints

- 只改 `packages/desktop-ui` 与 `apps/desktop`、`apps/desktop-tauri` 的 WebDAV 相关代码；不动 mobile/tv/DriveTab。
- 不新增运行时依赖；TMDB 复用 `@zplayer/shared/video::tmdbSearch`。
- 代码注释用中文（项目约定）。
- localStorage 键必须逐字使用：`zplayer:dav:view-mode`、`zplayer:dav:show-empty`、`zplayer:dav:dir-videos:v1`。
- 探测常量：深度 3、单目录 12 次、全局 120 次、并发 3、`none` 缓存 24h、`unknown` 缓存 10min。
- 抽帧格式白名单：`.mp4 .m4v .webm .mov`；超时 15s；画布 320×180、JPEG 质量 0.72。
- 取图优先级：sidecar（同名图）→ `poster/folder/cover` → TMDB 海报 → 抽帧 → 图标。
- 卡片主标题始终用文件名；TMDB 只贡献海报、年份、评分。
- 失败一律降级，不弹错误、不阻塞浏览；换目录/切 tab 后旧结果不得回填。

## Review Focus

- `电影/片名/Season 1/...` 超过 3 层：不得判 `none` 隐藏，必须 `unknown` 并展示（Task 2）。
- 大目录预算被吃光：`unknown` 10 分钟后可重探，`none` 24h 内不重扫（Task 2）。
- 用户快速点进另一个目录：旧 TMDB/抽帧结果不得贴到新目录卡片（Task 4）。
- sidecar/海报 URL 401/404：卡片必须继续降级而不是永远骨架（Task 4、Task 5）。
- Tauri 壳抽帧：代理缺少 CORS 时 canvas 必然失败，双壳都要加头（Task 3）。
- 文件名含年份/季集/质量标签：解析不能把 `S01E03`、`2160p` 当成片名（Task 1）。

---

### Task 1: 文件名解析与 sidecar 选择

**Files:**
- Create: `packages/desktop-ui/src/utils/dav-media.ts`
- Test: `packages/desktop-ui/src/utils/dav-media.test.ts`

**Interfaces:**
- Consumes: `WebDAVDirEntry`（`@/utils/webdav`，仅类型）。
- Produces:
  - `parseMediaName(filename: string): { title: string; year?: string }`
  - `THUMB_VIDEO_EXTENSIONS: ReadonlySet<string>`
  - `isThumbableVideo(name: string): boolean`
  - `pickSidecarImage(videoName: string, siblings: WebDAVDirEntry[]): WebDAVDirEntry | null`

- [ ] **Step 1: 写失败测试**

```ts
// packages/desktop-ui/src/utils/dav-media.test.ts
import { describe, expect, it } from 'vitest'
import { isThumbableVideo, parseMediaName, pickSidecarImage } from './dav-media'

const entry = (name: string, isDir = false) => ({
  href: `/${name}`, name, isDir,
}) as any

describe('parseMediaName', () => {
  it('电影：年份后全部截断', () => {
    expect(parseMediaName('Interstellar.2014.2160p.BluRay.x265.mkv'))
      .toEqual({ title: 'Interstellar', year: '2014' })
  })
  it('剧集：SxxExx 与质量标签不算片名', () => {
    expect(parseMediaName('怪奇物语.S01E03.1080p.WEB-DL.mp4'))
      .toEqual({ title: '怪奇物语' })
  })
  it('中文名 + 年份 + 国语中字', () => {
    expect(parseMediaName('让子弹飞 2010 国语中字.mp4'))
      .toEqual({ title: '让子弹飞', year: '2010' })
  })
  it('无年份：整名作片名', () => {
    expect(parseMediaName('家庭录像.mp4')).toEqual({ title: '家庭录像' })
  })
})

describe('sidecar', () => {
  it('同名图片优先（大小写不敏感）', () => {
    expect(pickSidecarImage('A.mp4', [entry('a.jpg'), entry('poster.jpg')])?.name).toBe('a.jpg')
  })
  it('跳过目录项；同名图缺失时按 poster→folder→cover 顺序', () => {
    const dir = { href: '/A.jpg/', name: 'A.jpg', isDir: true } as any
    expect(pickSidecarImage('A.mp4', [dir])).toBeNull()
    expect(pickSidecarImage('A.mp4', [entry('cover.webp'), entry('folder.png')])?.name).toBe('folder.png')
  })
})

describe('isThumbableVideo', () => {
  it('只放行 <video> 能解码的格式', () => {
    expect(isThumbableVideo('A.MP4')).toBe(true)
    expect(isThumbableVideo('A.mkv')).toBe(false)
    expect(isThumbableVideo('A.avi')).toBe(false)
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd packages/desktop-ui && npx vitest run src/utils/dav-media.test.ts`
Expected: FAIL，`Failed to resolve import './dav-media'`。

- [ ] **Step 3: 实现 `dav-media.ts`**

规则（实现时按此顺序）：去扩展名 → `.`/`_`/`-` 归一空格 → 截断季集标记
（`S\d{1,2}E\d{1,3}`、`第\s*\d+\s*[季集]`、`EP?\d+`、`\b\d{1,3}x\d{1,3}\b`）→
匹配第一个独立 4 位年份（`19xx/20xx`）并截断 → 去噪关键词
（`2160p|1080p|720p|4k|x264|x265|h264|h265|hevc|av1|web-?dl|bluray|hdtv|remux|hdr|dv|dolby|国语|粤语|英语|中字|字幕|完整版|未删减` 等，
大小写不敏感）→ 去首尾标点与空白；结果不足 2 字符则回退文件名主干。

`pickSidecarImage`：先找 `stem.ext`（图片扩展名 `.jpg .jpeg .png .webp`，大小写不敏感），
再按 `poster`、`folder`、`cover` 顺序找同名基名图片；跳过目录项；返回条目本身。

- [ ] **Step 4: 跑测试确认通过**

Run: `cd packages/desktop-ui && npx vitest run src/utils/dav-media.test.ts`
Expected: PASS（7 tests）。

- [ ] **Step 5: 提交**

```bash
git add packages/desktop-ui/src/utils/dav-media.ts packages/desktop-ui/src/utils/dav-media.test.ts
git commit -m "feat(desktop-ui): WebDAV 媒体文件名解析与 sidecar 选择"
```

---

### Task 2: 空目录探测与缓存

**Files:**
- Create: `packages/desktop-ui/src/utils/dav-content-probe.ts`
- Test: `packages/desktop-ui/src/utils/dav-content-probe.test.ts`

**Interfaces:**
- Consumes: `WEBDAV_VIDEO_EXTENSIONS`（`@/utils/webdav`）。
- Produces:
  - `type DavVideoState = 'has' | 'none' | 'unknown'`
  - `createVideoProbe(opts: VideoProbeOptions): { probe(dirs: string[]): Promise<Map<string, DavVideoState>> }`
  - `DAV_PROBE_CACHE_KEY`、`readProbeCache(accId)`、`saveProbeCache(accId, entries)`
  - `isProbeCacheFresh(entry: { has: boolean | null; at: number }, now?: number): boolean`
  - 常量 `PROBE_NONE_TTL_MS = 86_400_000`、`PROBE_UNKNOWN_TTL_MS = 600_000`

`VideoProbeOptions` 精确形状：

```ts
export interface ProbeListEntry { href: string; name: string; isDir: boolean }
export interface VideoProbeOptions {
  list: (path: string) => Promise<ProbeListEntry[]>
  maxDepth?: number       // 3
  perDirBudget?: number   // 12
  totalBudget?: number    // 120
  concurrency?: number    // 3
  isCancelled?: () => boolean
}
export interface DavProbeCacheEntry { has: boolean | null; at: number }
```

- [ ] **Step 1: 写失败测试**

```ts
// packages/desktop-ui/src/utils/dav-content-probe.test.ts
// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { createVideoProbe, isProbeCacheFresh, readProbeCache, saveProbeCache } from './dav-content-probe'

const file = (name: string, isDir = false) => ({ href: `/${name}`, name, isDir })
const tree: Record<string, any[]> = {
  '/': [file('A', true), file('B', true)],
  '/A': [file('a.mkv')],
  '/B': [file('C', true)],
  '/B/C': [file('doc.pdf')],
}
const makeList = (calls: string[] = []) => async (path: string) => {
  calls.push(path)
  return tree[path] ?? []
}

beforeEach(() => localStorage.clear())

describe('createVideoProbe', () => {
  it('任意深度命中有视频 → has', async () => {
    const probe = createVideoProbe({ list: makeList() })
    const r = await probe.probe(['/A'])
    expect(r.get('/A')).toBe('has')
  })

  it('完整枚举无视频 → none', async () => {
    const probe = createVideoProbe({ list: makeList() })
    const r = await probe.probe(['/B'])
    expect(r.get('/B')).toBe('none')
  })

  it('触到深度上限 → unknown（不能误藏深目录）', async () => {
    const deep: Record<string, any[]> = {
      '/X': [file('Y', true)],
      '/X/Y': [file('Z', true)],
      '/X/Y/Z': [file('W', true)],
      '/X/Y/Z/W': [file('movie.mkv')],
    }
    const probe = createVideoProbe({ list: async p => deep[p] ?? [], maxDepth: 2 })
    expect((await probe.probe(['/X'])).get('/X')).toBe('unknown')
  })

  it('单目录预算耗尽 → unknown', async () => {
    const wide: Record<string, any[]> = { '/W': Array.from({ length: 20 }, (_, i) => file(`D${i}`, true)) }
    wide['/W'].forEach((_, i) => { wide[`/W/D${i}`] = [file(`d${i}.pdf`)] })
    const probe = createVideoProbe({ list: async p => wide[p] ?? [], perDirBudget: 3 })
    expect((await probe.probe(['/W'])).get('/W')).toBe('unknown')
  })

  it('全局预算在多目录间共享', async () => {
    const calls: string[] = []
    const probe = createVideoProbe({ list: makeList(calls), totalBudget: 2 })
    const r = await probe.probe(['/A', '/B'])
    expect(calls.length).toBeLessThanOrEqual(2)
    expect(r.get('/B')).toBe('unknown')
  })

  it('取消后返回 unknown', async () => {
    const probe = createVideoProbe({ list: makeList(), isCancelled: () => true })
    expect((await probe.probe(['/A'])).get('/A')).toBe('unknown')
  })
})

describe('probe cache', () => {
  it('none 缓存 24h、unknown 缓存 10min', () => {
    const now = Date.now()
    expect(isProbeCacheFresh({ has: false, at: now }, now)).toBe(true)
    expect(isProbeCacheFresh({ has: false, at: now - 86_400_001 }, now)).toBe(false)
    expect(isProbeCacheFresh({ has: null, at: now - 599_000 }, now)).toBe(true)
    expect(isProbeCacheFresh({ has: null, at: now - 600_001 }, now)).toBe(false)
  })
  it('按账号持久化与读回', () => {
    saveProbeCache('acc1', { '/A': { has: false, at: 1 } })
    expect(readProbeCache('acc1')).toEqual({ '/A': { has: false, at: 1 } })
    expect(readProbeCache('acc2')).toEqual({})
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd packages/desktop-ui && npx vitest run src/utils/dav-content-probe.test.ts`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现探测调度**

算法（按此实现）：

1. 共享计数器 `spent = 0`；每个输入目录维护自己的 `dirSpent`，以及待探测目录队列。
2. **第一轮**：对每个输入目录各做一次 `list(path)`（受全局/单目录预算限制）。
   有视频 → `has`；无子目录 → `none`；否则进入第二轮队列。
3. **第二轮起**：BFS 子目录，深度从输入目录计（输入目录为深度 0，上限 `maxDepth`）。
   任一层命中视频 → 该输入目录 `has`，并停止它的后续任务。
   深度定义：输入目录本身算 0；列出它得到深度 1 的子目录；深度等于 `maxDepth` 的
   目录仍会被列出并检查其直接文件，但不再进入它的子目录——此时若该目录还有子目录
   且未命中视频，结果必须为 `unknown`（不能判 `none`）。
4. 判定：只有该输入目录的整棵子树在深度/预算内**完整**枚举且无视频才 `none`；
   遇到深度截断、预算耗尽、`isCancelled()`、或任一子任务 `unknown` → `unknown`。
5. 并发：用任务队列 + `concurrency` 个 worker 同时消费，任务优先级为「第一轮 > 第二轮」，
   保证每个目录先拿到一次机会，不被第一个大目录吃光全局预算。
6. 每次 `list` 调用前检查 `spent < totalBudget && dirSpent < perDirBudget && !isCancelled()`。

缓存函数：JSON 存 `localStorage[DAV_PROBE_CACHE_KEY]`，形状
`{ [accId]: Record<path, DavProbeCacheEntry> }`；写回时超过 200 条按 `at` 最旧淘汰；
读写失败静默返回空/忽略。

- [ ] **Step 4: 跑测试确认通过**

Run: `cd packages/desktop-ui && npx vitest run src/utils/dav-content-probe.test.ts`
Expected: PASS（8 tests）。

- [ ] **Step 5: 提交**

```bash
git add packages/desktop-ui/src/utils/dav-content-probe.ts packages/desktop-ui/src/utils/dav-content-probe.test.ts
git commit -m "feat(desktop-ui): WebDAV 空目录探测（限深限次 + 缓存）"
```

---

### Task 3: 抽帧能力与代理 CORS

**Files:**
- Create: `packages/desktop-ui/src/utils/dav-frame.ts`
- Test: `packages/desktop-ui/src/utils/dav-frame.test.ts`
- Modify: `apps/desktop/electron/webdav-media-service.js:48-55`
- Modify: `apps/desktop-tauri/src-tauri/src/media_cmd.rs:363-371`

**Interfaces:**
- Produces:
  - `clampSeekTime(duration: number): number`
  - `extractVideoFrame(src: string, opts?: { timeoutMs?: number }): Promise<string | null>`

- [ ] **Step 1: 写失败测试（纯函数部分）**

```ts
// packages/desktop-ui/src/utils/dav-frame.test.ts
import { describe, expect, it } from 'vitest'
import { clampSeekTime } from './dav-frame'

describe('clampSeekTime', () => {
  it('取 15% 时长，夹在 3–30 秒', () => {
    expect(clampSeekTime(10)).toBe(3)
    expect(clampSeekTime(100)).toBe(15)
    expect(clampSeekTime(1000)).toBe(30)
    expect(clampSeekTime(0)).toBe(3)
    expect(clampSeekTime(Number.NaN)).toBe(3)
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd packages/desktop-ui && npx vitest run src/utils/dav-frame.test.ts`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现 `dav-frame.ts`**

`clampSeekTime` 按测试实现。`extractVideoFrame`：

- 创建 `document.createElement('video')`，设置 `muted = true`、
  `preload = 'metadata'`、`crossOrigin = 'anonymous'`（**必须在设置 `src` 之前**）。
- `loadedmetadata` → `currentTime = clampSeekTime(duration)`；
  `seeked`（无 `requestVideoFrameCallback` 时）或 `requestVideoFrameCallback` 回调里
  画到 320×180 canvas，`toDataURL('image/jpeg', 0.72)`。
- `error`、超时（默认 15000ms）或 `toDataURL` 抛异常 → resolve `null`。
- 结束（成功/失败）都清空 `src`、`load()`、移除节点。

- [ ] **Step 4: 给两个本地代理加 CORS**

Electron `webdav-media-service.js` 的 `respHeaders` 增加：

```js
'Access-Control-Allow-Origin': '*',
```

Tauri `media_cmd.rs::serve_dav` 的 `headers` 向量增加：

```rust
("Access-Control-Allow-Origin", "*".into()),
```

（仅 127.0.0.1 + token + 路径前缀校验，放开 CORS 风险受控。）

- [ ] **Step 5: 跑测试与静态检查**

Run: `cd packages/desktop-ui && npx vitest run src/utils/dav-frame.test.ts`
Expected: PASS。

Run: `cd packages/desktop-ui && npx vue-tsc --noEmit`
Expected: 无错误。

Run: `cd apps/desktop-tauri/src-tauri && cargo check`（工具链缺失则记录跳过）
Expected: 编译通过。

- [ ] **Step 6: 提交**

```bash
git add packages/desktop-ui/src/utils/dav-frame.ts packages/desktop-ui/src/utils/dav-frame.test.ts apps/desktop/electron/webdav-media-service.js apps/desktop-tauri/src-tauri/src/media_cmd.rs
git commit -m "feat(desktop-ui): WebDAV 首帧抽取 + 双壳代理 CORS"
```

---

### Task 4: 每卡取图状态机与队列

**Files:**
- Create: `packages/desktop-ui/src/composables/useDavMediaWall.ts`
- Test: `packages/desktop-ui/src/composables/useDavMediaWall.test.ts`

**Interfaces:**
- Consumes: `parseMediaName`、`pickSidecarImage`、`isThumbableVideo`（Task 1）；
  `extractVideoFrame`（Task 3）。
- Produces:

```ts
export type WallImageKind = 'sidecar' | 'poster' | 'frame'
export interface WallMediaInfo {
  state: 'pending' | 'ready' | 'icon'
  imageUrl?: string
  imageKind?: WallImageKind
  year?: string
  vote?: number
}
export interface MediaWallDeps {
  proxyUrl: (fullPath: string) => string
  getApiKey: () => string
  tmdb?: (key: string, title: string, year?: string) => Promise<{ posterUrl?: string; year?: string; voteAverage?: number } | null>
  extractFrame?: (src: string) => Promise<string | null>
}
export function useDavMediaWall(deps: MediaWallDeps): {
  /** 深响应式 Map：外部改 info 字段（state/imageUrl）需要触发卡片重渲染 */
  infos: Map<string, WallMediaInfo>
  request: (video: WebDAVDirEntry, siblings: WebDAVDirEntry[]) => void
  markImageFailed: (href: string) => void
  reset: () => void
}
```

- [ ] **Step 1: 写失败测试**

```ts
// packages/desktop-ui/src/composables/useDavMediaWall.test.ts
// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { useDavMediaWall } from './useDavMediaWall'

const video = { href: '/A.mp4', name: 'A.2014.1080p.mp4', isDir: false } as any
const sidecar = { href: '/A.jpg', name: 'A.jpg', isDir: false } as any
const flush = () => new Promise(r => setTimeout(r, 0))

describe('useDavMediaWall', () => {
  it('sidecar 立即生效，不查 TMDB', async () => {
    const tmdb = vi.fn()
    const wall = useDavMediaWall({ proxyUrl: p => `proxy:${p}`, getApiKey: () => 'k', tmdb })
    wall.request(video, [sidecar])
    expect(wall.infos.get('/A.mp4')).toMatchObject({ state: 'ready', imageUrl: 'proxy:/A.jpg', imageKind: 'sidecar' })
    expect(tmdb).not.toHaveBeenCalled()
  })

  it('无 sidecar 时补 TMDB 海报（w342）', async () => {
    const wall = useDavMediaWall({
      proxyUrl: p => `proxy:${p}`,
      getApiKey: () => 'k',
      tmdb: async () => ({ posterUrl: 'https://image.tmdb.org/t/p/w185/x.jpg', year: '2014', voteAverage: 8.7 }),
    })
    wall.request(video, [])
    await flush()
    expect(wall.infos.get('/A.mp4')).toMatchObject({ imageUrl: 'https://image.tmdb.org/t/p/w342/x.jpg', year: '2014', vote: 8.7 })
  })

  it('TMDB 无结果 → 抽帧', async () => {
    const wall = useDavMediaWall({
      proxyUrl: p => `proxy:${p}`,
      getApiKey: () => 'k',
      tmdb: async () => null,
      extractFrame: async () => 'data:image/jpeg;base64,xx',
    })
    wall.request(video, [])
    await flush()
    expect(wall.infos.get('/A.mp4')).toMatchObject({ state: 'ready', imageKind: 'frame' })
  })

  it('全部失败 → 图标态', async () => {
    const wall = useDavMediaWall({ proxyUrl: p => `proxy:${p}`, getApiKey: () => '', extractFrame: async () => null })
    wall.request(video, [])
    await flush()
    expect(wall.infos.get('/A.mp4')?.state).toBe('icon')
  })

  it('海报加载失败 → 降级到抽帧', async () => {
    const wall = useDavMediaWall({
      proxyUrl: p => `proxy:${p}`,
      getApiKey: () => 'k',
      tmdb: async () => ({ posterUrl: 'https://image.tmdb.org/t/p/w185/x.jpg' }),
      extractFrame: async () => 'data:image/jpeg;base64,xx',
    })
    wall.request(video, [])
    await flush()
    wall.markImageFailed('/A.mp4')
    await flush()
    expect(wall.infos.get('/A.mp4')).toMatchObject({ imageKind: 'frame' })
  })

  it('reset 后迟到的 TMDB 结果不回填', async () => {
    let resolveTmdb!: (v: any) => void
    const wall = useDavMediaWall({
      proxyUrl: p => `proxy:${p}`,
      getApiKey: () => 'k',
      tmdb: () => new Promise(r => { resolveTmdb = r }),
    })
    wall.request(video, [])
    wall.reset()
    resolveTmdb({ posterUrl: 'https://image.tmdb.org/t/p/w185/x.jpg' })
    await flush()
    expect(wall.infos.size).toBe(0)
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd packages/desktop-ui && npx vitest run src/composables/useDavMediaWall.test.ts`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现状态机**

要点：

- `infos` 用 `reactive(new Map<string, WallMediaInfo>())`（深响应式，字段变更能触发渲染）；
  `request` 幂等（已有条目直接返回）。
- `request` 同步阶段：`parseMediaName` → 找 sidecar → 有则 `ready`。
- 无 sidecar：入 TMDB 队列（并发 2，`getApiKey()` 为空则跳过）。命中后把
  `posterUrl` 的 `/w185` 替换为 `/w342` 写入；未命中或失败则入抽帧队列。
- 抽帧队列并发 1；只对 `isThumbableVideo` 的条目排队，`src = proxyUrl(video.href)`。
- 每次异步回调前比较 `generation`，不一致直接丢弃；`reset()` 递增并清空 Map。
- `markImageFailed(href)`：按当前 `imageKind` 标记失败；若还有候选（poster→frame）
  切换；否则 `state = 'icon'`。海报失败且未尝试过抽帧时补排抽帧。
- TMDB/抽帧失败都不抛错。

- [ ] **Step 4: 跑测试确认通过**

Run: `cd packages/desktop-ui && npx vitest run src/composables/useDavMediaWall.test.ts`
Expected: PASS（6 tests）。

- [ ] **Step 5: 提交**

```bash
git add packages/desktop-ui/src/composables/useDavMediaWall.ts packages/desktop-ui/src/composables/useDavMediaWall.test.ts
git commit -m "feat(desktop-ui): WebDAV 媒体卡片取图状态机"
```

---

### Task 5: 媒体卡片组件

**Files:**
- Create: `packages/desktop-ui/src/components/dav/DavMediaCard.vue`
- Test: `packages/desktop-ui/src/components/dav/DavMediaCard.test.ts`

**Interfaces:**
- Consumes: `WebDAVDirEntry`（类型）、`WallMediaInfo`（Task 4）。
- Produces: 组件 props `{ entry: WebDAVDirEntry, kind: 'dir' | 'video', info?: WallMediaInfo, active?: boolean }`；
  emits `open`、`request`、`image-error`。

- [ ] **Step 1: 写失败测试**

```ts
// packages/desktop-ui/src/components/dav/DavMediaCard.test.ts
// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import DavMediaCard from './DavMediaCard.vue'

afterEach(() => vi.unstubAllGlobals())

const video = { href: '/A.mp4', name: 'A.mp4', isDir: false, size: 1024 } as any

describe('DavMediaCard', () => {
  it('挂载即请求取图（无 IntersectionObserver 时立即）', () => {
    vi.stubGlobal('IntersectionObserver', undefined)
    const w = mount(DavMediaCard, { props: { entry: video, kind: 'video' } })
    expect(w.emitted('request')).toHaveLength(1)
  })

  it('有图时渲染 img，加载失败上报 image-error', async () => {
    const w = mount(DavMediaCard, {
      props: { entry: video, kind: 'video', info: { state: 'ready', imageUrl: 'x', imageKind: 'poster' } },
    })
    const img = w.find('img')
    expect(img.exists()).toBe(true)
    await img.trigger('error')
    expect(w.emitted('image-error')).toHaveLength(1)
  })

  it('无图时渲染图标态并可点击打开', async () => {
    const w = mount(DavMediaCard, { props: { entry: video, kind: 'video' } })
    expect(w.find('img').exists()).toBe(false)
    await w.find('button').trigger('click')
    expect(w.emitted('open')).toHaveLength(1)
  })

  it('文件夹卡片显示文件夹语义', () => {
    const w = mount(DavMediaCard, { props: { entry: { ...video, href: '/TV/', name: 'TV', isDir: true }, kind: 'dir' } })
    expect(w.text()).toContain('TV')
    expect(w.find('.dav-card--dir').exists()).toBe(true)
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd packages/desktop-ui && npx vitest run src/components/dav/DavMediaCard.test.ts`
Expected: FAIL，组件不存在。

- [ ] **Step 3: 实现组件**

结构：`<button class="dav-card" :class="{ 'dav-card--dir': kind === 'dir', active }">`，
内部 `.dav-card-media`（`<img v-if="info?.imageUrl">` / 骨架 / 图标），底部覆盖层
`.dav-card-title`（文件名，两行截断）与 `.dav-card-meta`
（视频：`year/vote · size · 扩展名`；目录：`文件夹`）。

可见性：`onMounted` 里若 `typeof IntersectionObserver === 'undefined'` 立即 `emit('request')`，
否则 observe 自身，首次相交时 emit 一次并 disconnect。`<img @error="emit('image-error')">`。
样式 scoped，卡片 2:3、圆角 10px、hover 抬升；图片用 `object-fit: cover`。

- [ ] **Step 4: 跑测试确认通过**

Run: `cd packages/desktop-ui && npx vitest run src/components/dav/DavMediaCard.test.ts`
Expected: PASS（4 tests）。

- [ ] **Step 5: 提交**

```bash
git add packages/desktop-ui/src/components/dav/DavMediaCard.vue packages/desktop-ui/src/components/dav/DavMediaCard.test.ts
git commit -m "feat(desktop-ui): WebDAV 媒体卡片组件"
```

---

### Task 6: LocalPlay 接线（视图切换 + 探测 + 强制刷新）

**Files:**
- Modify: `packages/desktop-ui/src/views/LocalPlay.vue`
- Modify: `packages/desktop-ui/src/views/LocalPlay.test.ts`

**Interfaces:**
- Consumes: Task 1–5 的全部导出。
- Produces: 无对外接口；行为见下。

- [ ] **Step 1: 写失败测试（LocalPlay 集成）**

先在 `LocalPlay.test.ts` 顶部补 pinia（LocalPlay 将读 `useSettingStore().tmdbApiKey`，
否则 mount 时报 "no active Pinia"）：

```ts
import { createPinia, setActivePinia } from 'pinia'
// beforeEach 里追加一行
setActivePinia(createPinia())
```

在 `LocalPlay.test.ts` 末尾追加：

```ts
it('默认海报墙：视频渲染为卡片，切换列表后仍是行', async () => {
  fake.legacy.respond('zplayer:webdav-media:register', () => ({ ok: true, accId: 'acc1', port: 1234, token: 'tok' }))
  fake.legacy.respond('zplayer:fetch', () => ({ statusCode: 207, data: PROPFIND_XML }))
  const wrapper = mountPage()
  await fillDavForm(wrapper)
  await wrapper.find('form').trigger('submit')
  await flushPromises()
  expect(wrapper.find('.dav-card').exists()).toBe(true)
  await wrapper.find('button[title="列表视图"]').trigger('click')
  await flushPromises()
  expect(wrapper.find('.lp-browser .lp-row').exists()).toBe(true)
})

it('空目录探测后隐藏，「显示空目录」开关恢复', async () => {
  const xmlRoot = `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:">
    <D:response><D:href>/TV/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>
    <D:response><D:href>/Docs/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>
  </D:multistatus>`
  const xmlTv = `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:">
    <D:response><D:href>/TV/a.mp4</D:href><D:propstat><D:prop><D:resourcetype/><D:getcontentlength>1</D:getcontentlength></D:prop></D:propstat></D:response>
  </D:multistatus>`
  const xmlDocs = `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:">
    <D:response><D:href>/Docs/a.pdf</D:href><D:propstat><D:prop><D:resourcetype/><D:getcontentlength>1</D:getcontentlength></D:prop></D:propstat></D:response>
  </D:multistatus>`
  fake.legacy.respond('zplayer:webdav-media:register', () => ({ ok: true, accId: 'acc1', port: 1234, token: 'tok' }))
  fake.legacy.respond('zplayer:fetch', (data: any) => {
    const p = new URL(String(data.url)).pathname
    if (p.startsWith('/TV')) return { statusCode: 207, data: xmlTv }
    if (p.startsWith('/Docs')) return { statusCode: 207, data: xmlDocs }
    return { statusCode: 207, data: xmlRoot }
  })
  const wrapper = mountPage()
  await fillDavForm(wrapper)
  await wrapper.find('form').trigger('submit')
  await flushPromises()
  await flushPromises()
  expect(wrapper.text()).toContain('TV')
  expect(wrapper.text()).not.toContain('Docs')

  await wrapper.find('input[type="checkbox"]').setValue(true)
  await flushPromises()
  expect(wrapper.text()).toContain('Docs')
})
```

同时**修改**既有用例「点进二级目录不丢父路径」：默认视图已变成海报墙，
把两处 `.lp-browser .lp-row` 改为 `.dav-card`。

- [ ] **Step 2: 跑测试确认失败**

Run: `cd packages/desktop-ui && npx vitest run src/views/LocalPlay.test.ts`
Expected: FAIL（`.dav-card` 不存在 / 默认仍是列表）。

- [ ] **Step 3: 实现接线**

1. 从 `@zplayer/shared/video` 引入 `useSettingStore`；从 Task 1–5 引入工具与组件。
2. 抽 `davProxyUrl(acc: DavAccount, fullPath: string): string`，`playDav` 改用它。
3. 新状态：
   - `davViewMode = ref<'wall' | 'list'>(localStorage 有值则用，否则 'wall')`，变更即写回；
   - `davShowEmpty = ref(localStorage === '1')`，变更即写回；
   - `davHiddenDirs = ref(new Set<string>())`；
   - `const davWall = useDavMediaWall({ proxyUrl: p => davProxyUrl(davActive.value!, p), getApiKey: () => useSettingStore().tmdbApiKey, ... })`。
4. `browseDav(path, opts?: { forceProbe?: boolean })`：
   - 开头 `davWall.reset()`、`davHiddenDirs.value = new Set()`；
   - listing 成功后启动探测（仅 `!davShowEmpty`）：
     - 对每个子目录先查 `readProbeCache(acc.accId)`；
     - `isProbeCacheFresh` 的直接按 `has === false` 隐藏，不探测；
     - 其余目录用 `createVideoProbe({ list: p => listWebDAVDir({ ...config, remotePath: p }) })`
       探测，`forceProbe` 为真时忽略缓存；
     - 结果写回缓存；只有 `none` 加入 `davHiddenDirs`；`unknown` 保留展示；
   - 探测期间换目录：用局部 generation 变量判断，丢弃迟到结果。
5. 模板：
   - 工具条加两个按钮：`title="列表视图"` / `title="海报墙视图"`（图标可用
     `GridOutline`/`ListOutline`，来自 `@vicons/ionicons5`），以及
     `<label><input type="checkbox" v-model="davShowEmpty"> 显示空目录</label>`。
   - `davDirEntries` 在 `!davShowEmpty` 时过滤 `davHiddenDirs`（开关打开即恢复，
     不需要重新探测）；`davHiddenDirs` 用「重建新 Set 再赋值」的方式更新，保证 ref 触发。
   - `davViewMode === 'wall'` 时渲染 `.dav-grid`，内含目录卡片与视频卡片；
     视频卡片 `:info="davWall.infos.get(e.href)"`，
     `@request="davWall.request(e, davEntries)"`、`@image-error="davWall.markImageFailed(e.href)"`、
     `@open="playDav(e)"`；目录卡片 `@open="browseDav(e.href)"`。
   - 列表视图保持现有 `.lp-row` 渲染。
6. 两个刷新按钮改为 `@click="browseDav(davPath, { forceProbe: true })"`。
7. 添加网格样式（`grid-template-columns: repeat(auto-fill, minmax(148px, 1fr))`、gap 12px）。

- [ ] **Step 4: 跑测试确认通过**

Run: `cd packages/desktop-ui && npx vitest run src/views/LocalPlay.test.ts`
Expected: PASS（含新增 2 个用例）。

- [ ] **Step 5: 运行全量相关测试与类型检查**

Run: `cd packages/desktop-ui && npx vitest run --passWithNoTests`
Expected: 除既有的 DriveTab 并行偶发失败外全部通过；本次新增用例必须全绿。

Run: `cd packages/desktop-ui && npx vue-tsc --noEmit`
Expected: 无错误。

- [ ] **Step 6: 提交**

```bash
git add packages/desktop-ui/src/views/LocalPlay.vue packages/desktop-ui/src/views/LocalPlay.test.ts
git commit -m "feat(desktop-ui): WebDAV 海报墙与空目录隐藏接线"
```

---

### Task 7: 收尾验收

**Files:** 无新增；运行验证并记录。

- [ ] **Step 1: 双包测试**

Run: `cd packages/desktop-ui && npx vitest run --passWithNoTests`
Run: `cd apps/desktop && npx vitest run --passWithNoTests`
Expected: 全部通过（DriveTab 并行偶发除外，单独跑通过即可）。

- [ ] **Step 2: 手工验收（Electron）**

- 启动 `pnpm dev:desktop`，进入 WebDAV tab；
- 选一个影视目录：卡片应先后出现 sidecar/TMDB 海报/抽帧或图标；
- 进入一个混有文档的目录：无视频子目录被隐藏；勾选「显示空目录」后恢复；
- 点「刷新目录」：可看到探测请求重新发出（NAS 侧或日志）；
- 点视频卡片：正常播放。

- [ ] **Step 3: Tauri 抽帧验收（若本机可构建）**

- `pnpm dev:desktop:tauri`，重复上面的海报/抽帧检查；
- 确认 canvas 不被跨域污染（无 `SecurityError`）。

- [ ] **Step 4: 记录与提交（如有手工修复）**

```bash
git add -A
git commit -m "test(desktop-ui): WebDAV 媒体墙验收修正"
```

---

## Self-Review 记录

- Spec 覆盖：海报墙（Task 5/6）、取图四级降级（Task 1/3/4）、可见懒加载（Task 5）、
  空目录探测与缓存/预算/三值（Task 2）、强制刷新（Task 6）、双壳 CORS（Task 3）、
  文件解析（Task 1）、测试（每个任务的 Step 1）。
- 未覆盖的 spec 项：无。非目标（媒体库索引、文件夹海报、落盘缓存）均未排期。
- 类型一致性：`DavVideoState`、`WallMediaInfo`、`ProbeListEntry` 在任务间签名一致。
- Review Focus 的 6 条均已落到具体任务测试。