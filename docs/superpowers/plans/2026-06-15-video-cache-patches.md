# Video-Cache Plan Patches

> 在执行 [`2026-06-15-video-cache.md`](./2026-06-15-video-cache.md) 之前,先应用本文件中的补丁。
> 每个补丁对应一个 plan 中的致命/严重漏洞,在实施相应 Task 时**直接使用补丁版本**而非 plan 原文。

---

## 补丁 #1 — `paths.ts` 不再依赖 `node:crypto`

### 问题

`src/utils/cache-video/paths.ts` 顶层 `import { createHash } from 'node:crypto'` 在 H5/小程序端运行时不存在,导致 H5 端整个 bundle 构建/运行失败。`utils/cache-video/` 模块虽然主要在 APP-PLUS 端用,但会被 `src/utils/cache-video/index.ts` 一并导出,顶层 import 仍会执行。

### 修复

使用项目已有的 [`md5`](https://www.npmjs.com/package/md5) 包(已在 `dependencies`,有 `@types/md5`)。`md5` 是纯 JS 实现,跨 H5/APP-VUE 通用,无 native 依赖。

**替换位置**:`Task 2, Step 3` 中的 `paths.ts` 完整实现。

```ts
/**
 * 视频缓存路径生成 + episodeKey 推导 + plus.io 沙盒根。
 *
 * 所有路径都是相对于 `plus.io` 沙盒的逻辑路径（不包含 `file://` 前缀）。
 * 真实 IO 时调用方自行用 `plus.io.convertLocalFileSystemURL` 转成 file URL。
 */

// 仅依赖项目已有的纯 JS md5 包,跨 H5/APP-VUE 通用,避免 node:crypto 在非 Node 环境缺失。
import md5 from 'md5'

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
  return String(input.epIndex)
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

/** iframe HTML 单个资源本地路径（无扩展名,由调用方按需追加）。 */
export function htmlAssetPath(siteId: string, videoId: string, epKey: string, hash: string): string {
  return `${episodeDir(siteId, videoId, epKey, 'html')}/_assets/${hash}`
}

/** URL → 8 字符 hash。稳定映射,相同 URL 必然相同 hash。使用纯 JS md5 而非 node:crypto。 */
export function assetHashForUrl(url: string): string {
  return md5(url).slice(0, 8)
}

/** HTML 内改写时使用的相对路径（相对 index.html 而言）。 */
export function resolveAssetRelativePath(hash: string): string {
  return `./_assets/${hash}`
}
```

### 测试相应调整

`Task 2, Step 1` 中的 `paths.test.ts` 保持不变 — `expect(h1).toMatch(/^[a-f0-9]{8}$/)` 兼容 md5 输出。

### 为什么不用自写 hash

手写 FNV/djb2 也行,但 8 字符冲突率在大量 URL 时不可忽略。`md5` 已装、稳定、跨端 OK,首选。

---

## 补丁 #2 — Task 12 补"播放源决策接入"步骤

### 问题

`useCachedVideoPlayer.resolve()` 只在 composable 层声明,plan 中没有任何 Task 把它接入播放页(`src/pages-sub/player/index.vue`)。
结果是:**缓存下来了,但播放器永远拉在线 URL,本地 m3u8 永不生效。** 这是 plan 核心功能的缺失。

### 修复

在 `Task 12` 末尾追加一个 **Step 5: 接入播放源决策**。Step 1-4 保持 plan 原文不变。

#### Step 5: 在 player/index.vue 接入 useCachedVideoPlayer

**Step 5.1 — 在 `<script setup>` 顶部 import 并初始化 composable**

在已有 import 区(通常紧跟其他 composable/store import)追加:

```ts
import { useCachedVideoPlayer } from '@/composables/useCachedVideoPlayer'
import { useVideoCacheStore } from '@/stores/video-cache'

const cachedPlayer = useCachedVideoPlayer()
const cacheStore = useVideoCacheStore()
```

**Step 5.2 — 找到当前获取 playUrl 的位置**

通常在 `onLoad` / `setupPlayer` / 类似函数中,有一处 `currentPlayUrl.value = playUrl` 或 `:src="playUrl"`。
具体形态以 player/index.vue 现状为准。

**Step 5.3 — 改成"先查缓存,命中则用本地路径,未命中用在线 URL"**

假设原代码形如:

```ts
const currentPlayUrl = ref<string>('')

async function loadEpisode(ep) {
  const detail = await adapter.getVideoDetail(...)
  currentPlayUrl.value = detail.playUrl
}
```

改成:

```ts
const currentPlayUrl = ref<string>('')
const currentSource = ref<'cache' | 'online'>('online')

async function loadEpisode(ep) {
  const detail = await adapter.getVideoDetail(...)
  const siteId = siteStore.currentSiteId || ''
  const videoId = detail.id
  const epKey = deriveEpisodeKey({ epIndex: ep.index, playFlag: ep.playFlag })

  const resolved = cachedPlayer.resolve(siteId, videoId, epKey, detail.playUrl)
  currentPlayUrl.value = resolved.url
  currentSource.value = resolved.source
}
```

**Step 5.4 — 模板中把 `currentPlayUrl` 绑定给 yingbing-video 的 `:src`**

确保 `<yingbing-video :src="currentPlayUrl">` 之类绑定使用 `currentPlayUrl.value`。`currentSource` 用于可选的 UI 提示("📦 缓存播放" vs "🌐 在线播放")。

**Step 5.5 — 在 `onUnmounted` 释放本地 m3u8 引用**

因为 `resolved.url` 在缓存命中时是 `file://...` 路径,杀掉 iframe 不会污染 store,但建议在 `onUnmounted` 调 `cachedPlayer.clearLastRef()`(如该函数存在),否则忽略。

#### Step 5 验证

```bash
pnpm type-check
pnpm dev:h5   # 编译过即可,APP 端真机测见 Task 14
```

预期:type-check 无错;H5 编译过(详情页/播放页)。

#### 改动理由

这是补丁的核心 — 让缓存真正"被用"。`useCachedVideoPlayer.resolve()` 是封装好的入口,player/index.vue 只需要在加载剧集时多调一次。

---

## 补丁 #3 — Task 4 改用 `node-html-parser` 替代 cheerio

### 问题

plan 的 `Task 1` 引入 `cheerio` 作为 HTML 解析器。但项目**已经装了** [`node-html-parser`](https://www.npmjs.com/package/node-html-parser)(在 `dependencies`),它体积更小、API 类似、跨端打包更友好。

### 修复

**`Task 1, Step 1`** 中不安装 `cheerio`,改为:

```bash
# 不安装 cheerio;项目已有 node-html-parser(在 dependencies)
pnpm add -D vitest
```

**`Task 4` 的 html.ts 实现改用 `node-html-parser`**:

```ts
/**
 * HTML 资源提取与 URL 改写 —— 用于 iframe HTML 缓存的"自包含"生成。
 *
 * 提取器用 node-html-parser 解析 DOM;改写器基于传入的 map 替换已知 URL。
 * 未在 map 中的 URL 保留原样（运行时回退在线）。
 */

import { parse as parseHTML } from 'node-html-parser'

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
  const root = parseHTML(html)
  const refs: ResourceRef[] = []
  const seen = new Set<string>()

  const push = (ref: Omit<ResourceRef, 'absoluteUrl'> & { absoluteUrl?: string }) => {
    if (SKIP_SCHEMES.test(ref.rawUrl)) return
    if (ref.rawUrl.startsWith('#')) return
    try {
      const abs = new URL(ref.rawUrl, baseUrl).toString()
      if (seen.has(abs)) return
      seen.add(abs)
      refs.push({ ...ref, absoluteUrl: abs } as ResourceRef)
    }
    catch {
      // 解析失败：忽略
    }
  }

  const collect = (selector: string, attr: ResourceAttr, kind: ResourceKind) => {
    root.querySelectorAll(selector).forEach((el) => {
      const v = el.getAttribute(attr)
      if (v) push({ attr, rawUrl: v, kind })
    })
  }

  collect('script[src]', 'src', 'script')
  collect('link[href]', 'href', 'style')
  collect('img[src]', 'src', 'image')
  collect('video[src]', 'src', 'media')
  collect('video[poster]', 'poster', 'image')
  collect('audio[src]', 'src', 'media')
  collect('iframe[src]', 'src', 'iframe')

  // source 标签的 tagName 单独判断 kind
  root.querySelectorAll('source[src]').forEach((el) => {
    const v = el.getAttribute('src')
    if (v) push({ attr: 'src', rawUrl: v, kind: classify(el.tagName?.toLowerCase() || 'source') })
  })

  // inline style url(...)
  root.querySelectorAll('style').forEach((el) => {
    const css = el.textContent || ''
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

### `Task 4` 测试调整

`html.test.ts` 7 个测试用例保持不变,API 一致。**`pnpm add -D @types/cheerio` 这步删除**(cheerio 不再使用)。

### 为什么改

- 项目已装 `node-html-parser`,零新增依赖
- 体积比 cheerio 小约 70%(cheerio 包含 parse5 + entities + dom-serializer 等)
- 跨端打包对 APP 端友好(避免 bundle 膨胀)

---

## 补丁 #4 — Task 6 queue.ts 修复 race condition

### 问题

原 plan 在 `useVideoCache.downloadM3U8` / `downloadHtml` 中:

```ts
parsed.segments.forEach((seg) => {
  downloadQueue.enqueue({
    ...
    onError: (err) => reject(err),
  })
})
```

`Promise.reject` 只接受**第一个** reject。第一个分片失败后,await 立刻抛错,但 queue 里其余 `pending` / `running` 的 job 不会被取消,继续下载、继续触发 `onDone`,但没人收尾,store 条目卡在 `downloading`。

### 修复

**`useVideoCache.ts`** 中两个下载方法(`downloadM3U8`、`downloadHtml`)的错误处理统一改为:

```ts
// 跟踪是否有错误发生,避免后续 done 误判"全部完成"
let firstError: Error | null = null
let done = 0
let cancelled = false

await new Promise<void>((resolve, reject) => {
  const total = parsed.segments.length
  parsed.segments.forEach((seg) => {
    const dest = m3u8SegmentPath(...)
    downloadQueue.enqueue({
      episodeKey: input.epKey,
      url: seg.uri,
      destPath: dest,
      onDone: (bytes) => {
        if (cancelled) return
        cachedBytes += bytes
        done++
        const e = store.lookup(...)
        if (e) {
          e.cachedBytes = cachedBytes
          e.downloadedSegments = done
          e.segmentCount = total
        }
        if (done === total && !firstError) resolve()
      },
      onError: (err) => {
        if (cancelled || firstError) return
        firstError = err
        cancelled = true
        // 立即取消整集所有 pending/running job
        downloadQueue.cancel(input.epKey)
        const e = store.lookup(input.siteId, input.videoId, input.epKey)
        if (e) {
          e.status = 'partial'
          e.error = err.message
        }
        reject(err)
      },
    })
  })
})
```

HTML 下载的同样错误处理同步改造。

### 为什么这么改

- 第一个错误立即取消整集,避免浪费下载流量和 IO
- `cancelled` 标志位防止后续 onDone/onError 误判
- 标 `partial` 而非 `failed`,因为已下载的分片还在,可续传

---

## 补丁 #5 — Task 13 不需要 import onLaunch

### 问题

plan 的 `Task 13, Step 1` 写:

```ts
import { onLaunch } from '@dcloudio/uni-app'
```

但 `vite.config.ts` 通过 `unplugin-auto-import` 配置了 uni-app 的全局生命周期自动导入。手动 import 会和自动导入冲突(可能报"已声明")。

### 修复

`Task 13, Step 1` 中的代码去掉 `import { onLaunch }` 这一行,直接调用:

```ts
import { useVideoCacheStore } from '@/stores/video-cache'

async function reconcileOnBoot() {
  // ... 同 plan 原文
}

onLaunch(() => {
  reconcileOnBoot().catch((e) => console.warn('[video-cache] reconcile failed:', e))
})
```

> **前提**:实施时先 grep `src/App.vue` 确认 `onLaunch` 已在用(其他模块用过则说明自动导入生效)。

---

## 应用顺序

1. **Task 1**(装 vitest)— 不装 cheerio,只装 vitest(见补丁 #3)
2. **Task 2**(paths.ts)— 用补丁 #1 完整代码替代 plan 原文
3. **Task 3**(m3u8.ts)— plan 原文不变
4. **Task 4**(html.ts)— 用补丁 #3 完整代码替代 plan 原文,跳过 `@types/cheerio` 安装
5. **Task 5**(probe.ts)— plan 原文不变
6. **Task 6**(queue.ts)— plan 原文实现,错误处理配合补丁 #4 在 `useVideoCache.ts` 层修复
7. **Task 7**(store)— plan 原文不变
8. **Task 8**(composables)— `useVideoCache.ts` 用补丁 #4 的错误处理改造
9. **Task 9-11**(页面)— plan 原文不变
10. **Task 12**(播放页)— 实施 Step 5(补丁 #2)接入 `useCachedVideoPlayer`
11. **Task 13**(App.vue)— 用补丁 #5,去掉 `import { onLaunch }`
12. **Task 14**(验证)— 同 plan