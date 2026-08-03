# 小说功能迁移到桌面端 — 设计文档

日期：2026-08-03
分支：`refactor/monorepo`
范围：将 mobile 端小说模块（27 文件 / 7,376 行）迁移为 monorepo 共享模式 + desktop 端实现

---

## 背景

`apps/mobile` 已实现完整小说功能（发现/搜索/详情/目录/阅读器/书架/历史/书签/多主题/换源），但全部为 uni-app + Wot UI 专属实现。`apps/desktop`（Electron + Vue 3 + Naive UI）目前无任何小说代码。

视频模块（Task 6）和音乐模块（Phase 2a Tasks 7-10）已确立迁移模式：

```
apps/mobile 业务代码 → packages/shared/src/{video|music} → index.ts barrel → @zplayer/shared/{video|music} → apps/desktop views
```

本设计将小说模块按同一模式迁移，并修复调研中发现的历史 bug。

---

## 1. 架构

三层模型：

```
apps/mobile/src/adapters/novel/   →   packages/shared/src/novel/   ←   apps/desktop/src/views/novel/
apps/mobile/src/stores/novel-*    →   (adapters/stores/composables)    ←   apps/desktop/src/composables/
apps/mobile/src/composables/      →   + index.ts barrel                ←   apps/desktop/src/components/
```

| 层 | 内容 | 依赖 |
|---|---|---|
| `@zplayer/shared/novel` | 4 site adapter + factory + 2 rules + types/match/rule-types/utils + 5 stores + 4 composables/纯函数 | `node-html-parser`、`pinia`、`vue`、`@zplayer/shared/core` |
| `apps/mobile` | 5 个页面（改 import 路径） | `@zplayer/shared/novel` |
| `apps/desktop` | 7 个 Naive UI views + reader composable + 书卡组件 | `@zplayer/shared/novel` + Naive UI |

**shared 不包含**：uni 组件、uni lifecycle、rpx、条件编译、renderjs、临时 localStorage IPC。

**新增 shared 文件**：
- `novel/stores/novel-bookmark.ts` — 书签 Pinia store
- `novel/utils/concurrency.ts` — `parallelWithLimit`（解除循环依赖）

**package.json exports 扩展**（`packages/shared/package.json`）：

```json
"./novel": { "import": "./src/novel/index.ts" }
```

## 2. Stores 数据模型（5 个 + 1 新增）

| Store | ID | 状态 | 关键点 |
|---|---|---|---|
| `novel-bookshelf` | `novel-bookshelf` | 原样搬 | `BookshelfItem`，`id = site:bookId`，`add/remove/toggleBookmark/updateMeta/clearAll` |
| `novel-history` | `novel-history` | **扩展** | `chapterProgressMap` 从 `{ chapterId: { progress } }` → `{ chapterId: { progress, scrollTop } }`（Q7） |
| `novel-setting` | `novel-setting` | 原样搬 | `fontSize/lineHeight/readerTheme/turnPageType/autoLoadNext/lastSearchKeyword`，4 主题全保留（Q8） |
| `novel-source` | `novel-source` | 原样搬 | `customRules[]/importRules/removeRule/exportRules`，**需显式 import vue API**（shared 无 auto-import） |
| `novel-bookmark` | `novel-bookmark` | **新增** | `{ site, bookId, chapterId, chapterTitle, paragraphIndex, excerpt }[]`，desktop 首次为空 |

所有 shared stores `persist: true`（pinia-plugin-persistedstate）。

## 3. Adapters + Composables 搬迁清单

**搬到 shared（11 个）**：`types.ts`、`rule-types.ts`、`match.ts`、`utils.ts`、`factory.ts`、`rules/dingdian.ts`、`rules/index.ts`、`sites/rule-based.ts`、`sites/fsshu.ts`、`sites/biquge345.ts`、`sites/quarkrank.ts`

**factory.ts 迁移处理**：
- 剥离 `aaatxt` / `biquge22` 注册（已 disabled，断引用风险）
- 读取自定义规则从 `uni.getStorageSync('novel-source')` 改为直接 import `useNovelSourceStore`（shared 内 Pinia store，避开 desktop storage shim 的 JSON 双重解析问题）

**不搬（2 个，删除）**：`sites/aaatxt.ts`（502 disabled）、`sites/biquge22.ts`（502 disabled + 依赖旧 coupling）。factory 剥离注册后成为无引用死代码，删除（git 历史可恢复）。

**搬到 shared composables（4 个）**：`useNovel.ts`、`useNovelRanking.ts`（含 3 项修复）、`novel-reader-engine.ts`、`utils/novel-resolve-cache.ts`

**`novel-resolve-cache.ts` 存储抽象**：当前用 `uni.getStorageSync`，shared 不能依赖 uni。改为：shared 只保留 `ResolveCache` 接口 + `localStorageResolveCache`（desktop/H5 用）；mobile 页面调用 `loadRanking` 时经已有的 `LoadRankingOptions.cache` 注入 uni 后端缓存（该注入点已存在）。

**新增 shared 工具**：`utils/concurrency.ts`（`parallelWithLimit`）

**mobile 保留**：5 个 novel 页面（改 import 路径）、`ReaderRenderjs.vue`（dead bridge，不搬）

## 4. Desktop UI 结构

7 个 views（`views/novel/`）：

| 路由 | 组件 | 说明 |
|---|---|---|
| `/novel` | `Novel.vue` | 发现：男/女频 switch + 4 榜单 tab + 跨源渐进解析 |
| `/novel/search` | `NovelSearch.vue` | 跨源聚合搜索 + 搜索历史（20 条） |
| `/novel/shelf` | `NovelShelf.vue` | 书架卡片网格 + 导入/导出 |
| `/novel/history` | `NovelHistory.vue` | 阅读历史：续读 + 删除 |
| `/novel/detail` | `NovelDetail.vue` | 元数据 + 前 10 章 + 继续/开始阅读 + 换源 + 目录跳转 |
| `/novel/catalog` | `NovelCatalog.vue` | 目录：单 tab 章节列表 |
| `/novel/reader` | `NovelReader.vue` | 阅读器：整章渲染 + 滚动 |

**Reader 关键设计**：
- 不分页，整章 DOM 渲染 + 滚动（桌面端砍掉分页算法）
- 键盘导航：←/→ 翻章，Space/PageUp/PageDown 滚动
- 进度：`chapterProgressMap` 存 `{ progress, scrollTop }`（Q7）
- 主题：4 个保留，默认 dark（Q8），顶栏主题切换下拉
- 书签：顶栏菜单按钮，抽屉列表 + 跳转/删除（Q9）
- 换源：`chapterId` 跨源匹配（沿用 mobile 逻辑）
- 嵌 shell（Q10）：reader 正常渲染在 sidebar+topbar+footer 中间

**新增 desktop 文件**：
- `apps/desktop/src/composables/useNovelReader.ts` — reader 数据流 + DOM 滚动测量 + 进度持久化
- `apps/desktop/src/components/novel/` — 书卡组件（复用 VideoCard 风格）

**Sidebar 新增**（Q10）：
```
小说分组：小说库 / 小说搜索 / 书架 / 阅读历史
```

**路由**：6 条 query string 路由（Q6），`Novel`/`NovelShelf`/`NovelHistory` 进 KeepAlive，reader/catalog/detail 不进。

## 5. HTTP form 编码修复（Q3）

`apps/desktop/src/api/http.ts` 的 `FetchHttpClient` 当前所有 POST body 一律 `JSON.stringify`。修改为：

```ts
if (contentType === 'application/x-www-form-urlencoded') {
  body = new URLSearchParams(data).toString()
} else {
  body = JSON.stringify(data)
}
```

影响：dingdian + biquge345（POST form search）自动正确编码；music/video adapter 走 JSON 不变。不改 mobile `UniHttpClient`（已支持 uni form）。

## 6. 错误处理 + 边界 case

| 场景 | 处理 |
|---|---|
| 单源搜索失败 | `Promise.allSettled`，收集 warning 不阻塞 |
| 榜单解析失败 | `try/catch` 兜底，单点失败不阻塞整页 |
| 章节内容失败 | 错误占位 + 重试按钮；切章失败保留上一章 |
| 跨源换源失败 | toast + 保持原源，不丢位置 |
| 书签过期 | 找不到 chapterId → toast「书签指向的章节不存在」 |
| HTTP 超时/404 | 已有 AbortController timeout，页面 catch |
| 空目录 | NEmpty + 「该书源暂无可读章节」 |
| 历史恢复 | 无 map → 第 1 章；有 → 按 `{ progress, scrollTop }` |

**测试**：
- `novel-reader-engine.paginate` vitest（分页/断行/CJK 标点）
- `match.pickBestMatch/normalizeNovelKey` vitest
- desktop `FetchHttpClient` POST urlencoded vitest

## 7. 迁移执行顺序（7 个提交）

| 步骤 | 内容 |
|---|---|
| 1. 建 shared/novel 骨架 | 搬 adapters（含 factory，剥离 aaatxt/biquge22）+ composables + stores + `utils/concurrency.ts` + barrel + exports |
| 2. shared 依赖 | `packages/shared/package.json` 加 `node-html-parser`（parser 用 shared 里，desktop 无需直接依赖）；desktop `FetchHttpClient` 加 form 支持 |
| 3. mobile 改 import | novel 5 页面 + composables 改走 `@zplayer/shared/novel`；删 mobile 源文件 + aaatxt/biquge22 |
| 4. desktop views | 写 7 个 novel views + useNovelReader + 书卡组件 |
| 5. shell 集成 | router 7 条 + Sidebar 分组 + KeepAlive + App.vue |
| 6. bug 修复 | useNovelAdapter 默认值 + resolveBookSources 去重键 |
| 7. 收尾验证 | 修 Task 10 类问题 + type-check + build:shared + desktop dev 跑通 + vitest |

---

## 调研发现的 bug（随迁移修复）

1. **Q3** desktop `FetchHttpClient` form POST 编码错误 → 修 URLSearchParams
2. **Q4** `resolveBookSources` 按 `title+author` 去重丢多源 → 改 `site+bookId`
3. **Q5** `useNovelAdapter()` 默认 `biquge22`（已 disabled）→ 改第一个 search-capable
4. **Q8** `parallelWithLimit` 静态循环依赖 → 抽到 `utils/concurrency.ts`
5. **Q9** `novel-source` 需显式 vue import（shared 无 auto-import）
6. mobile 5 页面保留，desktop 7 views 全新实现
7. `factory.ts` 剥离 disabled 的 aaatxt/biquge22 注册 + 改读 useNovelSourceStore
8. `novel-resolve-cache` 存储注入（LoadRankingOptions.cache）

---

## 决策记录

| # | 决策 | 选择 |
|---|---|---|
| Q1 | novel-source store 共享？ | (a) 4 store 全进 shared |
| Q2 | 桌面分页方案 | 桌面端不分页，整章渲染 + 滚动 |
| Q3 | HTTP form 编码 | (a) 修 desktop FetchHttpClient |
| Q4 | cross-source 去重 | 改 site+bookId |
| Q5 | 默认 adapter 死链 | 改第一个 search-capable |
| Q6 | router 传参 | query string |
| Q7 | 进度模型 | `{ progress, scrollTop }` |
| Q8 | 多主题 | 4 主题全保留，默认 dark |
| Q9 | 书签 | 完整保留，reader 顶栏菜单 |
| Q10 | 入口 | sidebar 小说分组 + reader 嵌 shell |
