# 漫画模块（桌面端 MVP）— 设计文档

日期：2026-08-09
范围：`packages/shared/src/comic`（两端共享骨架）+ `apps/desktop` 漫画 6 页面（Phase 1 MVP）
状态：待评审

---

## 1. 背景与目标

zplayer 目前有 视频 / 音乐 / 小说 / 直播 四个内容模块。本次为桌面端新增「漫画」模块：

- **Phase 1 MVP**：竖排无限滚动阅读器（不做翻页模式）+ 点击放大；1 个内置源（拷贝漫画）；桌面端 6 页面。
- **两端共享**：业务逻辑全部放 `packages/shared/src/comic/`（对齐 `novel` / `music` 模式），mobile 暂不接页面（后续 Phase 2 再做）。
- **不做**：离线缓存 / 批量下载、翻页模式、多源换源 UI、分类浏览（`category` 能力留接口不实现）。

## 2. 源调研结论（2026-08-09 实测）

### 主源：拷贝漫画 CopyManga（api.2024manga.com）— ✅ 全链路可用

| 接口 | 路径 | 实测 |
|---|---|---|
| 搜索 | `GET /api/v3/search/comic?q={kw}&limit=21&offset={n}&platform=3` | 200，`results.list[]` |
| 详情 | `GET /api/v3/comic2/{path_word}?platform=3` | 200，`results.comic` + `results.groups`（对象，key=分组 path_word） |
| 章节列表 | `GET /api/v3/comic/{path_word}/group/{group}/chapters?limit=100&offset=0&platform=3` | 200，`results.list[]`（uuid/name/size/prev/next） |
| 正文 | `GET /api/v3/comic/{path_word}/chapter/{uuid}?platform=3` | 200，`results.chapter.contents[]`（url 数组）+ `prev`/`next` |
| 首页 | `GET /api/v3/h5/homeIndex?platform=3` | 200，`banners/recComics/rankWeeklyFreeComics/updateWeeklyFreeComics` |
| 排行 | `GET /api/v3/ranks?platform=3` | 200，`{ list, total, limit, offset }` |

要点：

- **图片无防盗链**：封面/正文图（`ss.mangafunb.fun` 等）不带 Referer 直接 200（webp，单页 ~240KB）。Electron `<img>` 直连即可。
- **API 自带 CORS**：带 `Origin: http://localhost:5173` 请求会回显 `access-control-allow-origin`；无任何头也能 200。
- **必需参数**：`platform=3` 作为 query/header 更贴近官方客户端；UA 非必需（无 UA 实测 200），但为稳妥走主进程 IPC fetch（自动补 UA + Referer）。
- 说明：`/api/v3/update/newest` 当前返回「服务器升级中」HTML（不可用）；`/chapter2/` 变体在当前 host 也返回 HTML，**用 v1 `/chapter/{uuid}`**。

### 备源：包子漫画 baozimh — ❌ 暂缓

`www.baozimh.com` 已 302 到 `cn.bzmgcn.com` 的 **AMP 静态页**，无公开 JSON API；正文取图需要解析 AMP HTML / 逆向接口。列为 Phase 2 候选（届时走 HTML 解析或换其他源），不阻塞 MVP。

## 3. 架构

```
packages/shared/src/comic/        （业务：adapter + stores + composable）
   ↑ index.ts barrel → @zplayer/shared/comic
apps/desktop/src/views/comic/     （Naive UI 页面）
apps/desktop/src/router/index.js  （6 条路由）
apps/desktop/src/components/Sidebar.vue（漫画导航分组）
```

**HTTP 通道**：

```
IComicAdapter → useHttpClient()（@zplayer/shared/core 注入点）
  → desktop FetchHttpClient（apps/desktop/src/api/http.ts）
  → 2024manga.com 加入 IPC_HOST_PATTERNS → 主进程 zplayer:fetch（补 UA + Referer）
图片 → 渲染层 <img> 直连（无防盗链，无需代理）
```

**package.json 扩展**（`packages/shared/package.json`）：`exports` 加 `"./comic"`（仿 `./novel` 块）。无新增依赖。

## 4. 数据契约（`packages/shared/src/comic/adapters/types.ts`）

```ts
export interface ComicCapabilities {
  search: boolean   // 搜索
  detail: boolean   // 详情 + 章节列表
  read: boolean     // 正文
  home: boolean     // 主页推荐/每周免费/每周更新
  rank: boolean     // 排行榜（MVP 不接 UI，接口保留）
  category: boolean // 分类浏览（Phase 2）
}

export interface ComicListItem {
  site: string
  bookId: string          // path_word
  title: string
  coverUrl?: string
  authors?: string[]
  lastChapter?: string
  popular?: number
}

export interface ComicBook extends ComicListItem {
  description?: string    // API 字段 brief
  tags?: string[]         // API 字段 theme
  status?: string         // 连载中/已完结
  region?: string
  groups: ComicGroup[]    // 卷/分组（详情接口返回）
  sourceUrl?: string
}

export interface ComicGroup {
  id: string              // group_path_word
  name: string
  chapterCount: number
}

export interface ComicChapter {
  id: string              // uuid
  title: string
  groupId?: string
  pageCount?: number
  prevId?: string
  nextId?: string
}

export interface ComicPage {
  url: string
  index: number
}

export interface ComicChapterContent {
  chapter: ComicChapter
  pages: ComicPage[]
}

export interface ComicHomeResult {
  recommend: ComicListItem[]
  weeklyFree: ComicListItem[]
  weeklyUpdates: ComicListItem[]
}

export interface IComicAdapter {
  readonly key: string
  readonly name: string
  readonly capabilities: ComicCapabilities
  search?(keyword: string, page?: number): Promise<ComicListItem[]>
  getBookDetail?(bookId: string): Promise<ComicBook>
  getChapters?(bookId: string, groupId?: string, page?: number): Promise<ComicChapter[]>
  getChapterContent?(bookId: string, chapterId: string, groupId?: string): Promise<ComicChapterContent>
  getHome?(): Promise<ComicHomeResult>
  getRanking?(page?: number): Promise<ComicListItem[]>
}
```

`getChapters` 按分组拉取（详情接口不含章节，需二次请求）。`getChapterContent` 返回的 `chapter.prevId/nextId` 驱动阅读器翻章（无需目录）。

## 5. shared/comic 文件结构

```
packages/shared/src/comic/
  index.ts                    barrel（全量导出）
  adapters/
    types.ts                  上述契约
    factory.ts                getComicAdapter / getAllComicAdapters / getAllComicSites
    sites/
      copymanga.ts            CopyManga 实现（BASE=https://api.2024manga.com）
  composables/
    useComic.ts               getComicBookDetail / getComicChapters / getComicChapterContent / searchComic / getComicHome
  stores/
    comic-bookshelf.ts        书架（按 site:bookId）
    comic-history.ts          阅读历史（chapterProgressMap: { progress, scrollTop }）
    comic-setting.ts          阅读器背景（dark/light）+ lastSearchKeyword
  __tests__/                  store 单测 + copymanga adapter 单测（mock http）
```

### CopyManga adapter 关键点

- 请求头：`platform: 3`、`version: 2024.4.28`、`webp: 1`、`accept: application/json`（UA/Referer 由主进程 buildResourceHeaders 补）。
- 字段映射：`comic.brief → description`、`comic.theme[] → tags`、`comic.status.display → status`、`comic.region.display → region`、`comic.author[].name → authors`。
- 章节正文：`/chapter/{uuid}`，`contents[].url` 原样透传（含 `.h1500x.webp` 高清后缀）。
- 图片 URL 不做任何改写。

## 6. Desktop UI（6 页面）

| 路由 | 组件 | 说明 |
|---|---|---|
| `/comic` | `Comic.vue` | 主页：搜索入口 + 推荐漫画网格 + 每周免费横滑 + 每周更新横滑（一次 homeIndex 拉全） |
| `/comic/search` | `ComicSearch.vue` | 搜索（防抖）+ 结果网格，query `q` 支持 |
| `/comic/shelf` | `ComicShelf.vue` | 书架网格（封面卡 + 移除） |
| `/comic/history` | `ComicHistory.vue` | 阅读历史列表（续读跳转 + 移除） |
| `/comic/detail` | `ComicDetail.vue` | Hero（封面/标题/作者/标签/状态）+ 开始阅读/加入书架 + 分组 tabs + 章节网格 |
| `/comic/reader` | `ComicReader.vue` | 竖排无限滚动阅读器 + 点击放大 + 上下话 + 滚动进度恢复 |

- Sidebar 新增「漫画」分组：漫画库 /comic、漫画搜索 /comic/search、书架 /comic/shelf、阅读历史 /comic/history。
- App.vue KeepAlive include 追加 3 个常驻页（/comic、/comic/search、/comic/shelf）——需确认现有 include 写法。

### ComicReader 设计

- 路由 query：`site / bookId / chapterId / title / groupId`。
- `useComicReader`（desktop composable）：openChapter → `getComicChapterContent` → 渲染图片列表；`prev/next` 用内容返回的 `prevId/nextId`。
- 进度：滚动 debounce 500ms 写 `comic-history.chapterProgressMap { progress, scrollTop }`；进入时恢复 scrollTop。
- 放大：点击单页图片 → 全屏遮罩显示原图（natural size 居中，可滚动），点击/ESC 关闭；不做双指缩放。
- 设置：`comic-setting.readerBackground`（dark/light）切换阅读器底色。

## 7. 测试

- `packages/shared/src/comic/stores/comic-history.test.ts` / `comic-bookshelf.test.ts` — 仿 novel store 测试（setActivePinia(createPinia())）。
- `packages/shared/src/comic/adapters/copymanga.test.ts` — 注入 mock HttpClient（`setPlatformHttp`），验证 URL 拼接 + 字段映射（用上面实测的 JSON 样本）。
- 验证命令：根目录 `pnpm type-check`、`pnpm test`、`pnpm lint`、`pnpm dev:desktop` 冒烟。

## 8. 后续（Phase 2+，不在本次）

- baozimh / 更多源 + 换源 UI
- 分类浏览（CopyManga `GET /api/v3/comics?...&ordering=&theme=&top=finish`）
- 排行页 UI（`/ranks` 已可用）
- 移动端页面 + 翻页模式 / 横向卷轴
- 离线缓存 / 批量下载（与 novel 对齐：暂不做）
