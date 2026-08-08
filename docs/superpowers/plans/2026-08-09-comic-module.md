# 漫画模块（桌面端 MVP）— 实施计划

日期：2026-08-09
Spec：`docs/superpowers/specs/2026-08-09-comic-module-design.md`

## 架构

遵循已确立的 video/music/novel 模式：业务代码 → `packages/shared/src/comic` → `@zplayer/shared/comic` barrel → `apps/desktop` views。桌面端 Electron + Vue3 + Naive UI。Phase 1 只做桌面端，1 个内置源（拷贝漫画）。

## File Structure

### 新建（packages/shared/src/comic/）
| 文件 | 职责 |
|---|---|
| `index.ts` | barrel，全部导出 |
| `adapters/types.ts` | `IComicAdapter` + 全部 domain 类型 |
| `adapters/sites/copymanga.ts` | 拷贝漫画实现 |
| `adapters/factory.ts` | 注册中心 + helpers |
| `composables/useComic.ts` | 页面层封装 |
| `stores/comic-bookshelf.ts` | 书架（site:bookId） |
| `stores/comic-history.ts` | 阅读历史（chapterProgressMap: progress/scrollTop） |
| `stores/comic-setting.ts` | 阅读器背景 + lastSearchKeyword |
| `__tests__/comic-history.test.ts` | store 单测 |
| `__tests__/comic-bookshelf.test.ts` | store 单测 |
| `__tests__/copymanga.test.ts` | adapter 单测（mock http + 实测 JSON 样本） |

### 修改
- `packages/shared/package.json` — exports 加 `./comic`
- `apps/desktop/src/api/http.ts` — `IPC_HOST_PATTERNS` 加 `/(^|\.)2024manga\.com$/`
- `apps/desktop/src/router/index.js` — 6 条 comic 路由
- `apps/desktop/src/components/Sidebar.vue` — 漫画分组
- `apps/desktop/src/App.vue` — KeepAlive include 追加 comic 常驻页

### 新建（apps/desktop/）
- `src/composables/useComicReader.ts` — 阅读器数据流 + 滚动进度
- `src/components/comic/ComicCard.vue` — 漫画卡片（封面 + 标题 + 最新章节）
- `src/views/comic/{Comic,ComicSearch,ComicShelf,ComicHistory,ComicDetail,ComicReader}.vue`

---

## Task 1: shared/comic 骨架（types + factory + copymanga adapter + package export）

**Files:**
- Create: `packages/shared/src/comic/adapters/types.ts`
- Create: `packages/shared/src/comic/adapters/sites/copymanga.ts`
- Create: `packages/shared/src/comic/adapters/factory.ts`
- Create: `packages/shared/src/comic/index.ts`
- Modify: `packages/shared/package.json`

- [ ] Step 1: `packages/shared/package.json` exports 加 `./comic`（仿 `./novel` 块）
- [ ] Step 2: 写 `types.ts`（见 spec §4）
- [ ] Step 3: 写 `sites/copymanga.ts`：
  - `BASE = 'https://api.2024manga.com'`，常量 `PLATFORM_HEADERS = { platform: '3', version: '2024.4.28', webp: '1', accept: 'application/json' }`
  - 实现 search / getBookDetail / getChapters / getChapterContent / getHome（capabilities: search/detail/read/home）
  - 用 `useHttpClient()`（@zplayer/shared/core）+ `get<T>` 便利方法；字段映射见 spec §5
- [ ] Step 4: 写 `factory.ts`：register + `getComicAdapter(key)` / `getAllComicAdapters()` / `getAllComicSites()`
- [ ] Step 5: 写 `index.ts` barrel

## Task 2: shared/comic stores + composable

**Files:**
- Create: `packages/shared/src/comic/stores/comic-bookshelf.ts`
- Create: `packages/shared/src/comic/stores/comic-history.ts`
- Create: `packages/shared/src/comic/stores/comic-setting.ts`
- Create: `packages/shared/src/comic/composables/useComic.ts`
- Create: `packages/shared/src/comic/__tests__/{comic-history,comic-bookshelf,copymanga}.test.ts`

- [ ] Step 1: `comic-bookshelf.ts` — `BookshelfItem { site, bookId, title, coverUrl?, authors?, lastChapter? }`，`add/remove/toggleBookmark/isBookmarked`，id=`site:bookId`，persist
- [ ] Step 2: `comic-history.ts` — `HistoryItem { site, bookId, title, coverUrl?, chapterId, chapterTitle, chapterIndex?, totalChapters?, chapterProgressMap: { [chapterId]: { progress, scrollTop } }, updatedAt }`，`upsert/getLastChapter/saveChapterProgress/getChapterProgress/getChapterScrollTop/removeHistory/clearHistory`，上限 500，persist
- [ ] Step 3: `comic-setting.ts` — `{ readerBackground: 'dark' | 'light', lastSearchKeyword }`，persist
- [ ] Step 4: `useComic.ts` — 包装 adapter 方法（`searchComic/getComicBookDetail/getComicChapters/getComicChapterContent/getComicHome`），带 try/catch 与错误文案
- [ ] Step 5: 单测（setActivePinia(createPinia()) 仿 novel 测试；copymanga 用 setPlatformHttp 注入 mock + 实测 JSON 样本）

## Task 3: desktop 接线（router + Sidebar + http + KeepAlive）

**Files:**
- Modify: `apps/desktop/src/router/index.js`
- Modify: `apps/desktop/src/components/Sidebar.vue`
- Modify: `apps/desktop/src/api/http.ts`
- Modify: `apps/desktop/src/App.vue`

- [ ] Step 1: router 加 6 条路由（`/comic`、`/comic/search`、`/comic/shelf`、`/comic/history`、`/comic/detail`、`/comic/reader`），meta 对齐 novel
- [ ] Step 2: Sidebar 加「漫画」分组（4 项）
- [ ] Step 3: `IPC_HOST_PATTERNS` 加 `/(^|\.)2024manga\.com$/`
- [ ] Step 4: App.vue KeepAlive include 追加 comic 常驻页（先读现有 include 写法再改）

## Task 4: desktop 页面（ComicCard + 6 views + useComicReader）

**Files:**
- Create: `apps/desktop/src/components/comic/ComicCard.vue`
- Create: `apps/desktop/src/composables/useComicReader.ts`
- Create: `apps/desktop/src/views/comic/Comic.vue`
- Create: `apps/desktop/src/views/comic/ComicSearch.vue`
- Create: `apps/desktop/src/views/comic/ComicShelf.vue`
- Create: `apps/desktop/src/views/comic/ComicHistory.vue`
- Create: `apps/desktop/src/views/comic/ComicDetail.vue`
- Create: `apps/desktop/src/views/comic/ComicReader.vue`

- [ ] Step 1: `ComicCard.vue` — 仿 NovelCard：封面（aspect 2:3，img loading=lazy）+ 标题 + 最新章节
- [ ] Step 2: `Comic.vue` — homeIndex 三区（推荐网格 / 每周免费横滑 / 每周更新横滑）+ 顶部搜索框（回车跳 /comic/search?q=）
- [ ] Step 3: `ComicSearch.vue` — 防抖搜索 + 结果网格 + 空态
- [ ] Step 4: `ComicShelf.vue` / `ComicHistory.vue` — store 渲染 + 跳转/移除
- [ ] Step 5: `ComicDetail.vue` — hero + 分组 tabs + 章节网格 + 开始/继续阅读 + 书架按钮
- [ ] Step 6: `useComicReader.ts` — openChapter / prev / next / 滚动进度（debounce 500ms）/ 恢复 scrollTop
- [ ] Step 7: `ComicReader.vue` — 顶部栏（返回/标题/章节选择/上下话）+ 进度条 + 竖排图片流 + 点击放大遮罩 + 背景设置切换

## Task 5: 验证

- [ ] `pnpm type-check`（根目录）
- [ ] `pnpm test`（shared 新增单测通过；既有用例不回归）
- [ ] `pnpm lint`
- [ ] `pnpm dev:desktop` 冒烟：主页三区加载、搜索、详情、阅读器滚动画质与进度恢复、书架/历史
