# Normalized Item Video PoC — 设计文档

日期：2026-09-22
范围：`packages/shared/src/video`（新增 `normalized.ts` 接口 + `t4-catvod` PoC 改造）+ `apps/{mobile,desktop}` UI t4 分支改造
状态：待评审

---

## 1. 背景与目标

zplayer video 模块有 8 个 adapter（t0 / t1 / t3-alist / t3-appys / t4-catvod / t4-drpyjs0 / t4-drpys / bilibili），每个 adapter 通过 `CmsVideoDetail` / `CmsVideoList` / `CmsPlayUrl` 返回自家字段（t0 的 `vod_pic` / t1 的 `pic` / bilibili 的 `pic`+sub path）。**前端 UI 组件（`Detail.vue` / `Player.vue` / `Search.vue` / `FilmCard.vue`）被迫为每个 adapter 写字段映射**，CLAUDE.md 多次提到这块债。

本次 PoC 目标：

- 借鉴 Stremio `MetaItem` / `Stream` 协议的设计思想（`docs/STREMIO-ARCHITECTURE-STUDY.md` §1.2 + `docs/STREMIO-STUDY-DETAIL-DESIGN.md`）
- 引入 `NormalizedMetaItem` / `NormalizedStream` 通用接口族作为**渲染层契约**
- 挑 `t4-catvod` 单 adapter 做 PoC，验证模式可跑通
- 跑通后**模式可复制**到其他 7 个 adapter 和 music/novel/audio 模块

---

## 2. 设计原则

1. **最小改动面**：PoC 只覆盖 t4-catvod 单 adapter，UI 按 `site.type === 't4'` 分支
2. **明确字段 + extensions 子袋**：核心字段 TS 严格类型保护，adapter 私有字段走 `extensions?: Record<string, any>`
3. **叠加而非替换**：跟 capabilities 声明（`CmsCapabilities`）叠加不冲突，capabilities 决定"能不能调"，Normalized 决定"调完怎么消费"
4. **t4 adapter 加方法不改方法**：保留旧 `getVideoList` / `getVideoDetail` / `getPlayUrl` / `search`，新增 3 个 `*Normalized` 方法
5. **helper 独立单测**：归一化函数放独立文件，方便 vitest 覆盖

---

## 3. 架构

```
┌────────────────────────────────────────────────────────────┐
│  apps/mobile/src/pages-sub/detail/  (mobile 详情页)         │
│  apps/mobile/src/pages-sub/search/  (mobile 搜索)           │
│  apps/mobile/src/pages-sub/player/  (mobile 播放)           │
│  apps/desktop/src/views/Detail.vue                         │
│  apps/desktop/src/views/Player.vue                         │
│  apps/desktop/src/views/Search.vue                         │
└──────────────────┬─────────────────────────────────────────┘
                   │  按 site.type === 't4' 分支:
                   │  - t4 路径: 读 NormalizedMetaItem / NormalizedStream
                   │  - 其它: 读 CmsVideoDetail / CmsPlayUrl (旧路径,不动)
                   ▼
┌────────────────────────────────────────────────────────────┐
│  packages/shared/src/video/types/normalized.ts  ← 新增     │
│  ┌──────────────────────────────────────────────────────┐ │
│  │ NormalizedMetaItem  (60 行)                          │ │
│  │ NormalizedStream    (45 行)                          │ │
│  │ NormalizedEpisode   (20 行)                          │ │
│  │ NormalizedSubtitle  (10 行)                          │ │
│  │ + type guards: isNormalizedMetaItem,                 │ │
│  │               isNormalizedStream                     │ │
│  └──────────────────────────────────────────────────────┘ │
└──────────────────▲─────────────────────────────────────────┘
                   │ getVideoDetailNormalized(id) 等
┌──────────────────┴─────────────────────────────────────────┐
│  packages/shared/src/video/adapters/t4-catvod.ts  ← 加 3 法 │
│  ┌──────────────────────────────────────────────────────┐ │
│  │ + getVideoListNormalized(tid, page)                  │ │
│  │ + getVideoDetailNormalized(id)                       │ │
│  │ + getPlayUrlNormalized(playFlag, playUrl)            │ │
│  │   共享旧 parseList / parseDetailRaw                   │ │
│  └──────────────────────────────────────────────────────┘ │
│  packages/shared/src/video/adapters/t4-catvod-normalized.ts │ ← 新增 helper
│  ┌──────────────────────────────────────────────────────┐ │
│  │ toNormalizedMetaItem(v: CmsVideoDetail): NMI   (详情) │
│  │ toNormalizedListItem(v: CmsVideo): NMI         (列表) │
│  │ toNormalizedList(list): NMI[]                  (包装) │
│  │ toNormalizedStream(v: CmsPlayUrl): NS                │
│  │ toNormalizedEpisode(v, flag, idx): NE              │
│  │ toNormalizedSubtitles(v): NSubs[]                  │
│  │ + nonempty / splitNames / parseScore 守门 helper    │
│  └──────────────────────────────────────────────────────┘ │
│  packages/shared/src/video/adapters/factory.ts  ← 不动     │
│  其它 7 个 adapter  ← 不动 (后续分批迁移)                   │
└────────────────────────────────────────────────────────────┘
```

---

## 4. Normalized 接口族定义

### 4.1 NormalizedMetaItem

```ts
// packages/shared/src/video/types/normalized.ts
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
  extensions?: Record<string, any>
}

export interface NormalizedEpisode {
  id: string                  // 唯一 id, 通常 `${meta.id}:${flag}:${idx}`
  index: number               // 集数(从 1 开始)
  title: string
  duration?: number           // 秒
  thumbnail?: string

  // ★ stream 嵌入(Stremio MetaVideo.streams[])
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
```

### 4.2 NormalizedStream

```ts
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
```

### 4.3 Type guards

```ts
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

---

## 5. t4 归一化函数

### 5.1 toNormalizedMetaItem(v: CmsVideoDetail): NormalizedMetaItem (详情形态)

```ts
// packages/shared/src/video/adapters/t4-catvod-normalized.ts
import { cleanDesc } from '@zplayer/shared/core'
import type { CmsVideoDetail } from './types'
import type { NormalizedMetaItem, NormalizedEpisode } from '../types/normalized'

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
```

### 5.2 toNormalizedList(v: CmsVideo[]): NormalizedMetaItem[]

```ts
export function toNormalizedListItem(v: CmsVideo): NormalizedMetaItem {
  return {
    id: v.id,
    type: 'series',  // PoC 阶段 t4 默认按剧处理. 后续可按 category / type_name 判断 (电影改 'movie'). 列表形态不渲染 type-specific 分支, 此处精度可接受.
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

// 守门 helper: 空字符串转 undefined (UI 显示更干净)
function nonempty(v: string | undefined): string | undefined {
  return v && v.trim() ? v : undefined
}

function splitNames(raw: string | undefined): string[] | undefined {
  if (!raw) return undefined
  const names = raw.split(/[,，、；;]/).map(s => s.trim()).filter(Boolean)
  return names.length ? names : undefined
}

function parseScore(raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const n = parseFloat(raw)
  return Number.isFinite(n) && n > 0 ? n : undefined
}
```

### 5.3 toNormalizedStream(v: CmsPlayUrl): NormalizedStream

```ts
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
    notWebReady: !!headers,  // 有自定义 header 通常浏览器不能直接放
    extensions: {
      rawHeaders: headers,
    },
  }
}
```

---

## 6. t4 adapter 新增方法

```ts
// packages/shared/src/video/adapters/t4-catvod.ts 追加
import { toNormalizedMetaItem, toNormalizedList, toNormalizedStream } from './t4-catvod-normalized'
import type { NormalizedMetaItem, NormalizedStream } from '../types/normalized'

export interface NormalizedPagedResult {
  metas: NormalizedMetaItem[]
  page: number
  pageCount: number
  total: number
}

export class T4CatvodAdapter implements ICmsAdapter {
  // ... 旧方法保留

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
}
```

---

## 7. UI 改造（按 site.type 分支）

### 7.1 详情页（mobile + desktop 同构）

```vue
<!-- apps/mobile/src/pages-sub/detail/index.vue -->
<script setup lang="ts">
import { isNormalizedMetaItem, useSource } from '@zplayer/shared/video'
import type { NormalizedMetaItem } from '@zplayer/shared/video'

const { currentAdapter } = useSource()
const isT4 = computed(() => /^t4(-|$)/.test(currentAdapter.value?.site.type ?? ''))  // 匹配 t4 / t4-catvod / t4-drpyjs0 / t4-drpys
const normalizedDetail = ref<NormalizedMetaItem | null>(null)

// t4 路径
async function loadT4Detail(id: string) {
  const adapter = currentAdapter.value as any
  normalizedDetail.value = await adapter.getVideoDetailNormalized(id)
  if (!isNormalizedMetaItem(normalizedDetail.value)) {
    throw new Error('T4 adapter returned non-normalized meta item')
  }
}

// 旧路径保留
const detail = ref<CmsVideoDetail | null>(null)
async function loadLegacyDetail(id: string) { /* ... 旧实现 ... */ }

// 模板按 isT4 分支渲染
const poster = computed(() =>
  isT4.value ? normalizedDetail.value?.poster : detail.value?.pic,
)
</script>
```

### 7.2 改造文件清单

| 文件 | 改动 |
|---|---|
| `apps/mobile/src/pages-sub/detail/index.vue` | t4 分支读 NormalizedMetaItem |
| `apps/mobile/src/pages-sub/search/index.vue` | t4 分支读 NormalizedPagedResult |
| `apps/mobile/src/pages-sub/player/index.vue` | t4 分支读 NormalizedStream[] |
| `apps/desktop/src/views/Detail.vue` | 同上, Naive UI 渲染 |
| `apps/desktop/src/views/Player.vue` | 同上 |

---

## 8. 数据流

### 8.1 归一化前（t4 现状）

```
UI 读 v.pic
  → 字段名适配 t0/t1/t2/t3/t4/bilibili 各自不同
  → 同一个 UI 组件写 8 套字段读取
```

### 8.2 归一化后（t4 路径）

```
UI 读 meta.poster  (NormalizedMetaItem 字段)
  ↑ site.type === 't4' 分支
  从 adapter.getVideoDetailNormalized(id) 返回的 NormalizedMetaItem
    ↑ 内部调旧 getVideoDetail(id) + toNormalizedMetaItem(v)
      ↑ t4 原生 vod_pic → meta.poster 映射
```

### 8.3 非 t4 路径（保持现状）

```
UI 读 v.pic
  → 字段名适配仍然存在
  → 走 CmsVideoDetail 旧接口
```

---

## 9. 错误处理

1. **归一化失败 = adapter 失败**：
   - `toNormalizedMetaItem(v)` 必填字段缺失 → **throw** `new Error('Normalized failed: missing poster')`
   - adapter 内部 try/catch → 包成 `Result<T, AdapterError>` 或直接抛
2. **extensions 字段容错**：
   - adapter 私有字段读不到 → 写空字符串 / undefined，不 throw（**跟现状 t4 parseList 行为一致**：`v.vod_year ?? ''`）
3. **type guards**：
   - `isNormalizedStream(x)` / `isNormalizedMetaItem(x)` 守门
   - UI 读 adapter 返回前**先过 type guard**，避免误读字段
4. **capabilities 不支持时**：
   - UI 在 `isT4.value === true` 但 `adapter.capabilities.detail === false` → 走旧路径或提示"不支持"

---

## 10. 测试策略

### 10.1 单测（vitest）

| 文件 | 用例数 | 覆盖 |
|---|---|---|
| `packages/shared/src/video/__tests__/normalized.test.ts` | 4-5 | type guards × 2 + extensions 子袋 × 1 + 字段必填 × 2 |
| `packages/shared/src/video/__tests__/t4-catvod-normalized.test.ts` | 10-12 | `toNormalizedMetaItem` happy / 缺字段 / 中文逗号分隔 cast / 多 playFlag / `toNormalizedListItem` 空字符串 → undefined / score 0 不解析 / doubanId 0 不解析 / `toNormalizedStream` 有 header / 无 header / m3u8 后缀 / mp4 后缀 |

### 10.2 不做集成测试

依赖真 adapter fixture，PoC 阶段人工跑通即可。**集成测试在推广到其它 adapter 时再加**。

### 10.3 回归验证

- 跑 `pnpm --filter @zplayer/mobile test` 全绿
- 跑 `pnpm typecheck` 全绿
- 跑 `pnpm build:h5` 语法验证
- **真机手测**（mobile）：
  - 详情页 → 选 t4 源 → 选片 → 进播放页 → 切集 1-2 次，确认渲染正常
  - 搜索页 → 输入关键词 → 看 t4 源结果是否正常
- **真机手测**（desktop）：
  - 同上

---

## 11. 风险与对策

| 风险 | 对策 |
|---|---|
| `extensions` 是 type hole | spec 明文"UI 层禁止消费 extensions 字段，仅 adapter 层使用" + `docs/normalized-extensions-registry.md` 登记 key（格式：`## t4_vod_remarks\n- adapter: t4-catvod\n- 来源: v.last\n- 用途: 站方备注 (e.g. "更新至 24 集")\n- 消费者: 无 (纯展示)`） |
| t4 私有字段映射丢信息 | extensions 子袋兜底 + 进度看板写明"已知丢失字段 X / Y / Z" |
| 其它 7 个 adapter 永远不迁移 | `docs/normalized-migration.md` 进度看板，下一季度排期 |
| UI 按 site.type 分支不优雅 | 接受短期不优雅 = PoC 代价，迁移完成后统一 if 分支消失 |
| type guards 漏判 | 单测覆盖 happy + edge + malformed JSON |

---

## 12. 不做清单

PoC 阶段**明确不做**：

- ❌ 迁移 t0 / t1 / t3 / bilibili / IPTV —— 后续 wayfinder 子图
- ❌ 改 music / novel / audio 模块 —— video 跑通后再开新 wayfinder
- ❌ 重写 transport seam —— 无关
- ❌ 改 capabilities 收敛（STREMIO-STUDY-DETAIL-DESIGN.md §C 章在做） —— 本次叠加不冲突
- ❌ 改 store / persistence / UI 框架 —— 纯渲染契约层
- ❌ 全局 lint / format 修复 —— 除必要不动
- ❌ extensions 字段类型保护（用 union type 或 enum） —— PoC 简单优先

---

## 13. 验收标准

### 13.1 文件交付

- [ ] `packages/shared/src/video/types/normalized.ts` 新增，~140 行
- [ ] `packages/shared/src/video/adapters/t4-catvod-normalized.ts` 新增，~80 行
- [ ] `packages/shared/src/video/adapters/t4-catvod.ts` 新增 3 个方法，~30 行
- [ ] 5 个 UI 文件 t4 分支改造，~150 行改动
- [ ] 2 个 vitest 文件，~150 行
- [ ] `docs/superpowers/specs/2026-09-22-normalized-item-video-poc-design.md`（本文）
- [ ] `docs/superpowers/plans/2026-09-22-normalized-item-video-poc.md`（实施 plan）
- [ ] `docs/normalized-migration.md`（进度看板）
- [ ] `docs/normalized-extensions-registry.md`（extensions key 登记表）

### 13.2 测试门

- [ ] `pnpm --filter @zplayer/shared test` 全绿
- [ ] `pnpm typecheck` 全绿（mobile / desktop / tv / shared）
- [ ] `pnpm --filter @zplayer/mobile verify:ploader` 不受影响
- [ ] `pnpm build:h5` 语法验证通过

### 13.3 真机手测门

- [ ] mobile t4 源：详情 → 播放 → 切集 1-2 次，渲染正常
- [ ] mobile t4 源：搜索 → 看结果，渲染正常
- [ ] desktop t4 源：同上

### 13.4 用户偏好

- [ ] **不 commit** —— 每个 task 完成后**不** git commit，全部改完后由用户统一组织提交
- [ ] 实现阶段**不做** `pnpm type-check`（噪音大），验证用 `pnpm lint`（轻量）+ `pnpm test`（vitest）+ 真机手动
- [ ] 中文 commit message（最后统一提交时用）

---

## 14. 时间估算

- 接口定义 + t4 helper + t4 adapter 加方法：3-5 天
- UI 5 个文件 t4 分支改造：5-7 天
- 测试 + 文档：2-3 天
- 真机手测 + 修复：3-5 天
- **总计：13-20 天（2.5-4 周）**

---

## 15. 后续路径（PoC 跑通后 — 新 wayfinder 子图，不在本次范围）

> 本节是**展望**，不是本次实施清单。下列每一条都对应一个新 wayfinder 子图，需要时新建 spec + plan。

1. **video 模块剩余 7 个 adapter 迁移**（每 1-2 周 1 个）：t0 → t1 → t3-alist → t3-appys → t4-drpyjs0 → t4-drpys → bilibili
2. **music / novel / audio 复用模式**：每个模块按 video PoC 同流程（接口 → 1 个 adapter PoC → spec → plan → 实施）
3. **跨源聚合统一**：`mergeNormalizedResults()` 函数 + 各模块 composable 接入
4. **capabilities + Normalized 双层契约**：进一步收紧——capabilities 决定"调不调"，Normalized 决定"调完怎么读"，**两层叠加是最终形态**
5. **`extensions` 字段升级**：高频 extension key 升级到顶层明确字段，逐步缩小 extensions 子袋

---

## 16. 参考资料

- `docs/STREMIO-ARCHITECTURE-STUDY.md` §1.2（schema-driven 思想来源）
- `docs/STREMIO-STUDY-DETAIL-DESIGN.md` §C（capabilities 收敛叠加本文）
- `docs/adr/0002-audio-builtin-adapter-pattern.md`（plugin 推 key 模式参考）
- `packages/shared/src/video/adapters/types.ts`（CmsVideo / CmsPlayUrl 现状）
- `packages/shared/src/video/adapters/t4-catvod.ts`（147 行，PoC 改造目标）
- Stremio addon-sdk `MetaPreview` / `MetaDetail` / `Stream`（schema 借鉴）
