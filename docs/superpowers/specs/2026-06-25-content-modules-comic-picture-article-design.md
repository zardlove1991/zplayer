# 内容模块扩展：漫画 / 图片 / 文章 — 设计 Spec

| 字段 | 值 |
| --- | --- |
| 日期 | 2026-06-25 |
| 状态 | 待用户审阅 |
| 平台范围 | 全平台（H5 + APP-VUE） |
| 触发方式 | 用户在「我的」点击入口；启动后台不主动拉取（内容源按需加载） |
| 关联项目 | `haoyong-polymerize_1.5.0` 的 `pages/find/{comic,picture,article}/` 模块 |
| 关联 spec | `2026-06-12-novel-rule-based-source-design.md`（novel 已有模式可参考） |

---

## 1. 背景与目标

### 1.1 背景

zplayer 当前已支持 **视频 / 音乐 / 小说** 三类内容资源。`haoyong-polymerize_1.5.0` 展示了在 uni-app 上集成 **漫画 / 图片（看图）/ 文章（论坛）** 的可行路径（基于 JSON 源规则 + 通用阅读器组件），为 zplayer 在内容广度上提供了清晰的增量方向。

zplayer 与 haoyong 在目标上同源（多类型内容聚合客户端），架构上前者更现代（Vue 3 + TS + Pinia + 强类型 adapter），后者内容类型更广。**本次任务目标**：在 zplayer 已有架构上新增漫画、图片、文章三类内容，沿用 zplayer 的强类型 adapter 模式，**不引入 haoyong 的 JSON 规则引擎**（那属于子项目 C，单独走流程）。

### 1.2 目标

- **新内容类型**：漫画（带章节、按页阅读、双指放大）、图片（看图、相册、双指放大）、文章（论坛贴、单页/多页、emoji 评论可选）。
- **通用抽象**：抽取 `ContentResource` / `ContentCategory` / `ContentChapter` / `IContentAdapter` 共享类型与 composable，让三个模块共用同一套 `home → detail → reader` 流程，后续添加 podcast / animation 等类型时无需重复搭架子。
- **示例源**：每个模块提供 1 个硬编码示例 adapter（参考 novel `biquge22.ts` 硬编码模式），保证首次启动即可用、可点通。
- **入口策略**：三个入口放在「我的」→「功能」section 下，与现有「小说阅读」并列。**不增加 tabbar 项**（当前 4 项已饱和；放 tabbar 改造成本高，且 3 个模块同时挤进去会破坏现有信息架构）。
- **复用基础设施**：复用 `HttpClient`、`proxyUrl`、`auto-import`、Pinia 持久化、wot-design-uni 组件、UnoCSS — **不重写已有可复用部分**。

### 1.3 非目标

- ❌ 不引入 JSON 源规则引擎（属于子项目 C，本次只做硬编码示例源）
- ❌ 不做 IPC / 跨端同步 / 账号体系
- ❌ 不做内容下载 / 离线阅读（漫画批量下载、整书缓存属于后续子项目）
- ❌ 不做内容评论 / 评分 / 推荐算法（haoyong 的评论 emoji 替换是渲染层技巧，不在本期）
- ❌ 不做内容搜索聚合（先用各模块内置搜索入口；跨类型全局搜索留到子项目 C 阶段）
- ❌ 不引入新 UI 组件库 / 新构建工具
- ❌ 不重写现有 novel / video / music 模块
- ❌ 不引入测试运行器（项目 CLAUDE.md 已注明暂无测试，本期继续沿用 type-check + lint 收尾）

---

## 2. 架构

### 2.1 顶层目录

```
src/
  content/                          # 共享抽象层
    types.ts                        # ContentResource / ContentCategory / ContentChapter / IContentAdapter
    composables/
      useContentSource.ts           # 仿 useSource()，暴露 currentAdapter / getAdapter(kind, id)
      useContentBrowse.ts           # 拉分类/列表/搜索
      useContentReader.ts           # 拉详情/章节/内容，持久化阅读历史
  adapters/
    content/
      factory.ts                    # createContentAdapter(source) 按 kind 分发
      comic-fallback.ts             # 漫画示例 adapter
      picture-fallback.ts           # 图片示例 adapter
      article-fallback.ts           # 文章示例 adapter
      __fixtures__/                 # mock 数据，供 dev 手测
        comic-fallback.json
        picture-fallback.json
        article-fallback.json
  composables/
    usePinchZoom.ts                 # 双指缩放手势 composable，漫画/图片共用
  stores/
    content-source.ts               # sources[] / currentSourceId（同 site.ts 模式）
    content-history.ts              # 阅读历史（按 (kind, sourceId, resourceId) upsert）
    content-bookmark.ts             # 书签（按 (kind, sourceId, resourceId, chapterId)）
  components/
    content/
      ContentCategoryGrid.vue       # 分类网格
      ContentCover.vue              # 封面（background-image，与 FilmCard 一致）
      ContentCard.vue               # 资源卡片
      ContentReader.vue             # 按 kind 路由到三个 reader
      ComicReader.vue               # 漫画 reader（左右翻页 + 缩放）
      PictureReader.vue             # 图片 reader（滑动 + 缩放）
      ArticleReader.vue             # 文章 reader（滚动阅读）
  pages-sub/
    content/
      home.vue                      # 漫画/图片/文章通用 home（按 ?kind= 区分）
      source-edit.vue               # 内容源编辑（仿 source-edit/index）
      comic/
        reader.vue                  # /pages-sub/content/comic/reader
      picture/
        reader.vue
      article/
        reader.vue
```

### 2.2 关键类型

```ts
// src/content/types.ts
export type ContentKind = 'comic' | 'picture' | 'article'

export interface ContentCategory {
  id: string
  name: string
  kind: ContentKind
}

export interface ContentSummary {
  id: string
  kind: ContentKind
  name: string
  cover?: string
  author?: string
  tags?: string[]
  desc?: string
  lastChapter?: string
  updatedAt?: number
}

export interface ContentDetail extends ContentSummary {
  chapters: ContentChapter[]
}

export interface ContentChapter {
  id: string
  title: string
  index: number
  pageCount?: number      // 漫画专属
  wordCount?: number      // 文章专属
  imageCount?: number     // 图片合集专属
}

export interface ContentPage {
  /** 漫画页：图片 URL；图片：单图 URL；文章：HTML/纯文本段落 */
  type: 'image' | 'text' | 'html'
  payload: string
  index: number
}

export interface IContentAdapter {
  readonly kind: ContentKind
  getCategories(): Promise<ContentCategory[]>
  getList(categoryId: string, page: number, filters?: Record<string, any>): Promise<{ page: number, pageCount: number, total: number, list: ContentSummary[] }>
  getDetail(id: string): Promise<ContentDetail>
  getChapter(resourceId: string, chapterId: string, page?: number): Promise<{ pages: ContentPage[], total: number }>
  search(keyword: string, page: number): Promise<{ page: number, pageCount: number, total: number, list: ContentSummary[] }>
}

export interface ContentSource {
  id: string               // 用户自定义字符串
  kind: ContentKind
  name: string
  url: string
  enabled: boolean
  ext?: Record<string, any>
}
```

### 2.3 适配器工厂

`src/adapters/content/factory.ts` 与 `src/adapters/factory.ts` 平行：

```ts
import type { ContentSource } from '@/content/types'
import type { IContentAdapter } from '@/content/types'
import { ComicFallbackAdapter } from './comic-fallback'
import { PictureFallbackAdapter } from './picture-fallback'
import { ArticleFallbackAdapter } from './article-fallback'

export function createContentAdapter(source: ContentSource): IContentAdapter {
  switch (source.kind) {
    case 'comic': return new ComicFallbackAdapter(source)
    case 'picture': return new PictureFallbackAdapter(source)
    case 'article': return new ArticleFallbackAdapter(source)
    default: throw new Error(`Unsupported content kind: ${source.kind}`)
  }
}
```

### 2.4 Store 设计

- `content-source`（持久化）：`sources: ContentSource[]`、`currentSourceIds: Record<ContentKind, string>`（每个 kind 一个 currentId，3 个模块互不干扰）。
- `content-history`（持久化）：`history: ContentHistoryItem[]`，结构 `{ kind, sourceId, resourceId, chapterId, page, progress, updatedAt }`，按 `(kind, sourceId, resourceId)` upsert，上限 500 条。
- `content-bookmark`（持久化）：`bookmarks: ContentBookmarkItem[]`，结构 `{ kind, sourceId, resourceId, chapterId, page, title, createdAt }`，按 `(kind, sourceId, resourceId, chapterId)` 切换。

三个 store 全部 `defineStore` + `persist: true`，与现有 store 风格一致。

### 2.5 Composable 设计

- `useContentSource()`：返回 `getAdapter(kind, sourceId?)` 与 `currentAdapter(kind)` computed；不直接依赖 store，靠调用方传 `kind`。
- `useContentBrowse(adapter)`：返回 `loadCategories` / `loadList` / `search` 三个方法；内部 `try/catch` + `useToast`。
- `useContentReader(adapter, { kind, sourceId, resourceId })`：返回 `loadDetail` / `loadChapter` / `nextChapter` / `prevChapter` / `saveProgress`，每次 progress 变更后 `contentHistoryStore.upsert(...)`。
- `usePinchZoom(ref, options)`：返回 `{ scale, position, reset, onPinchStart, onPinchMove, onPinchEnd }`；用 `uni-app` 的 `@touchstart` / `@touchmove` 事件计算双指距离（**不引入第三方手势库**）。

### 2.6 入口策略

- 「我的」页 `src/pages/my/index.vue` 在 `isContentEnabled` 区块加 3 个 `setting-row`，顺序：漫画 / 图片 / 文章（与小说阅读并列）。
- 三个入口 `goToContent('comic' | 'picture' | 'article')` 跳 `/pages-sub/content/home?kind=<kind>`。
- 启动 tabbar **不动**。

---

## 3. 组件设计

### 3.1 ContentCover

封面图渲染统一用 `background-image`（与 `FilmCard` 保持一致），避免 APP 端 `<image>` 原生渲染路径差异。

```vue
<view class="content-cover" :style="{ backgroundImage: `url(${cover})` }" />
```

### 3.2 ContentCard

通用卡片：左侧封面 + 右侧标题 / 副标题 / 标签。点击 `emit('click', summary)`。

### 3.3 ContentCategoryGrid

顶部一行横向滚动分类 chip（与 `useFilm` 现有横向滚动筛选一致），点击切换 `selectedCategoryId`。

### 3.4 ContentReader

按 `kind` prop 路由到三个 reader：

```vue
<template>
  <ComicReader v-if="kind === 'comic'" v-bind="$attrs" />
  <PictureReader v-else-if="kind === 'picture'" v-bind="$attrs" />
  <ArticleReader v-else v-bind="$attrs" />
</template>
```

三个 reader 共享一个 reader toolbar 组件（章节选择 / 进度 / 书签 / 设置）。

### 3.5 三个 Reader 关键差异

| Reader | 翻页 | 缩放 | 章节 | 进度记录 |
|--------|------|------|------|----------|
| ComicReader | 左右滑动 / 点击翻页 | 双指缩放（`usePinchZoom`） | 多 chapter × 多 page | chapterId + pageIndex |
| PictureReader | 左右滑动 | 双指缩放 | 多 image per chapter | chapterId + imageIndex |
| ArticleReader | 滚动 | 无 | 1 个 chapter = 1 篇文章 | chapterId + scrollPercent |

---

## 4. 数据流

### 4.1 列表页

```
content-source store (currentSourceId[kind])
  → useContentSource().currentAdapter(kind)
    → useContentBrowse(adapter).loadCategories()
    → useContentBrowse(adapter).loadList(categoryId, page)
      → http GET (复用 HttpClient + proxyUrl)
        → 解析 → ContentSummary[]
          → ContentCard v-for 渲染
```

### 4.2 阅读页

```
路由 /pages-sub/content/{kind}/reader?sourceId=&resourceId=&chapterId=
  → useContentReader(adapter, { kind, sourceId, resourceId })
    → loadDetail() → loadChapter(chapterId)
      → ContentPage[] → 对应 reader 渲染
        → @scrollend / @change → saveProgress()
          → contentHistoryStore.upsert({ kind, sourceId, resourceId, chapterId, page, progress })
            → 持久化到 localStorage
```

### 4.3 错误流

- adapter 抛错 → `useContentBrowse` / `useContentReader` 内部 `try/catch` → `useToast` 提示「加载失败」+ 返回 `{ error }` 给调用方
- 漫画分页加载失败：reader 内置「加载失败点此重试」cell，不阻塞整页
- 章节 mark `corrupted`：跳过并在 reader footer 提示「已跳过 N 个失效章节」

---

## 5. 错误处理

| 场景 | 行为 |
|------|------|
| HTTP 4xx/5xx | toast「加载失败：<status>」+ 列表页保留旧数据 |
| HTTP 超时 | toast「请求超时」+ 列表页 pull-to-refresh 重试 |
| CORS（H5） | 已由 `/__proxy/` 代理处理，无需额外逻辑 |
| 章节 404 | 标记 `corrupted` 跳过 + 继续下一章 |
| 资源被删除 | 列表返回前过滤；reader 入口 guard，资源不存在时回退到 home 并 toast |
| 用户没添加源 | home 展示 empty 引导：「点击右上角添加内容源」+ 「加载示例源」按钮 |
| 源全部 disabled | home 展示 empty 引导：「请到「我的」启用至少一个源」 |

---

## 6. 测试

**项目 CLAUDE.md 已注明「项目未配置测试运行器，暂无测试」**。本期继续沿用：

- 收尾阶段跑 `pnpm lint` + `pnpm type-check`，**不引入 Vitest**（与 CLAUDE.md 「实现新功能期间先不做 pnpm type-check」一致，留到最后）
- 三个示例 adapter 各自提供 `__fixtures__/*.json`（mock 数据），H5 dev 时手测流程：
  1. 添加示例源 → 切换 → home 出分类 → 进列表 → 进详情 → 进 reader
  2. 关闭网络 → 触发 4xx 路径验证 toast + 旧数据保留
  3. 删源 → home empty 引导

---

## 7. 验收标准

### 7.1 功能验收

- [ ] 「我的」页 `isContentEnabled` 区块显示「漫画阅读 / 图片浏览 / 文章阅读」3 个入口，点击跳转到对应 kind 的 home
- [ ] 每个 kind 的 home 支持：分类切换 / 列表分页 / pull-to-refresh / 搜索入口
- [ ] 三个示例 adapter 在 H5 + APP 双端可正常加载 fixture 数据
- [ ] 漫画 reader 支持左右翻页 + 双指缩放 + 章节切换
- [ ] 图片 reader 支持左右滑动 + 双指缩放
- [ ] 文章 reader 支持滚动阅读 + 章节切换 + 进度恢复
- [ ] 阅读历史 / 书签按 (kind, sourceId, resourceId) 正确 upsert，重启后恢复

### 7.2 架构验收

- [ ] `IContentAdapter` 接口定义清晰，3 个示例 adapter 都实现该接口
- [ ] `useContentSource` / `useContentBrowse` / `useContentReader` 三个 composable 可被外部独立调用
- [ ] 三个 reader 共享 reader toolbar 组件
- [ ] 复用现有 `HttpClient` / `proxyUrl` / auto-import / Pinia persist 体系，**不重写基础设施**

### 7.3 兼容性验收

- [ ] 不影响现有 video / music / novel 模块
- [ ] H5 + APP-VUE 双端 tabbar / 路由 / 主题 / 持久化全部正常
- [ ] 三个新 store 的 `persist` key 不与现有 store 冲突
- [ ] `pnpm type-check` 与 `pnpm lint` 通过

### 7.4 范围验证

- [ ] 不引入 haoyong 的 JSON 规则引擎
- [ ] 不做内容下载 / 离线缓存
- [ ] 不做内容搜索聚合（各模块内置搜索）
- [ ] 不引入新 UI 组件库 / 新构建工具
- [ ] tabbar 维持 4 项不变

---

## 8. 风险与权衡

| 风险 | 缓解 |
|------|------|
| `usePinchZoom` 手势识别在低端机上卡顿 | 缩放后用 `transform: scale + translate`，避免 layout；超出 [1, 4] 区间 clamp |
| 漫画长列表（>1000 章）渲染慢 | chapter 列表用 `wd-list` 虚拟滚动 / 分段加载 |
| 大尺寸漫画图片 OOM | 加载时用 `mode="widthFix"` + 分页懒加载；不预加载未读 page |
| H5 与 APP 端 `<image>` 行为不一致 | 全部走 `background-image`（继承自 FilmCard 经验） |
| `ContentKind` 联合类型扩展时所有地方都要改 | 集中暴露在 `src/content/types.ts`，配套 `ContentKind[]` 常量数组供 v-for |
| 三个 store 持久化 key 冲突 | key 加 `content-` 前缀，与 `site` / `video-cache` 等区分 |

---

## 9. 实现顺序

1. **抽象层**（types + composable 骨架 + store 骨架）
2. **示例 adapter + fixture**（先漫画，再图片，最后文章，每完成一类即可手测）
3. **通用组件**（ContentCover / ContentCard / ContentCategoryGrid / ContentReader + reader toolbar）
4. **三个 reader 页面**（漫画 → 图片 → 文章）
5. **入口集成**（「我的」加 3 个 setting-row）
6. **错误处理 + empty 引导**
7. **收尾**：`pnpm lint` + `pnpm type-check`

---

## 10. 后续子项目（不在本期）

- 子项目 B：体验增强（全局后台播放 / 弹幕 / 手势锁 / 扫码导入源）
- 子项目 C：源生态（JSON 规则引擎 + 跨类型聚合搜索）
- 子项目 D：UI 改造 + 小功能矩阵（直播列表 / 下载管理 UI / 海报分享 / 二维码 / 青壮年模式）

漫画 / 图片 / 文章模块的 JSON 规则化适配，等子项目 C 启动后回头改造 `comic-fallback` / `picture-fallback` / `article-fallback` 为基于规则的 adapter 即可，**不丢本期工作**。
