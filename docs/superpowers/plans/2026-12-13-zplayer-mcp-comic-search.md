# zplayer-mcp 漫画搜索（第 8 步）实施计划

> 总计划：`docs/superpowers/plans/2026-12-12-zplayer-mcp-find-and-play.md` 批次 D 第 8 步（最后一步）。
> 前置：第 3/4/5/6/7 步已提交（main `eeb574f3`）；MCP 现有 16 个工具，`search_reading` 的 comic 分支当前返回「第 8 步支持中」。本步只补齐 `domain: 'comic'`，不新增工具，工具清单断言与数量不变。
> 开工前先读总计划 §7 与本文件；验证口径同 novel 步（Node 20/22 全套用例 + 两层门禁 + mcp-smoke）。

## 前置核实结论（2026-12-13，逐条对照 spec §7 锚点与源码）

| 锚点 | 核实结果 |
|---|---|
| `comic/adapters/factory.ts:74,115` | 属实：`syncBuiltinAdapters` 读 `useComicSourceStore().enabledBuiltinKeys`（:74）；`syncCustomRuleAdapters` 读 `useComicSourceStore().customRules`（:115），Pinia 未就绪时 try/catch 跳过。纯 Node 下 factory 不注册任何适配器 |
| `comic/composables/useComic.ts:26` | 属实：`resolveComicSite` 读 `useComicSettingStore().currentSite`（:26）；仅单站 `searchComic`，**没有**跨源聚合/合并逻辑可搬 |
| 内置漫画源 | `factory.createBuiltinAdapter` 注册 copymanga + rela1/2/3（同后端镜像），`createRelaAdapters()` 可直接构造；`CopyMangaAdapter` 构造时调 `useHttpClient()` |
| HTTP 注入 | CLI 启动时 `installNodePlatformHttp()`（`main.ts:7` / `mcp-main.ts:29`）注入 `NodeFetchHttpClient`，故纯 Node 下 `http()` / `useHttpClient()` 可用；测试需注入桩或显式适配器 |
| **gate-2 拦路点** | `comic/adapters/utils.ts:9` 与 `comic/adapters/sites/copymanga.ts:17-18` 引用 `@zplayer/shared/core` barrel（含 abort-shim / persist-migrations 副作用），进 cli-kit 前必须改精确路径 `../../core/http` / `../../../core/http`（novel 步同款改法） |
| 规则适配器 | `RuleBasedComicAdapter`（`sites/rule-based.ts`）import `node-html-parser` + `../utils`（改精确后干净）+ `core/rule-diagnostics`（精确），零 store / 零 barrel；`ruleKeyFromOrigin` 可复用但**不从 cli-kit 导出**（避免与 novel 同名歧义） |
| 规则类型 | `ComicSourceRule`（`adapters/rule-types.ts`）type-only，search/catalogs/content/rank/home 可选；规则 JSON 可能含 cookies，出参永不回传 |
| 出参字段风险 | `ComicListItem.bookId` 在规则源里是完整 URL（`resolvePath(href)`，可能带查询串凭据），`sourceUrl` / `coverUrl` / 图片页 URL 一律不进 MCP 出参；`bookId` 走 `safeString` 后再 `redactDeep` |
| cli-kit 现状 | 无 comic 导出；`verify-cli-kit.mts` 必需名单需同步 |
| 依赖 | `node-html-parser@^7.1.0` 已在 shared 依赖（novel 步已验证可进 CLI bundle） |

## 决策

1. **不碰 App**：factory / store / useComic / health 保持原样，仅把两个被 cli-kit 复用的文件里的 barrel import 改精确路径（运行时同模块，App 行为不变）。App 的工厂仍读 store，CLI 另走显式入参路径，不引入全局注册缝。
2. **新建纯内核** `packages/shared/src/comic/adapters/cli-search.ts`（零 store / 零 barrel / 零副作用）：
   - `createComicAdapters(rules, opts?)`：内置站（copymanga + rela 镜像，CLI 无 enabledBuiltinKeys 概念，默认全开）+ 用户导入规则适配器；按 adapter.key 去重，非法规则跳过；`opts.includeBuiltin:false` 供测试走纯规则路径。
   - `comicMergeKey(title, authors?)` / `mergeComicItems` / `finalizeComicResults`：按「归一书名 + 第一作者」合并，首选源置顶，sourceCount 排序（comic 无现成合并函数，新建且不与 novel 的 `mergeSourceBooks` 重名）。
   - `runComicSearch(keyword, adapters, opts)`：并发、单源超时（复用 novel-source-kernel 的 `withSourceTimeout` + 会话熔断纯 Map）、失败不连坐、合并出结果；健康门控同 novel 走显式可选回调（CLI 不传 = 不门控）。
3. **gate 不复制**：comic 的健康层读 store 留在原文件；CLI 只用 novel-source-kernel 的纯 Map 熔断。
4. **cli-kit 加导出**：`comic/adapters/types`、`comic/adapters/rule-types`、`comic/adapters/cli-search`；`verify-cli-kit.mts` 同步加名。注意 `comic/adapters/utils.ts` 不进 cli-kit（其 `cleanText` 等与 novel/utils 重名歧义）。
5. **CLI 漫画源配置**：`config/store.ts` 加 `comicRules: ComicSourceRule[]` 等价键（`comic-rules.json`，POSIX 0600，规则可能含 cookies）；新增 `zplayer comic source import <json文件或url> | list | remove`，导入按 origin/LWW 去重；**任何 CLI/MCP 出参都不回规则全文与 cookies**。内置站不用配。
6. **`search_reading` 的 comic 分支**：用 `runComicSearch` + 显式清单（内置 + 导入规则），出参形状 `{ domain:'comic', supported:true, comics:[{title,author,site,bookId,sourceCount,lastChapter}], total, coverage, timedOut }`，**无 sourceUrl / 图片 / 正文 / 凭据**。工具总数仍 16。
7. skill `skills/zplayer-reading/SKILL.md` 补漫画部分；README / AGENTS 同步。

## 明确不做

- 不做漫画章节图片正文 / 书架 / 追更写入（已有工具复用）。
- 不做漫画源在线市场，只支持内置站 + 用户显式导入 JSON / URL 规则。
- 不把规则 cookies / 图片页地址回传给模型，也不凭规则内容猜阅读地址。
- 不新增 MCP 工具，不改工具数量断言。

## 验证

1. `pnpm --filter @zplayer/shared typecheck` + 全部 comic 单测原样通过（证明 App 行为不变）；`verify:cli-kit` 新增导出可用。
2. `pnpm --filter @zplayer/cli typecheck/test/build`、`node apps/cli/scripts/mcp-smoke.mjs`（Node 22 + Node 20）；esbuild gate-2/gate-3 仍 clean。
3. 新增 `test/comic-find.test.ts`：显式规则构造（含 `includeBuiltin:false`）、按书名+作者合并、单源失败不连坐、出参零 `sourceUrl`/图片 URL/cookies、`zplayer comic source import` 的 LWW 去重与配置隔离（ZPLAYER_CLI_CONFIG_DIR）。
4. `test/mcp-tools.test.ts` 的 comic 分支从「支持中」改为断言真实出参形状与零 URL 泄漏；工具清单仍 16 个。
