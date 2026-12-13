# zplayer-mcp 小说搜索（第 7 步）实施计划

> 总计划：`docs/superpowers/plans/2026-12-12-zplayer-mcp-find-and-play.md` 批次 D 第 7 步。
> 前置：第 3/4/5/6 步已提交；MCP 现有 15 个工具。本步与第 8 步共用 `search_reading`（用 `domain` 区分），本步只落地 `domain: 'novel'`，漫画分支返回明确「尚未支持」提示，第 8 步补齐。
> 开工前先读总计划 §7 与本文件。

## 前置核实结论（2026-12-13，逐条对照 spec §7 锚点）

| 锚点 | 核实结果 |
|---|---|
| `novel/adapters/factory.ts:44` | 属实：`customRules = useNovelSourceStore().customRules`（`syncCustomRuleAdapters()` 内）；Pinia 未就绪时 try/catch 跳过，**纯 Node 下没有任何小说适配器** |
| `novel/composables/useNovel.ts:352` | 属实：`preferredKey = useNovelSourceStore().currentSourceKey`（`aggregatedSearch()` 内，try/catch 兜底） |
| `novel/utils/novel-source-gate.ts:36,80` | 属实：两处都是 `useNovelSourceHealthStore().results`（`isSourceGated` 与 `listGatedSources` 的健康门控层）；Pinia 未就绪时不门控。会话熔断层是模块级纯 `Map`，与 store 无关 |
| 可提取的纯入口 | `RuleBasedAdapter`（`adapters/sites/rule-based.ts`）import 只有 `node-html-parser` + types，零 store / 零 barrel，可直接在 CLI 构造实例 |
| 合并逻辑位置 | `useNovel.ts` 的 `mergeSourceBooks`(:281) / `finalizeMergedResults`(:320) 是**私有函数**，按 `novelMergeKey(title, author)` 合并、按 sourceCount 排序；`stripTitleCategoryTags` / `sanitizeLatestChapterText` 是 export 纯函数 |
| 匹配纯函数 | `adapters/match.ts` 的 `normalizeNovelKey` / `novelMergeKey` / `pickBestMatch` 零 store，可进 cli-kit |
| **没有内置书源** | factory 只注册 `localNovelAdapter`（本地导入书）+ 用户 `customRules`；仓库里没有可供 CLI 直接用的内置书源 JSON。CLI 兜底必须让用户导入规则（计划 §7 的 `zplayer novel source import`） |
| 规则存储 | `useNovelSourceStore().customRules` 用 `persist: true`；`importRules(json)` 按 origin + LWW（updatedAt）去重。规则 JSON **可能含 cookies 凭据** |
| 出参字段风险 | `NovelSearchResult` 有 `url?`，`NovelBook` 有 `latestChapterUrl?` / 正文链接——一律不进 MCP 出参；`coverUrl` 是图片地址可保留 |
| cli-kit 现状 | 无 novel 导出；`verify-cli-kit.mts` 必需名单需同步 |
| 依赖 | `node-html-parser@^7.1.0` 已在 shared 依赖，纯 Node，可进 CLI bundle |

## 决策

1. **不引入全局注册缝**：App 的 factory / store / useNovel / gate 保持原样或仅转发，CLI 另走显式入参路径。
2. **新建纯内核模块** `packages/shared/src/novel/adapters/cli-search.ts`：
   - `createNovelAdapters(rules: NovelSourceRule[]): INovelAdapter[]`（`new RuleBasedAdapter(rule)`，非法规则跳过，按 `ruleKeyFromOrigin` 去重）；
   - `runNovelSearch(keyword, adapters, opts)`：并发、单源 `withSourceTimeout`、失败不连坐、按 `novelMergeKey` 合并、首选源置顶、sourceCount 排序；health 门控/熔断通过**显式可选**回调注入（CLI 不传 = 不门控，与 Pinia 未就绪时 App 行为一致）。
   - 把 `useNovel.ts` 的 `mergeSourceBooks` / `finalizeMergedResults` 搬到这里（export），原文件改为 import 并 re-export，App 行为不变。
3. **gate 不复制**：`isSourceGated` 的健康层读 store 留在原文件；CLI 只用模块级 breaker 的纯函数（如需，抽 `isSourceBreakerActive` / `reportOutcome` 到 `novel-source-gate.ts` 的纯导出，App 继续用壳函数）。
4. **cli-kit 加导出**：`novel/adapters/types`、`novel/adapters/rule-types`（type-only 为主）、`novel/adapters/match`、`novel/adapters/cli-search`；`verify-cli-kit.mts` 同步。确认 `cleanText` 所在的 `adapters/utils.ts` 是否带 barrel import——若有则改为相对精确模块（同音乐步的做法）。
5. **CLI 书源配置**：`config/store.ts` 加 `novelRules: NovelSourceRule[]` 键（类型从 cli-kit 取），存 `configDir/novel-rules.json`（POSIX 0600，规则可能含 cookies）。新增 `zplayer novel source import <json文件或url> | list | remove`，导入后按 origin/LWW 去重；**任何 CLI/MCP 出参都不回规则全文与 cookies**。
6. **`search_reading` MCP 工具**：入参 `domain: 'novel' | 'comic'`、`keyword`、`limit?`、`timeoutSeconds`；本步 novel 分支用 `runNovelSearch` + 显式规则清单，出参只有 `title / author / site / bookId / sourceCount / status / latestChapter`，**无 url / 正文 / 凭据**；comic 分支本步返回明确「第 8 步支持中」提示，不编造结果。
7. skill `skills/zplayer-reading/SKILL.md`（本步写小说部分，第 8 步补漫画）；README / AGENTS / 四处工具清单断言同步。

## 明确不做

- 不做小说章节正文 / 书架 / 追更工具（`check_updates` 已有，追更清单复用）。
- 不做书源规则在线市场/发现，只支持用户显式导入 JSON / URL。
- 不把规则里的 cookies 回传给模型，也不凭规则内容猜播放/阅读地址。

## 验证

1. `pnpm --filter @zplayer/shared typecheck` + 全部 novel 单测原样通过（证明 App 行为不变）；`verify:cli-kit` 新增导出可用。
2. `pnpm --filter @zplayer/cli typecheck/test/build`、`node apps/cli/scripts/mcp-smoke.mjs`（Node 22 + Node 20）；esbuild gate-2/gate-3 仍 clean。
3. 新增 `test/novel-find.test.ts`：显式规则构造、按 title+author 合并、单源失败不连坐、出参零 `url`（含 `latestChapterUrl`）、`zplayer novel source import` 的 LWW 去重与配置隔离（ZPLAYER_CLI_CONFIG_DIR）。
