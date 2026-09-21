# Normalized Item Video PoC 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
>
> **用户偏好（覆盖 skill 默认）：**
> - **不 commit**：每个 task 末尾**不执行** `git commit`，全部改完后由用户统一组织提交。plan 里"提交检查点"仅作人工 review 用。
> - **实现阶段不做 type-check**：验证用 `pnpm lint`（轻量）+ `pnpm test`（vitest）+ 真机手动，**不跑** `pnpm type-check`（噪音大，留到收尾）。
> - **中文 commit message**（最后统一提交时用）：建议分组 `feat: video — Normalized item 接口族 (PoC) / feat(t4-catvod): 归一化方法 / feat(ui): t4 分支读 NormalizedMetaItem / test: normalized + t4 归一化 / docs: PoC spec + plan + 进度看板`。

**Goal:** 引入 `NormalizedMetaItem` / `NormalizedStream` 通用接口族作为 video 模块的渲染契约，挑 `t4-catvod` 单 adapter 做 PoC，验证模式可跑通，跑通后推广到其它 7 个 adapter 和 music/novel/audio 模块。

**Architecture:** 三层叠加：
1. `packages/shared/src/video/types/normalized.ts` —— 接口族 + type guards（**新增**，~140 行）
2. `packages/shared/src/video/adapters/t4-catvod-normalized.ts` —— 归一化纯函数 + 守门 helper（**新增**，~80 行）
3. `packages/shared/src/video/adapters/t4-catvod.ts` —— 加 3 个 `*Normalized` 方法，**旧方法保留**（改，~30 行）

UI 侧按 `site.type` 正则 `/^t4(-|$)/` 分支：t4 读 Normalized 形态，其它读 `CmsVideoDetail` / `CmsPlayUrl` 旧形态。**capabilities 收敛（`STREMIO-STUDY-DETAIL-DESIGN.md` §C）在做）跟本文叠加不冲突**——capabilities 决定"调不调"，Normalized 决定"调完怎么消费"。

**Tech Stack:** Vue 3 + uni-app + Naive UI + Pinia + TypeScript + vitest

**Spec:** `docs/superpowers/specs/2026-09-22-normalized-item-video-poc-design.md`

---

## 文件结构

| 文件 | 责任 | 操作 |
|---|---|---|
| `packages/shared/src/video/types/normalized.ts` | `NormalizedMetaItem` / `NormalizedStream` / `NormalizedEpisode` / `NormalizedSubtitle` 接口 + `isNormalizedMetaItem` / `isNormalizedStream` type guards + 在 video barrel re-export | 新建 |
| `packages/shared/src/video/__tests__/normalized.test.ts` | type guards 4-5 case + extensions 子袋 | 新建 |
| `packages/shared/src/video/adapters/t4-catvod-normalized.ts` | `toNormalizedMetaItem` (详情) / `toNormalizedListItem` (列表) / `toNormalizedList` (包装) / `toNormalizedStream` + 守门 `nonempty` / `splitNames` / `parseScore` | 新建 |
| `packages/shared/src/video/__tests__/t4-catvod-normalized.test.ts` | 10-12 case（happy / 缺字段 / 中文逗号分隔 cast / 多 playFlag / 空字符串 → undefined / score 0 不解析 / doubanId 0 不解析 / header 有无 / m3u8+mp4 后缀判定） | 新建 |
| `packages/shared/src/video/adapters/t4-catvod.ts` | 加 `getVideoListNormalized` / `getVideoDetailNormalized` / `getPlayUrlNormalized` / `NormalizedPagedResult` 接口；旧方法**不动** | 改 |
| `packages/shared/src/video/index.ts` | re-export `NormalizedMetaItem` / `NormalizedStream` / `NormalizedEpisode` / `NormalizedSubtitle` / type guards / `NormalizedPagedResult` | 改 |
| `apps/mobile/src/pages-sub/detail/index.vue` | t4 分支读 `NormalizedMetaItem`，海报 / 名称 / 描述按 `isT4` 分支 | 改 |
| `apps/mobile/src/pages-sub/search/index.vue` | t4 分支读 `NormalizedPagedResult` 渲染搜索结果 | 改 |
| `apps/mobile/src/pages-sub/player/index.vue` | t4 分支读 `NormalizedStream[]` 解析播放 URL + Referer / User-Agent | 改 |
| `apps/desktop/src/views/Detail.vue` | 同 mobile detail，Naive UI 渲染 | 改 |
| `apps/desktop/src/views/Player.vue` | 同 mobile player | 改 |
| `docs/normalized-migration.md` | 进度看板（8 adapter 迁移状态） | 新建 |
| `docs/normalized-extensions-registry.md` | extensions key 登记表 | 新建 |

---

## Task 1: 新建 `normalized.ts` 接口族（TDD）

**Files:**
- Create: `packages/shared/src/video/types/normalized.ts`
- Test: `packages/shared/src/video/__tests__/normalized.test.ts`

- [ ] **Step 1: 写失败的单测**

创建 `packages/shared/src/video/__tests__/normalized.test.ts`：

```ts
import { describe, it, expect } from 'vitest'
import {
  isNormalizedMetaItem,
  isNormalizedStream,
} from '../types/normalized'

describe('normalized type guards', () => {
  describe('isNormalizedMetaItem', () => {
    it('happy path: 合法 MetaItem 返回 true', () => {
      expect(isNormalizedMetaItem({
        id: 'm1', type: 'movie', name: 'Inception',
      })).toBe(true)
    })

    it('非法 type 返回 false', () => {
      expect(isNormalizedMetaItem({
        id: 'm1', type: 'anime', name: 'x',
      })).toBe(false)
    })

    it('缺 id / name 返回 false', () => {
      expect(isNormalizedMetaItem({ id: 'm1', type: 'movie' })).toBe(false)
      expect(isNormalizedMetaItem({ type: 'movie', name: 'x' })).toBe(false)
    })

    it('null / 非对象 / undefined 返回 false', () => {
      expect(isNormalizedMetaItem(null)).toBe(false)
      expect(isNormalizedMetaItem('not obj')).toBe(false)
      expect(isNormalizedMetaItem(undefined)).toBe(false)
    })

    it('extensions 子袋不强制要求', () => {
      expect(isNormalizedMetaItem({
        id: 's1', type: 'series', name: 'Dexter',
        extensions: { custom: 'value' },
      })).toBe(true)
    })
  })

  describe('isNormalizedStream', () => {
    it('合法 Stream 返回 true', () => {
      expect(isNormalizedStream({ url: 'https://example.com/a.m3u8' })).toBe(true)
    })

    it('缺 url 返回 false', () => {
      expect(isNormalizedStream({})).toBe(false)
    })

    it('null / 非对象返回 false', () => {
      expect(isNormalizedStream(null)).toBe(false)
      expect(isNormalizedStream(42)).toBe(false)
    })
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter @zplayer/shared test -- normalized`
Expected: FAIL，错误信息含 `Failed to resolve import '../types/normalized'` 或 `isNormalizedMetaItem is not defined`。

- [ ] **Step 3: 写接口定义**

创建 `packages/shared/src/video/types/normalized.ts`：

```ts
/**
 * Video 模块通用 item schema。设计思想借鉴 Stremio addon-sdk 的
 * MetaPreview / MetaDetail / Stream（见 docs/STREMIO-ARCHITECTURE-STUDY.md §1.2）。
 *
 * 跟现有 ICmsAdapter 的 CmsVideo / CmsVideoDetail 关系：
 * - CmsVideo / CmsVideoDetail = adapter 原生形态（每个 adapter 字段名不同）
 * - NormalizedMetaItem / NormalizedStream = 渲染层契约（统一形态）
 *
 * 跟 capabilities（CmsCapabilities）的关系：
 * - capabilities 决定 "能不能调"（call/no-call gate）
 * - Normalized 决定 "调完怎么读"（read contract）
 * - 两层叠加不冲突。
 *
 * PoC 阶段只覆盖 t4-catvod，其它 adapter 后续分批迁移。
 */

export interface NormalizedMetaItem {
  // 身份三件套（Stremio 必填）
  id: string
  type: 'movie' | 'series' | 'tv' | 'channel'
  name: string

  // 视觉（Stremio poster / background / logo）
  poster?: string
  background?: string
  posterShape?: 'poster' | 'square' | 'landscape'

  // 元数据（Stremio MetaDetail）
  description?: string
  releaseInfo?: string       // 年份或区间，如 "2024" / "2020-2024"
  runtime?: string           // "120 min"
  genres?: string[]
  cast?: string[]
  director?: string[]
  rating?: number            // 统一 number, UI 层定显示格式 (0-10)
  country?: string
  language?: string

  // 集列表（剧 / 综艺 / 节目单）
  episodes?: NormalizedEpisode[]

  // ★ extensions 字段 —— Stremio 没有, zplayer 必须有
  // 私有 adapter 字段进 extensions 子袋, UI 层禁止消费
  extensions?: Record<string, any>
}

export interface NormalizedEpisode {
  id: string                  // 唯一 id, 通常 `${meta.id}:${flag}:${idx}`
  index: number               // 集数(从 1 开始)
  title: string
  duration?: number           // 秒
  thumbnail?: string

  // PoC 阶段不在 Episode 里塞 stream, 走 getPlayUrlNormalized 单独拉
  extensions?: Record<string, any>
}

export interface NormalizedSubtitle {
  id: string
  language?: string           // BCP-47, e.g. "zh-CN"
  url: string
  format?: 'srt' | 'vtt' | 'ass'
  extensions?: Record<string, any>
}

export interface NormalizedStream {
  // source（Stremio "至少一个 source" 模型）
  url?: string
  // 不抄 ytId / infoHash —— zplayer 不做 BT/P2P

  // 元数据
  quality?: string            // "1080p BluRay"
  size?: number               // 字节
  codec?: string              // "h264", "h265", "av1"
  format?: 'hls' | 'mp4' | 'flv' | 'auto'

  // ★ zplayer 特色字段 —— adapter 90% 需要
  referer?: string
  userAgent?: string
  isLive?: boolean
  notWebReady?: boolean       // URL 浏览器不能直接放, 需要 proxy

  // 字幕
  subtitles?: NormalizedSubtitle[]

  // extensions 字段
  extensions?: Record<string, any>
}

/**
 * 列表页返回结构 —— 跟 ICmsAdapter.getVideoList 形态对齐 (page / pageCount / total)
 * metas 字段用 NormalizedMetaItem[] 替换 CmsVideo[]
 */
export interface NormalizedPagedResult {
  metas: NormalizedMetaItem[]
  page: number
  pageCount: number
  total: number
}

// ============ Type guards ============

export function isNormalizedMetaItem(x: unknown): x is NormalizedMetaItem {
  return (
    typeof x === 'object' && x !== null &&
    typeof (x as any).id === 'string' &&
    typeof (x as any).name === 'string' &&
    ['movie', 'series', 'tv', 'channel'].includes((x as any).type)
  )
}

export function isNormalizedStream(x: unknown): x is NormalizedStream {
  return (
    typeof x === 'object' && x !== null &&
    typeof (x as any).url === 'string'
  )
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm --filter @zplayer/shared test -- normalized`
Expected: PASS，5 个 case 全绿。

- [ ] **Step 5: 在 video barrel re-export**

修改 `packages/shared/src/video/index.ts`，**在文件末尾追加**（保持其它 export 不动）：

```ts
// ============ Normalized 接口族 (PoC, 2026-09-22) ============
export type {
  NormalizedMetaItem,
  NormalizedStream,
  NormalizedEpisode,
  NormalizedSubtitle,
  NormalizedPagedResult,
} from './types/normalized'
export { isNormalizedMetaItem, isNormalizedStream } from './types/normalized'
```

- [ ] **Step 6: 跑单测 + lint 验证**

Run:
```
pnpm --filter @zplayer/shared test
pnpm --filter @zplayer/shared lint
```
Expected: shared test 全绿（含 5 个 normalized case），lint 0 error。

---

## Task 2: 新建 `t4-catvod-normalized.ts` 归一化函数 + 单测（TDD）

**Files:**
- Create: `packages/shared/src/video/adapters/t4-catvod-normalized.ts`
- Test: `packages/shared/src/video/__tests__/t4-catvod-normalized.test.ts`

- [ ] **Step 1: 写失败的单测**

创建 `packages/shared/src/video/__tests__/t4-catvod-normalized.test.ts`：

```ts
import { describe, it, expect } from 'vitest'
import {
  toNormalizedMetaItem,
  toNormalizedListItem,
  toNormalizedList,
  toNormalizedStream,
} from '../adapters/t4-catvod-normalized'
import type { CmsVideoDetail, CmsVideo, CmsPlayUrl } from '../adapters/types'

const sampleDetail: CmsVideoDetail = {
  id: 'v1',
  name: 'Dexter',
  pic: 'https://example.com/poster.jpg',
  desc: 'A forensic blood-spatter analyst.',
  year: '2006',
  type: '剧集',
  actor: 'Michael C. Hall, Julie Benz',
  director: 'John Dahl',
  score: '8.6',
  area: 'US',
  last: '更新至 8 集',
  updateTime: 1162339200,
  doubanScore: '8.4',
  doubanId: '1029791',
  originName: 'Dexter',
  playFlags: ['正片'],
  playUrls: [['ep1', 'ep2']],
}

const sampleListItem: CmsVideo = {
  id: 'l1',
  name: 'List Item',
  pic: '',
  actor: '',
  year: '',
  desc: '',
}

describe('t4-catvod-normalized', () => {
  describe('toNormalizedMetaItem (详情形态)', () => {
    it('happy path', () => {
      const r = toNormalizedMetaItem(sampleDetail)
      expect(r.id).toBe('v1')
      expect(r.type).toBe('series')
      expect(r.name).toBe('Dexter')
      expect(r.poster).toBe('https://example.com/poster.jpg')
      expect(r.description).toBe('A forensic blood-spatter analyst.')
      expect(r.releaseInfo).toBe('2006')
      expect(r.rating).toBe(8.6)
      expect(r.country).toBe('US')
      expect(r.cast).toEqual(['Michael C. Hall', 'Julie Benz'])
      expect(r.director).toEqual(['John Dahl'])
      expect(r.episodes).toHaveLength(2)
      expect(r.episodes![0].id).toBe('v1:正片:1')
      expect(r.episodes![0].index).toBe(1)
      expect(r.episodes![0].extensions).toEqual({ playFlag: '正片', rawUrl: 'ep1' })
      expect(r.extensions?.t4_vod_remarks).toBe('更新至 8 集')
      expect(r.extensions?.t4_douban_id).toBe('1029791')
    })

    it('空字符串 / undefined 字段转 undefined (nonempty 守门)', () => {
      const r = toNormalizedMetaItem({
        ...sampleDetail,
        pic: '',
        year: '',
        area: '',
        score: '',
      })
      expect(r.poster).toBeUndefined()
      expect(r.releaseInfo).toBeUndefined()
      expect(r.country).toBeUndefined()
      expect(r.rating).toBeUndefined()
    })

    it('中文逗号 / 顿号 / 斜杠 分隔 cast', () => {
      const r = toNormalizedMetaItem({
        ...sampleDetail,
        actor: '张三，李四、wang wu；liu qi/eight',
      })
      expect(r.cast).toEqual(['张三', '李四', 'wang wu', 'liu qi', 'eight'])
    })

    it('多 playFlag 各产 episode', () => {
      const r = toNormalizedMetaItem({
        ...sampleDetail,
        playFlags: ['正片', '预告'],
        playUrls: [['e1', 'e2'], ['t1']],
      })
      expect(r.episodes).toHaveLength(3)
      expect(r.episodes!.map(e => e.id)).toEqual([
        'v1:正片:1', 'v1:正片:2', 'v1:预告:1',
      ])
    })

    it('playUrls 不齐 (缺 flag) 不抛错', () => {
      const r = toNormalizedMetaItem({
        ...sampleDetail,
        playFlags: ['正片', '缺数据的flag'],
        playUrls: [['e1']],  // 第二个 flag 没有 urls
      })
      expect(r.episodes).toHaveLength(1)
    })
  })

  describe('toNormalizedListItem (列表形态)', () => {
    it('happy path 不展开 episodes', () => {
      const r = toNormalizedListItem({
        ...sampleListItem,
        pic: 'https://example.com/l.jpg',
        year: '2020',
        actor: 'X, Y',
        score: '7.5',
      })
      expect(r.poster).toBe('https://example.com/l.jpg')
      expect(r.releaseInfo).toBe('2020')
      expect(r.cast).toEqual(['X', 'Y'])
      expect(r.rating).toBe(7.5)
      expect(r.episodes).toBeUndefined()
    })

    it('score = "0" / "0.0" 不解析为 0', () => {
      const r = toNormalizedListItem({ ...sampleListItem, score: '0' })
      expect(r.rating).toBeUndefined()
    })

    it('空 actor 返回 undefined 而非 []', () => {
      const r = toNormalizedListItem({ ...sampleListItem, actor: '' })
      expect(r.cast).toBeUndefined()
    })
  })

  describe('toNormalizedList', () => {
    it('包装 list.map(toNormalizedListItem)', () => {
      const r = toNormalizedList([sampleListItem, { ...sampleListItem, id: 'l2' }])
      expect(r).toHaveLength(2)
      expect(r[0].id).toBe('l1')
      expect(r[1].id).toBe('l2')
    })

    it('空数组返回空数组', () => {
      expect(toNormalizedList([])).toEqual([])
    })
  })

  describe('toNormalizedStream', () => {
    it('无 header 时 referer / userAgent 都 undefined', () => {
      const r = toNormalizedStream({ url: 'https://example.com/a.mp4' })
      expect(r.url).toBe('https://example.com/a.mp4')
      expect(r.format).toBe('mp4')
      expect(r.referer).toBeUndefined()
      expect(r.userAgent).toBeUndefined()
      expect(r.notWebReady).toBe(false)
      expect(r.isLive).toBe(false)
    })

    it('m3u8 后缀判 hls', () => {
      const r = toNormalizedStream({ url: 'https://example.com/a.m3u8' })
      expect(r.format).toBe('hls')
    })

    it('flv 后缀判 flv', () => {
      const r = toNormalizedStream({ url: 'https://example.com/a.flv' })
      expect(r.format).toBe('flv')
    })

    it('有 header 时 notWebReady=true 且 referer 提取', () => {
      const r = toNormalizedStream({
        url: 'https://example.com/a.m3u8',
        header: { Referer: 'https://ref.example.com', 'User-Agent': 'curl/8.0' },
      })
      expect(r.notWebReady).toBe(true)
      expect(r.referer).toBe('https://ref.example.com')
      expect(r.userAgent).toBe('curl/8.0')
      expect(r.extensions?.rawHeaders).toEqual({
        Referer: 'https://ref.example.com',
        'User-Agent': 'curl/8.0',
      })
    })

    it('小写 header key 也认 (HTTP/1.1 不区分大小写)', () => {
      const r = toNormalizedStream({
        url: 'https://example.com/a.mp4',
        header: { referer: 'https://r.com' },
      })
      expect(r.referer).toBe('https://r.com')
    })
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter @zplayer/shared test -- t4-catvod-normalized`
Expected: FAIL，错误信息含 `Failed to resolve import '../adapters/t4-catvod-normalized'`。

- [ ] **Step 3: 写最小实现**

创建 `packages/shared/src/video/adapters/t4-catvod-normalized.ts`：

```ts
/**
 * t4-catvod adapter 的归一化纯函数。
 * 把 CmsVideoDetail / CmsVideo / CmsPlayUrl 转成 Normalized* 形态。
 *
 * 设计原则：
 * 1. 守门 helper (nonempty / splitNames / parseScore) 复用, 不让空字符串污染 Normalized
 * 2. extensions 子袋存 adapter 私有字段 (UI 层禁止消费)
 * 3. type 字段 PoC 阶段统一 'series', 后续按 category 细分
 */

import { cleanDesc } from '@zplayer/shared/core'
import type { CmsVideoDetail, CmsVideo, CmsPlayUrl } from './types'
import type {
  NormalizedMetaItem,
  NormalizedEpisode,
  NormalizedStream,
} from '../types/normalized'

// ============ 详情形态 ============

export function toNormalizedMetaItem(v: CmsVideoDetail): NormalizedMetaItem {
  const episodes: NormalizedEpisode[] = []

  v.playFlags.forEach((flag, flagIdx) => {
    const urls = v.playUrls[flagIdx] || []
    urls.forEach((url, idx) => {
      episodes.push({
        id: `${v.id}:${flag}:${idx + 1}`,
        index: idx + 1,
        title: `第 ${idx + 1} 集`,
        extensions: { playFlag: flag, rawUrl: url },
      })
    })
  })

  return {
    id: v.id,
    type: 'series',  // PoC 阶段 t4 默认按剧处理. 后续可按 category / type_name 判断 (电影改 'movie'). 详情形态不渲染 type-specific 分支, 此处精度可接受.
    name: v.name,
    poster: nonempty(v.pic),
    background: undefined,
    description: cleanDesc(v.desc),
    releaseInfo: nonempty(v.year),
    runtime: undefined,
    // genres 不归一 —— t4 的 v.type 是中文分类名 ("动作片"), 跟 Stremio 约定的 enum 不匹配. PoC 阶段不暴露.
    cast: splitNames(v.actor),
    director: splitNames(v.director),
    rating: parseScore(v.score),
    country: nonempty(v.area),
    episodes,
    extensions: {
      t4_vod_remarks: v.last,
      t4_vod_time: v.updateTime,
      t4_douban_score: v.doubanScore,
      t4_douban_id: v.doubanId,
      t4_origin_name: v.originName,
    },
  }
}

// ============ 列表形态 ============

export function toNormalizedListItem(v: CmsVideo): NormalizedMetaItem {
  return {
    id: v.id,
    type: 'series',
    name: v.name,
    poster: nonempty(v.pic),
    background: undefined,
    description: cleanDesc(v.desc),
    releaseInfo: nonempty(v.year),
    runtime: undefined,
    cast: splitNames(v.actor),
    director: splitNames(v.director),
    rating: parseScore(v.score),
    country: nonempty(v.area),
    // 列表形态不展开 episodes —— getVideoList 不返回 playFlags/playUrls.
    extensions: {
      t4_vod_remarks: v.last,
      t4_vod_time: v.updateTime,
      t4_douban_score: v.doubanScore,
      t4_douban_id: v.doubanId,
      t4_origin_name: v.originName,
    },
  }
}

export function toNormalizedList(list: CmsVideo[]): NormalizedMetaItem[] {
  return list.map(toNormalizedListItem)
}

// ============ 播放流形态 ============

export function toNormalizedStream(v: CmsPlayUrl): NormalizedStream {
  const headers = v.header || {}
  return {
    url: v.url,
    format: v.url.includes('.m3u8') ? 'hls' :
            v.url.includes('.mp4') ? 'mp4' :
            v.url.includes('.flv') ? 'flv' : 'auto',
    referer: headers['Referer'] || headers['referer'],
    userAgent: headers['User-Agent'] || headers['user-agent'],
    isLive: false,
    notWebReady: !!Object.keys(headers).length,  // 有任何 header 通常浏览器不能直接放
    extensions: {
      rawHeaders: headers,
    },
  }
}

// ============ 守门 helper ============

/** 空字符串 / 空白字符串 / undefined 转 undefined (UI 显示更干净). */
function nonempty(v: string | undefined): string | undefined {
  return v && v.trim() ? v : undefined
}

/** 逗号 / 中文逗号 / 顿号 / 斜杠 / 分号分隔的人名数组. 空输入返回 undefined. */
function splitNames(raw: string | undefined): string[] | undefined {
  if (!raw) return undefined
  const names = raw.split(/[,，、／／;；]/).map(s => s.trim()).filter(Boolean)
  return names.length ? names : undefined
}

/** 评分转 number. 空 / "0" / 非数字 / NaN 都返回 undefined. */
function parseScore(raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const n = parseFloat(raw)
  return Number.isFinite(n) && n > 0 ? n : undefined
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm --filter @zplayer/shared test -- t4-catvod-normalized`
Expected: PASS，15 个 case 全绿（5 详情 + 3 列表 + 2 list 包装 + 5 stream）。

- [ ] **Step 5: lint 验证**

Run: `pnpm --filter @zplayer/shared lint`
Expected: 0 error。

---

## Task 3: t4 adapter 加 3 个 Normalized 方法

**Files:**
- Modify: `packages/shared/src/video/adapters/t4-catvod.ts:147`
- Test: 复用 Task 2 的单测（不新增）

- [ ] **Step 1: 在 t4 顶部追加 import**

修改 `packages/shared/src/video/adapters/t4-catvod.ts`，**在第 1-4 行 import 块追加**：

```ts
import { http } from '@zplayer/shared/core'
import { cleanDesc } from '@zplayer/shared/core'
import { fullCmsCapabilities, normalizeScore, normalizeDoubanId } from './types'
import type { CmsCategory, CmsPlayUrl, CmsVideoDetail, CmsVideoList, ICmsAdapter } from './types'
// ===== PoC 2026-09-22: Normalized 接口族 =====
import { toNormalizedMetaItem, toNormalizedListItem, toNormalizedList, toNormalizedStream } from './t4-catvod-normalized'
import type { NormalizedMetaItem, NormalizedStream, NormalizedPagedResult } from '../types/normalized'
```

- [ ] **Step 2: 在类内追加 3 个方法**

修改 `packages/shared/src/video/adapters/t4-catvod.ts`，**在 `getPlayUrl` 方法（第 90 行）后、`search` 方法（第 92 行）前追加 3 个新方法**：

```ts
  // ===== PoC 2026-09-22: Normalized 形态方法 (旧方法保留) =====

  async getVideoListNormalized(tid: string, page: number, filters?: Record<string, any>): Promise<NormalizedPagedResult> {
    const raw = await this.getVideoList(tid, page, filters)
    return {
      metas: toNormalizedList(raw.list),
      page: raw.page,
      pageCount: raw.pageCount,
      total: raw.total,
    }
  }

  async getVideoDetailNormalized(id: string): Promise<NormalizedMetaItem> {
    const raw = await this.getVideoDetail(id)
    return toNormalizedMetaItem(raw)
  }

  async getPlayUrlNormalized(playFlag: string, playUrl: string): Promise<NormalizedStream[]> {
    const raw = await this.getPlayUrl(playFlag, playUrl)
    return raw.map(toNormalizedStream)
  }
```

- [ ] **Step 3: 验证现有测试不受影响**

Run:
```
pnpm --filter @zplayer/shared test
pnpm --filter @zplayer/shared lint
```
Expected: 仍有 20+ 个 case 全绿（5 normalized type guards + 15 t4 归一化 + 原有 adapter 测试），lint 0 error。

- [ ] **Step 4: 手测 t4 真实 adapter 调用**

打开 node REPL 或写一次性脚本：

```bash
cd packages/shared && pnpm tsx -e "
import { T4CatvodAdapter } from './src/video/adapters/t4-catvod'
const adapter = new T4CatvodAdapter('https://your-t4-source.example.com')
adapter.getCategories().then(c => console.log('categories:', c.length))
  .then(() => adapter.getVideoListNormalized('1', 1))
  .then(r => console.log('normalized metas:', r.metas.length, 'first poster:', r.metas[0]?.poster))
"
```

Expected: 看到 `categories: N` 和 `normalized metas: M first poster: https://...` 输出，说明 Normalized 路径能跑通真实数据。

注：如果用户没有现成 t4 源 URL，**跳过本步**（Task 4 真机手测更可靠）。

---

## Task 4: mobile 详情页 t4 分支改造

**Files:**
- Modify: `apps/mobile/src/pages-sub/detail/index.vue`
- 其它 mobile / desktop UI 改动放到 Task 5 / 6

- [ ] **Step 1: 在顶部 import 块追加**

修改 `apps/mobile/src/pages-sub/detail/index.vue` 的 `<script setup>`，**找到 import 块（`<script setup>` 顶部）追加**：

```ts
import { isNormalizedMetaItem, useSource } from '@zplayer/shared/video'
import type { NormalizedMetaItem } from '@zplayer/shared/video'
```

- [ ] **Step 2: 加 isT4 计算 + normalizedDetail ref**

**在已有 `const detail = ref<CmsVideoDetail | null>(null)`（约第 41 行附近）之后追加**：

```ts
const { currentAdapter } = useSource()
const isT4 = computed(() => /^t4(-|$)/.test(currentAdapter.value?.site.type ?? ''))
const normalizedDetail = ref<NormalizedMetaItem | null>(null)
```

- [ ] **Step 3: 加 t4 路径 loadT4Detail 函数**

**找到 `loadDetail` / `loadData` 等详情加载函数**（在 setup 函数里），**追加一个 t4 专用加载函数**：

```ts
async function loadT4Detail(id: string) {
  const adapter = currentAdapter.value as any
  if (!adapter?.getVideoDetailNormalized) {
    throw new Error('Current adapter does not support getVideoDetailNormalized')
  }
  const result = await adapter.getVideoDetailNormalized(id)
  if (!isNormalizedMetaItem(result)) {
    throw new Error('T4 adapter returned non-normalized meta item')
  }
  normalizedDetail.value = result
}
```

- [ ] **Step 4: 在原详情加载函数里加 isT4 分支**

**找到详情加载的入口函数**（通常叫 `loadDetail` 或在 `onLoad` 钩子里），**在函数顶部加分支**：

```ts
// 假设原函数形如: async function loadDetail(id: string) { ... 调 getVideoDetail(id) ... }
// 改为:
async function loadDetail(id: string) {
  if (isT4.value) {
    await loadT4Detail(id)
    return  // t4 路径走 Normalized, 不走旧的 detail ref
  }
  // 原有逻辑不动
  // ...
}
```

- [ ] **Step 5: 模板里改字段读取**

**找到模板里所有读 `detail.value.xxx` 字段的地方**（特别是 `pic` / `name` / `desc` / `year` / `area` / `actor` / `director`），**包一层 isT4**：

```vue
<!-- 例: 改海报字段 -->
<image
  :src="isT4 ? normalizedDetail?.poster : detail?.pic"
  ...
/>

<!-- 例: 改标题字段 -->
<text>{{ isT4 ? normalizedDetail?.name : detail?.name }}</text>

<!-- 例: 改描述字段 -->
<text>{{ isT4 ? normalizedDetail?.description : detail?.desc }}</text>

<!-- 例: 改年份 -->
<text>{{ isT4 ? normalizedDetail?.releaseInfo : detail?.year }}</text>
```

具体改哪些字段由原模板决定——**只改读字段那几行**，不动结构。

- [ ] **Step 6: 验证**

Run:
```
pnpm --filter @zplayer/mobile lint
pnpm --filter @zplayer/shared test
```
Expected: mobile lint 0 error, shared test 全绿。

- [ ] **Step 7: 真机手测（mobile）**

1. 启动 H5 dev: `pnpm dev`
2. 进详情页, 选一个 t4 源, 点任意剧集
3. **检查**: 海报 / 标题 / 描述 / 年份是否正常显示
4. 检查 console 无报错
5. **对比测试**: 切到一个非 t4 源 (如 t0), 确认旧路径仍正常工作

如果有问题, 改 Step 5 字段映射。

---

## Task 5: mobile 搜索页 + 播放页 t4 分支改造

**Files:**
- Modify: `apps/mobile/src/pages-sub/search/index.vue`
- Modify: `apps/mobile/src/pages-sub/player/index.vue`

- [ ] **Step 1: search 页顶部追加 import**

修改 `apps/mobile/src/pages-sub/search/index.vue`：

```ts
import { isNormalizedStream, useSource } from '@zplayer/shared/video'
import type { NormalizedPagedResult } from '@zplayer/shared/video'
```

- [ ] **Step 2: search 页加 isT4 分支加载**

**找到 search 页搜索执行函数**（通常叫 `onSearch` 或 `handleSearch`），**在函数顶部加 isT4 分支**：

```ts
const isT4 = computed(() => /^t4(-|$)/.test(currentAdapter.value?.site.type ?? ''))
const normalizedResults = ref<NormalizedPagedResult | null>(null)

async function runSearch(kw: string, page: number) {
  if (isT4.value) {
    const adapter = currentAdapter.value as any
    normalizedResults.value = await adapter.getVideoListNormalized?.('search', page, { keyword: kw })
    return
  }
  // 原有搜索逻辑不动
  // ...
}
```

- [ ] **Step 3: search 页模板改读 Normalized 字段**

模板里读搜索结果列表字段（如 `item.pic` / `item.name`），**包 isT4**：

```vue
<!-- 假设原本直接 v-for="v in results" -->
<!-- 改为: -->
<view v-for="item in (isT4 ? normalizedResults?.metas ?? [] : results)" :key="item.id">
  <image :src="item.poster ?? item.pic" />
  <text>{{ item.name }}</text>
</view>
```

- [ ] **Step 4: player 页顶部追加 import**

修改 `apps/mobile/src/pages-sub/player/index.vue`：

```ts
import { isNormalizedStream, useSource } from '@zplayer/shared/video'
import type { NormalizedStream } from '@zplayer/shared/video'
```

- [ ] **Step 5: player 页加 isT4 流加载**

**找到 player 页加载 playUrl 的函数**（通常叫 `loadStream` / `fetchPlayUrl`），**加 isT4 分支**：

```ts
const isT4 = computed(() => /^t4(-|$)/.test(currentAdapter.value?.site.type ?? ''))
const normalizedStreams = ref<NormalizedStream[]>([])

async function loadPlayUrl(playFlag: string, rawUrl: string) {
  if (isT4.value) {
    const adapter = currentAdapter.value as any
    const streams = await adapter.getPlayUrlNormalized?.(playFlag, rawUrl)
    normalizedStreams.value = streams ?? []
    // 取第一个 stream 喂给 yb-video
    const first = normalizedStreams.value[0]
    if (first) {
      // 把 referer / userAgent 传到 player
      playUrl.value = first.url ?? ''
      playHeaders.value = {
        ...(first.referer ? { Referer: first.referer } : {}),
        ...(first.userAgent ? { 'User-Agent': first.userAgent } : {}),
      }
    }
    return
  }
  // 原有 playUrl 加载逻辑不动
  // ...
}
```

- [ ] **Step 6: 验证**

Run:
```
pnpm --filter @zplayer/mobile lint
pnpm --filter @zplayer/shared test
```
Expected: mobile lint 0 error, shared test 全绿。

- [ ] **Step 7: 真机手测（mobile 搜索 + 播放）**

1. 进搜索页, 输入关键词, 选 t4 源
2. **检查**: 搜索结果列表渲染正常, 海报 / 标题显示
3. 点击任一结果进详情 → 进播放页
4. **检查**: 视频能正常播放, 若 t4 源返回 header (Referer / User-Agent) 视频能播（不带 referer 通常 403）
5. 切集 1-2 次, 确认每集都能播

---

## Task 6: desktop 详情页 + 播放页 t4 分支改造

**Files:**
- Modify: `apps/desktop/src/views/Detail.vue`
- Modify: `apps/desktop/src/views/Player.vue`

- [ ] **Step 1: desktop Detail.vue 顶部追加 import**

修改 `apps/desktop/src/views/Detail.vue` 的 `<script setup lang="ts">`：

```ts
import { isNormalizedMetaItem, useSource } from '@zplayer/shared/video'
import type { NormalizedMetaItem } from '@zplayer/shared/video'
```

- [ ] **Step 2: desktop Detail.vue 加 isT4 分支**

跟 mobile detail 同构：

```ts
const { currentAdapter } = useSource()
const isT4 = computed(() => /^t4(-|$)/.test(currentAdapter.value?.site.type ?? ''))
const normalizedDetail = ref<NormalizedMetaItem | null>(null)

async function loadT4Detail(id: string) {
  const adapter = currentAdapter.value as any
  const result = await adapter.getVideoDetailNormalized?.(id)
  if (!isNormalizedMetaItem(result)) throw new Error('not normalized')
  normalizedDetail.value = result
}

// 模板里改字段读取 (Naive UI 组件):
// <n-image :src="isT4 ? normalizedDetail?.poster : detail?.pic" />
// <h1>{{ isT4 ? normalizedDetail?.name : detail?.name }}</h1>
```

- [ ] **Step 3: desktop Player.vue 顶部追加 import**

修改 `apps/desktop/src/views/Player.vue`：

```ts
import { isNormalizedStream, useSource } from '@zplayer/shared/video'
import type { NormalizedStream } from '@zplayer/shared/video'
```

- [ ] **Step 4: desktop Player.vue 加 isT4 流加载**

跟 mobile player 同构，但 desktop 走 DPlayer：

```ts
const isT4 = computed(() => /^t4(-|$)/.test(currentAdapter.value?.site.type ?? ''))
const normalizedStreams = ref<NormalizedStream[]>([])

async function loadT4PlayUrl(playFlag: string, rawUrl: string) {
  const adapter = currentAdapter.value as any
  const streams = await adapter.getPlayUrlNormalized?.(playFlag, rawUrl)
  normalizedStreams.value = streams ?? []
  const first = normalizedStreams.value[0]
  if (first) {
    // 传给 DPlayer options.plugins.hls
    playUrl.value = first.url ?? ''
    playHeaders.value = {
      ...(first.referer ? { Referer: first.referer } : {}),
      ...(first.userAgent ? { 'User-Agent': first.userAgent } : {}),
    }
  }
}
```

具体 DPlayer 装配看 `apps/desktop/src/views/Player.vue` 现有写法——**只改字段读取那几行**。

- [ ] **Step 5: 验证**

Run:
```
pnpm --filter @zplayer/desktop lint
pnpm --filter @zplayer/shared test
```
Expected: desktop lint 0 error, shared test 全绿。

- [ ] **Step 6: 真机手测（desktop）**

1. 启动 desktop: `pnpm dev:desktop`
2. 选 t4 源 → 选片 → 进 Detail → 进 Player
3. **检查**: 海报 / 标题 / 描述 / 视频播放均正常
4. 切集 1-2 次确认无问题

---

## Task 7: 文档 + 进度看板 + extensions 登记表

**Files:**
- Create: `docs/normalized-migration.md`
- Create: `docs/normalized-extensions-registry.md`

- [ ] **Step 1: 创建进度看板**

创建 `docs/normalized-migration.md`：

```markdown
# Video 模块 Normalized 接口迁移进度看板

> 创建于 2026-09-22 PoC 启动. 跟踪 video 模块 8 个 adapter 何时迁移到 Normalized 接口族.
>
> **Spec**: `docs/superpowers/specs/2026-09-22-normalized-item-video-poc-design.md`
> **Plan**: `docs/superpowers/plans/2026-09-22-normalized-item-video-poc.md`

## 状态总览

| Adapter | type 字段 | Normalized 迁移状态 | 备注 |
|---|---|---|---|
| t4-catvod | `t4-catvod` | ✅ PoC 完成 (2026-09-22) | 模板, 后续 adapter 照抄 |
| t4-drpyjs0 | `t4-drpyjs0` | ⏳ 待排期 | 跟 t4-catvod 路径接近, 估计 1-2 周 |
| t4-drpys | `t4-drpys` | ⏳ 待排期 | 同上 |
| t3-alist | `t3-alist` | ⏳ 待排期 | alist 协议, 跟 t0 接近 |
| t3-appys | `t3-appys-v2` | ⏳ 待排期 | appys 协议, 字段命名差异较大 |
| t0-xml | `t0` | ⏳ 待排期 | XML 解析, 私有字段最多, 估计 2-3 周 |
| t1-json | `t1` | ⏳ 待排期 | JSON, 跟 t0 镜像 |
| bilibili | `bilibili` | ⏳ 待排期 | WBI 签名 + 第三方, 估计 2 周 |

## 下一步

- [ ] t4-drpyjs0 迁移 (优先级: 高, 路径接近 t4)
- [ ] t4-drpys 迁移 (跟 t4-drpyjs0 一批)
- [ ] t0 / t1 镜像迁移 (一批做完)
- [ ] t3-alist / t3-appys 迁移 (字段差异大, 分开做)
- [ ] bilibili 迁移 (最后, 复杂度高)

## 已知丢失字段 (待 extensions 子袋升级时回收)

迁移过程如发现某个 Normalized 字段无法承载 t4 原生字段, 在此记录:

| Adapter | 原生字段 | 当前归一化到哪里 | 升级计划 |
|---|---|---|---|
| t4-catvod | (暂无) | - | - |
```

- [ ] **Step 2: 创建 extensions key 登记表**

创建 `docs/normalized-extensions-registry.md`：

```markdown
# Normalized extensions key 登记表

> 维护原则: 任何 adapter 在 Normalized* 的 extensions 子袋里新增 key, 必须在此登记 (key 名 + adapter + 来源 + 用途 + 消费者).
> UI 层**禁止**消费 extensions 子袋, 仅 adapter 层使用.

## 登记格式

```markdown
## {key}

- adapter: {adapter name}
- 来源: {原字段路径, e.g. "CmsVideoDetail.last"}
- 类型: {string | number | boolean | object}
- 用途: {一句话, e.g. "站方备注, e.g. '更新至 8 集'"}
- 消费者: {无 | 某 adapter 内部方法}
- 升级计划: {保留 | 升级到顶层 | 待评估}
```

## t4-catvod 登记

### t4_vod_remarks

- adapter: t4-catvod
- 来源: `CmsVideoDetail.last` (`t4 parseList` 里是 `v.vod_remarks`)
- 类型: string
- 用途: 站方备注, e.g. "更新至 8 集" / "全 12 集"
- 消费者: 无 (纯展示, 未来 UI 走 v.remarks 时升级到顶层 `remarks?: string`)
- 升级计划: 保留 (PoC 阶段, 暂不升级)

### t4_vod_time

- adapter: t4-catvod
- 来源: `CmsVideoDetail.updateTime` (unix 秒)
- 类型: number
- 用途: 站方最后更新时间
- 消费者: 无 (UI 暂无展示)
- 升级计划: 待评估 (可能升级到顶层 `updatedAt?: number`)

### t4_douban_score

- adapter: t4-catvod
- 来源: `CmsVideoDetail.doubanScore`
- 类型: string
- 用途: 豆瓣评分 (跟站方评分不同)
- 消费者: 无 (PoC 阶段)
- 升级计划: 待评估

### t4_douban_id

- adapter: t4-catvod
- 来源: `CmsVideoDetail.doubanId`
- 类型: string | undefined
- 用途: 豆瓣条目 ID, 用于拉取短评
- 消费者: 无 (PoC 阶段)
- 升级计划: 待评估

### t4_origin_name

- adapter: t4-catvod
- 来源: `CmsVideoDetail.originName` (`t4` 里是 `vod_en`)
- 类型: string
- 用途: 英文名 / 原名, TMDB 搜索兜底
- 消费者: 无 (PoC 阶段)
- 升级计划: 待评估 (可能升级到顶层 `originalName?: string`)

### rawHeaders (Stream.extensions)

- adapter: t4-catvod
- 来源: `CmsPlayUrl.header`
- 类型: `Record<string, string>`
- 用途: 站方返回的所有 header (Referer / User-Agent 等), 给 yb-video / DPlayer 用
- 消费者: yb-video / DPlayer (HLS 请求注入)
- 升级计划: 保留 (已经是规范化形态)
```

- [ ] **Step 3: 验证文档一致性**

Run:
```
ls -la docs/normalized-migration.md docs/normalized-extensions-registry.md
grep -c "t4_vod_remarks" docs/normalized-extensions-registry.md
```
Expected: 两个文件存在, extensions 登记表里有 6 个 key（5 个 MetaItem + 1 个 Stream）。

---

## Task 8: 全量验证 + 真机手测门

**Files:** 无新文件, 跑全量验证

- [ ] **Step 1: 跑全量测试**

Run:
```
pnpm test
```
Expected: 全绿 (mobile / desktop / tv / shared / m3u8-strip 7 任务全绿).

- [ ] **Step 2: 跑全量 lint**

Run: `pnpm lint`
Expected: 0 error.

- [ ] **Step 3: 跑 m3u8-strip parity 校验**

Run: `node scripts/verify-ploader-parity.mjs`
Expected: PASS (m3u8 ad-strip 算法没动, 应该不受影响).

- [ ] **Step 4: build:h5 语法验证**

Run: `pnpm build:h5`
Expected: 成功, 无 TS error (如果 strict mode 报错, 这里才看 type, 不跑 type-check).

- [ ] **Step 5: 真机手测门**

按 spec §13.3 跑:

- [ ] mobile t4 源：详情 → 播放 → 切集 1-2 次, 渲染正常
- [ ] mobile t4 源：搜索 → 看结果, 渲染正常
- [ ] mobile 非 t4 源 (t0): 详情 / 搜索 / 播放, 旧路径仍正常工作
- [ ] desktop t4 源：详情 / 搜索 / 播放同上
- [ ] desktop 非 t4 源: 旧路径仍正常工作

- [ ] **Step 6: 写一份简短复盘**

在 `docs/normalized-migration.md` 末尾追加一段：

```markdown
## PoC 完成情况 (YYYY-MM-DD)

- ✅ t4-catvod Normalized 迁移完成
- ✅ shared vitest 全绿 (5 type guards + 15 归一化函数 = 20 个新 case)
- ✅ mobile / desktop 真机手测门通过
- 已知问题: {列出来, 没有就写 "无"}
- 后续待办: {列出来, 没有就写 "无"}
```

- [ ] **Step 7: 提交检查点 (不实际 commit, 仅 review)**

按用户偏好, **不** 执行 git commit. 列出本 PoC 修改的文件清单, 准备交给用户统一组织 commit:

```
新文件:
- docs/superpowers/specs/2026-09-22-normalized-item-video-poc-design.md
- docs/superpowers/plans/2026-09-22-normalized-item-video-poc.md
- docs/normalized-migration.md
- docs/normalized-extensions-registry.md
- packages/shared/src/video/types/normalized.ts
- packages/shared/src/video/adapters/t4-catvod-normalized.ts
- packages/shared/src/video/__tests__/normalized.test.ts
- packages/shared/src/video/__tests__/t4-catvod-normalized.test.ts

修改文件:
- packages/shared/src/video/index.ts (re-export)
- packages/shared/src/video/adapters/t4-catvod.ts (加 3 方法)
- apps/mobile/src/pages-sub/detail/index.vue (t4 分支)
- apps/mobile/src/pages-sub/search/index.vue (t4 分支)
- apps/mobile/src/pages-sub/player/index.vue (t4 分支)
- apps/desktop/src/views/Detail.vue (t4 分支)
- apps/desktop/src/views/Player.vue (t4 分支)
```

建议 commit 分组 (中文 commit message):

```
1. docs(spec): Normalized Item Video PoC spec
2. docs(plan): Normalized Item Video PoC 实施计划
3. feat(shared/video): Normalized 接口族 + type guards
4. test(shared/video): normalized + t4-catvod-normalized 单测
5. feat(t4-catvod): 归一化方法 (3 个 *Normalized)
6. feat(mobile): t4 分支读 NormalizedMetaItem / Stream
7. feat(desktop): t4 分支读 NormalizedMetaItem / Stream
8. docs(normalized): 进度看板 + extensions 登记表
```

---

## 备注

- **真机撞问题**: 用户偏好"贴 log 我帮定位", 任何 mobile 真机 / desktop 启动报错, 把完整 console log + 报错截图发给我.
- **测试覆盖度**: PoC 阶段 20 个新 case (5 type guards + 15 归一化函数) 已足够锁死归一化行为, 集成测试 (真 adapter 调用) 在推广阶段再加.
- **不做集成测试的原因**: spec §10.2 已说明 —— 真 adapter fixture 复杂度高, PoC 阶段人工手测即可.
