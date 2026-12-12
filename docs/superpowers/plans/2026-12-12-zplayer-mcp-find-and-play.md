# zplayer-mcp 找片（视频 / 直播 / 音乐 / 小说 / 漫画）Implementation Plan

**Goal:** 让 `zplayer-mcp` 从三个源体检工具扩展到能找片，覆盖视频 / 直播 / 音乐 / 小说 / 漫画；有桌面端时用桌面端片单与引擎、以深链或局域网分享链接交付，没有桌面端时用 CLI 自配片单加本机网页播放器交付。

**Architecture:** MCP 进程内按「桌面端在线 / 桌面端缓存 / CLI 自配」三态解析片单 → shared 里的搜索引擎（从 `useFilm` 拆出、显式入参）与匹配打分 → 结果同名合并成短句柄 → 交付分两路（深链唤起桌面端 / 本机网页播放器）。第 2 步复用桌面端 `share-server.js`（纯 Node、已留解析桥注入点），把解析桥从渲染层换成 Node 适配器链。

**Tech Stack:** TypeScript、`@zplayer/shared` src 直编、esbuild bundle（门禁②③）、vitest（串行 `fileParallelism:false`）、commander、`@modelcontextprotocol/server` v2、zod。Node ≥ 20（CI 是 Node 20）。

**Spec:** `docs/superpowers/specs/2026-12-12-zplayer-mcp-find-and-play-design.md`（已定决策见 §3，核实修正见 §4，待核实锚点见 §7）。

---

## 全局约束（每个任务隐含遵守）

- **顺序**：批次 A（第 0 步）→ B（第 1 步）→ C（第 2 步）→ D（第 3–8 步）。A 可与 B 并行；B、C 各自可独立交付；D 的每一步开工前必须先做它自己的「前置核实」。
- **MCP 铁律**（`apps/cli/src/mcp/tools.ts` 头部）：出参一律过 `redactDeep` / `safeString`；每次调用压在 `runWithDeadline` 内（上限 25s，客户端普遍 30s 超时）；入参 URL 先过 `checkUrl` 预检。**播放地址不交给模型**——新工具的出参不得含播放地址。
- **只读面**：`track_title`（第 5 步）是唯一例外，其余工具全部只读。不做让模型改片单的工具。
- **门禁两层不许绕**：`pnpm --filter @zplayer/shared verify:cli-kit`（纯 Node import 不抛错）+ `apps/cli/scripts/build.mjs` 的 esbuild metafile 断言（产物无 `vue` / `pinia` / `vue-demi` / `persist-migrations` / `abort-shim`；MCP 产物另断言无 commander / CLI 子命令 / builtin 供应方）。往 `cli-kit.ts` 加导出前先确认目标文件零 barrel / 零 store / 零副作用 import。
- **地址门禁只在 MCP 进程装**（`src/platform/host-gate.ts`）：环回地址会被拒，所以**访问桌面端本地桥的客户端必须走 `node:http` 直连固定的 `127.0.0.1` + 固定端口段**，不能用全局 `fetch`。目标地址不由模型控制。
- **零业务重写**：搜索、匹配、解析一律 import `@zplayer/shared`；CLI 内新写的纯函数不许复制 shared 已有逻辑。
- **验证口径**：不跑全仓 type-check（mobile 有存量类型债）。验证 = 相关包 vitest + 两层门禁 + `pnpm --filter @zplayer/cli typecheck` + `node apps/cli/scripts/mcp-smoke.mjs`。**改动 MCP 相关代码后本机用 Node 20 再跑一遍**（全套用例 + 冒烟）。
- **测试文件数守卫**：`cli.yml` 会比对 `apps/cli/test` 下的 `*.test.ts` 数量与 vitest JSON 报告里的 `testResults.length`，新增测试文件不会被漏跑。
- **commit**：中文 conventional（`feat(cli): …` / `refactor(shared): …` / `feat(desktop): …`）。
- **文档同步**：`apps/cli/README.md`、`apps/cli/skills/*/SKILL.md`、`AGENTS.md` 的 `apps/cli` 条目随对应任务更新。

## Review Focus（最易咬人的失败模式）

1. **搬移改了 App 行为**——`useFilm` / `useSourceSwitch` 的调用方（`Detail.vue`、`Player.vue`、浏览器插件）必须零改动通过原有测试；`match-score.ts` 必须在原位置留 re-export。
2. **句柄串台**——句柄缓存按「片 + 源」维度，缓存 key 用原始位次而非过滤后位次（与 `useSharePoster` 的 `playFlag#epIndex` 同款教训）。
3. **片单来源被误报**——`listOrigin` 与 `listFetchedAt` 必须如实反映走的是在线 / 缓存 / CLI 自配，不能把缓存伪装成在线。
4. **coverage 撒谎**——`timedOut` 不等于「源挂了」，`skipped` 要按原因分类（emby / drpy / 停用 / 非公网），模型靠它回答「是不是没搜全」。
5. **出参泄漏播放地址**——`search_video` 只回片名 / 年份 / 备注 / 来源名与主机 / 匹配分 / 深链，播放地址留在播放器与桌面端内部。
6. **本机播放越权暴露**——`zplayer play` 默认只绑 `127.0.0.1`；`--lan` 才开 `0.0.0.0`。
7. **MCP 退出导致播放页失效**——播放必须由独立的 `zplayer play` 子进程承载，不挂在 MCP 进程上。

---

## 与 spec 的关系

本计划按 spec §4 的核实修正执行（助手接口端口段 28930–28949、share-server 只需加 `options.host`、直播解析器的 `parseXmltv` 重名坑等）。spec §7 的待核实锚点在各任务的「前置」里逐条解决，**不在计划里假设它们成立**。

---

## 文件结构总览

```
packages/shared/
├── src/video/cross-search.ts                  # B/Task 4 新增（引擎，显式片单入参）
├── src/video/composables/useFilm.ts           # B/Task 4 改（转发）
├── src/video/utils/tmdb-keyword.ts            # B/Task 5 新增
├── src/video/match-score.ts                   # B/Task 5 新增
├── src/video/composables/useSourceSwitch.ts   # B/Task 5 改（re-export）
├── src/video/tmdb.ts                          # B/Task 5 改（改为从新文件取）
├── src/cli-kit.ts                             # B/Task 6 改（加导出）
└── scripts/verify-cli-kit.mts                 # B/Task 6 改（必需名单）

apps/cli/
├── src/core/site-list.ts                      # B/Task 7 新增
├── src/core/title-groups.ts                   # B/Task 8 新增
├── src/core/handles.ts                        # B/Task 9 新增（句柄表）
├── src/mcp/tools.ts                           # B/Task 9 改（search_video / check_my_sources）
├── src/commands/search.ts                     # B/Task 10 新增
├── src/commands/doctor.ts                     # B/Task 10 新增
├── src/commands/probe.ts                      # B/Task 10 改（createProgram 注册两行）
├── src/commands/play.ts                       # C/Task 15 新增
├── src/config/store.ts                        # B/Task 7、C/Task 15 改（片单缓存 / 播放进度键）
├── src/play/resolve-bridge.ts                 # C/Task 14 新增（Node 适配器链）
├── test/{site-list,title-groups,search,doctor,play}.test.ts   # B/C 新增
└── skills/{zplayer-find,zplayer-setup}/SKILL.md               # B/Task 12 新增

apps/desktop/
├── electron/main.js                           # A/Task 1–2 改（深链透传 + 冷启动全动作）
├── electron/extension-bridge-service.js       # A/Task 3 改（/health 报 shell）
├── electron/share-server.js                   # C/Task 13 改（options.host）
└── packages/desktop-ui/src/App.vue            # A/Task 1–2 改（转发 site/ep/flag）
```

---

# 批次 A：第 0 步（桌面端三处小改）

可与批次 B 并行。三处都是几行的量，做完第 1 步的深链就能一步到位。

### Task 1: `zplayer://open` 透传 `site` / `ep` / `flag`

> **审核修正（2026-12-12）**：锚点已核实。`main.js` 的 `handleDeepLink`（:1753-1778）在 `open` 分支只发 `{ id }`（:1770-1772）；`App.vue:320-324` 用 `router.push({ name: 'Detail', params: { id } })`（注释明确 path 形制会落 catch-all，必须用 name+params），没有 query。

- [ ] `main.js`：`open` 分支读取 `site` / `ep` / `flag` 并随 `deep-link:open` 一起下发，缺省不带。
- [ ] `App.vue`：`deep-link:open` 与冷启动 `open` 两处共用一个 query 构造（空值不进 query）。`Detail.vue` 已经在读 `route.query.ep`（:63）、`route.query.flag`（:70）、`route.query.site`（:294），**不要改 `Detail.vue`**。
- [ ] **验证**：`start zplayer://open?id=<vodId>&site=<siteId>&ep=2&flag=<flag>` 热启动能直接落到对应源的对应集；缺参数时行为与现在一致。

### Task 2: 冷启动时 `search` 与 `open` 也生效

> **审核修正（2026-12-12）**：范围比初稿小。渲染层**已经**按 `action` 分发冷启动深链（`App.vue:362-374`：认 `action:'search'` + `keyword`、`action:'open'` + `id`，否则按 `url` 走 play——注释写明这是 Tauri 的全动作形状，Electron 侧当时只回 `{url,name}`）。所以主进程只要把 `take` 的返回形状补齐即可，渲染层只差给 `open` 带上 query。

- [ ] `main.js` 的 `zplayer:deep-link:take`（:934-948，现在 `parsed.hostname !== 'play'` 直接 `return null`）放宽到三个动作，返回 `{ action, url?, name?, keyword?, id?, site?, ep?, flag? }`；`play` 的 http/https 白名单不能放宽。
- [ ] `App.vue` 冷启动的 `open` 分支（:367-370）补 query，与 Task 1 的热启动口径一致。
- [ ] **验证**：桌面端未运行时 `start zplayer://search?q=庆余年` 与 `start zplayer://open?id=…&site=…` 都能落到对应页面；`zplayer://play?url=file:///etc/passwd` 仍被拒。

### Task 3: 本地桥 `/health` 报 `shell`

- [ ] `apps/desktop/electron/extension-bridge-service.js`：`/health` 响应（现在是 `{ ok, service, sites }`）增加 `shell: 'electron'`。
- [ ] **注意**：该服务不走 `local-service-kit`，端口与 service 标识来自 `@zplayer/shared/extension-bridge/contracts`；若要同步 Tauri 侧的字段，改 `apps/desktop-tauri/src-tauri/src/ext_bridge_cmd.rs`（Tauri 对齐后补，本任务只保证 Electron 侧有字段）。
- [ ] `apps/desktop/electron/extension-bridge-service.test.js`：补 `/health` 含 `shell` 的断言。
- [ ] **验证**：`pnpm --filter @zplayer/desktop test`（或该测试文件所在命令）绿。

---

# 批次 B：第 1 步（视频找片）

### Task 4: shared 拆出 `video/cross-search.ts`

> **审核修正（2026-12-12）**：搬移必须保住 `useFilm.ts` 的**导出面**——`CROSS_SEARCH_MAX_TOTAL`（:82）与 `CrossSearchHit` / `SourceSearchOutcome` / `CrossSourceSearchSummary` / `CrossSourceSearchOpts` 四个接口都有外部消费方（`use-cross-search-session.ts:5`、`desktop-ui/src/views/Search.vue:19`）。新模块要导出它们，`useFilm.ts` 保留 re-export。
>
> 拆移点已核实：`searchOneSite`（:160）、`runRound`（:253）、`crossSourceSearch`（:285，single-flight 走模块级 `inflightRounds` :108）、`retrySourceSearch`（:338）。四处都只依赖 `useSource()` 的 `sites`（= `siteStore.enabledSites`）与 `getAdapter`；`getAdapter`（`useSource.ts:18-28`）就是 `siteStore.sites.find` + `createAdapter(site)` + catch 返回 null，CLI 可直接传 `createAdapter`（cli-kit 已导出 `video/adapters/factory`）。

- [ ] 新增 `packages/shared/src/video/cross-search.ts`：四块搬出，片单与 adapter 工厂改成**显式入参**（`sites` 传普通数组而非 ref，`getAdapter` 由调用方给），不读 store。模块级 `inflightRounds` 随迁，保证 flight 语义只有一份。
- [ ] `useFilm()` 改成转发，并 re-export 上面列的常量与四个接口。
- [ ] **验证**：`pnpm --filter @zplayer/shared test` 里 `use-film-cross-search` 与 `use-film-guards` 原样通过（证明搬移没改行为）。

### Task 5: shared 拆出 `tmdb-keyword.ts` 与 `match-score.ts`

> **审核修正（2026-12-12）**：`tmdb.ts:12` 是 `import { http, proxyUrl } from '../core'`——确认就是被门禁禁止的 barrel；`tmdbNormName`（:214）、`cleanTmdbKeyword`（:300）本身是纯函数。`useSourceSwitch.ts` 顶部 `:6` 就 `import { cleanTmdbKeyword, tmdbNormName } from '../tmdb'`，所以 **`match-score.ts` 必须从新的 `utils/tmdb-keyword.ts` 取这两个函数**，不能继续指 `../tmdb`（否则把 barrel 又拖回 CLI 的模块图）。
>
> `scoreVideoMatch`（:69）与 `rankSearchHits`（:140）都是模块级 `export function`，不在 composable 里；文件里 `useSource()` 的首次使用在 :203（即两个纯函数之后），实现时确认 :69–:200 区间零 store 依赖。

- [ ] 新增 `video/utils/tmdb-keyword.ts`：搬出 `tmdbNormName`、`cleanTmdbKeyword`。`tmdb.ts` 改为从新文件取，导出面不变。
- [ ] 新增 `video/match-score.ts`：搬出 `scoreVideoMatch`、`rankSearchHits`，依赖从 `utils/tmdb-keyword` / `core/concurrency` / 类型取；**原位置保留 re-export**（`Detail.vue`、`Player.vue`、浏览器插件在用）。
- [ ] **验证**：`use-source-switch`、`use-cross-search-session`、`search-relevance` 三份测试原样通过；`tmdb.test.ts` 通过。

### Task 6: cli-kit 加导出

- [ ] `packages/shared/src/cli-kit.ts` 加 `cross-search` / `tmdb-keyword` / `match-score` / `title-normalize` 四行导出（当前文件是 29 行的白名单 `export *` 清单）。
- [ ] 加之前逐个确认目标文件零 barrel / 零 store / 零副作用 import；`title-normalize.ts` 要额外确认与既有导出**没有重名**（`export *` 遇到重名会变成歧义导出）。
- [ ] `packages/shared/scripts/verify-cli-kit.mts` 的必需名单同步加名。
- [ ] **验证**：`pnpm --filter @zplayer/shared verify:cli-kit` 绿。

### Task 7: CLI `src/core/site-list.ts`（三态片单解析）

- [ ] 片单解析顺序：**桌面端在线 → 上次取到的桌面端片单缓存 → CLI 订阅与内置包**（复用 `src/providers/{subscription,builtin,merge}.ts`）。
- [ ] 桌面端在线：探测 `127.0.0.1:29070–29089` 的 `/health`（认 `service` 标识，防误认窗口内其它服务），再取 `/api/sites`。**用 `node:http` 直连**，不用全局 `fetch`（MCP 地址门禁会拦环回）；端口段与目标地址是常量，不由模型控制。
- [ ] 取到后在本机留一份缓存（`src/config/store.ts` 加键），桌面端没开时用它，并在出参里如实给 `listOrigin` 与 `listFetchedAt`。
- [ ] 过滤并计数：跳过 Emby、drpy、停用、非公网的源，按原因进 `coverage.skipped`。
- [ ] 两份片单都没有时返回「没有可用片单」并提示 `zplayer source add`（`src/commands/source.ts` 已有该命令），**不报错**。
- [ ] **验证**：新增 `test/site-list.test.ts`——假桥（真实 socket）+ 缓存命中 + 全空三态；`pnpm --filter @zplayer/cli test`。

### Task 8: CLI `src/core/title-groups.ts`（同名合并）

- [ ] 纯函数：按片名归一（复用 `title-normalize`）、季、年份归并，同名片合成一条，源挂在下面。
- [ ] **验证**：新增 `test/title-groups.test.ts`，覆盖同名不同季、同名不同年份、繁简与全半角差异。

### Task 9: `search_video` 与 `check_my_sources`

- [ ] `src/mcp/tools.ts` 按现有 `tool()` / `ToolDef` / `ToolOutcome` 模式加两个工具；出参一律走 `finish()`（`redactDeep` + `safeString`）。
- [ ] `search_video` 入参 `keyword` / `year?` / `limit?`；出参形状按 spec §5（`listOrigin` / `listFetchedAt` / `coverage` / `titles[].handle` / `handoff` / `timedOut`）。**出参不含播放地址**，只含来源名与主机。
- [ ] 句柄表 `src/core/handles.ts`：进程内解析，缓存约十分钟；缓存 key 用**原始位次**而非过滤后位次。
- [ ] 到 25 秒预算返回已完成的部分并标 `timedOut`（走现有 `onAbort` / `DeadlineError` 收尾）。
- [ ] `check_my_sources`：对已配的全部片单跑体检，不用贴地址。
- [ ] **验证**：新增 `test/search.test.ts`（假 CMS，真实 socket）。

### Task 10: `zplayer search` 与 `zplayer doctor`

- [ ] 新增 `src/commands/search.ts`（表格 / JSON 双输出，沿用 `probe` 的 `--json` / `--table` 口径）与 `src/commands/doctor.ts`（Node 版本、fake-ip、桌面端是否在线、有没有片单）。
- [ ] `src/commands/probe.ts` 的 `createProgram` 里各加一行注册。
- [ ] **验证**：`test/commands.test.ts` 与新增 `test/doctor.test.ts`。

### Task 11: 测试断言同步

- [ ] 四处写死工具清单的断言同步加两个新工具：`test/mcp-tools.test.ts`、`test/mcp-server.test.ts`、`scripts/mcp-smoke.mjs`、`test/skill.test.ts`。
- [ ] **验证**：`pnpm --filter @zplayer/cli test` + `node apps/cli/scripts/mcp-smoke.mjs`；Node 20 再跑一遍。

### Task 12: 文档与 skill

- [ ] `apps/cli/README.md`、`AGENTS.md` 的 `apps/cli` 条目。
- [ ] 新增 `skills/zplayer-find/SKILL.md` 与 `skills/zplayer-setup/SKILL.md`（结构：怎么选工具 / 结果怎么读 / 交付 / 三条边界 / 找不到时怎么办；skill 不带脚本，要跑的都做成子命令）。
- [ ] `test/skill.test.ts` 从检查一个 skill 改成遍历整个 `skills/` 目录：名称与目录一致、版本号与包一致、正文覆盖了自己提到的工具。
- [ ] **验证**：`pnpm --filter @zplayer/cli test`、`pnpm --filter @zplayer/cli build`（门禁②③）。

### 批次 B 收尾验证

- [ ] `pnpm --filter @zplayer/shared verify:cli-kit`、`pnpm --filter @zplayer/cli typecheck`、`pnpm --filter @zplayer/cli test`、`pnpm --filter @zplayer/cli build`、`node apps/cli/scripts/mcp-smoke.mjs`（Node 22 + Node 20）。
- [ ] 桌面端开着时对公网源调 `search_video`：来源与桌面端自己搜的一致，深链能打开对应源的那部片。
- [ ] 关掉桌面端再调：走缓存，`listFetchedAt` 如实显示。
- [ ] `npm pack --dry-run` 仍是零运行时依赖。

---

# 批次 C：第 2 步（没有桌面端时的本机网页播放器）

### Task 13: share-server 加 `options.host`

- [ ] `apps/desktop/electron/share-server.js`：`listenOn`（约 :2734）与 `start()` 里的 `bindFirstFree`（约 :2753）现在都写死 `'0.0.0.0'`；加 `options.host`，默认保持 `0.0.0.0`（**桌面端行为不变**）。
- [ ] **不要改** `prepare()` 里的局域网 IPv4 检查（:2772–2773）——`resolveLan` 已由 `options.resolveLanAddresses || lanAddresses`（:2164）注入，CLI 侧传 `() => ['127.0.0.1']` 即可。
- [ ] **验证**：`apps/desktop/electron/share-server.test.js` 全绿；新增 `options.host` 的用例。

### Task 14: Node 解析桥适配器链

- [ ] 新增 `apps/cli/src/play/resolve-bridge.ts`：详情 → 线路 → 集 → `getPlayUrl` → `resolveMediaFromPlayPage`，与 `src/probe/video.ts` 现有的 `probePlay` 同一条链。
- [ ] CLI 侧自己 `createShareServer({ requestResolve, requestCmd, resolveLanAddresses, host })` 持有实例，**不走**模块级 `ensureShareServer()`（那个用的是转发给渲染层的 `defaultRequestResolve`）。
- [ ] share-server 现在在 `apps/desktop/electron/` 下，CLI 先用相对路径经 esbuild 打进包；是否搬到 `packages/` 另议。
- [ ] **验证**：新增 `test/play.test.ts`（假 CMS + 真实 socket）。

### Task 15: `zplayer play` 子进程

- [ ] 新增 `src/commands/play.ts`：先 `start()` 再 `prepare()`（顺序与桌面端一致，`prepare()` 在服务未启动时会拒）。
- [ ] 默认只绑 `127.0.0.1`（Task 13 的 `options.host`），`--lan` 才开 `0.0.0.0`（此时链接就是局域网分享链接）。
- [ ] **独立进程承载**：MCP 进程随 AI 客户端关闭而退出，播放页不能跟着失效；空闲一段时间后自动退出。
- [ ] 播放页上报的进度写回 CLI 配置目录（`src/config/store.ts` 加键），供第 5 步「接着看」使用。

### Task 16: `play_locally` MCP 工具

- [ ] 入参是 Task 9 的句柄 + 集号；返回本机链接并自动打开浏览器（**参数数组，不经 shell**）。
- [ ] 出参过 `finish()`，**不含播放地址**（播放地址由本机 `/stream` 代理在内部使用，代理负责注入 UA / Referer）。
- [ ] **验证**：`test/mcp-tools.test.ts` 断言同步；`scripts/mcp-smoke.mjs` 同步。

### Task 17: 批次 C 收尾

- [ ] `zplayer play` 起的服务默认只监听 `127.0.0.1`；加 `--lan` 后手机能扫。
- [ ] 没有局域网 IPv4 的机器上本机播放仍能出链接。
- [ ] MCP 客户端退出后，播放页由 `zplayer play` 子进程继续承载，空闲后自动退出。
- [ ] 文档同步（README / AGENTS.md / SKILL.md）。

---

# 批次 D：第 3–8 步（先做前置核实，再各自成文）

这四步的锚点多数未核实（spec §7），**不要按本节直接开工**。每步开工前先把「前置」做完，再写自己的计划文件。

### 第 3 步：直播

- [ ] **前置**：`packages/shared/src/live/iptvParser.ts` 与 `xmltvParser.ts` 各有一个 `parseXmltv`（:251 / :299），确认两者语义差异；`cli-kit.ts` 已从 `iptvParser` 导出 `parseXmltv` / `parseXmltvTime`，再 `export * from './live/xmltvParser'` 会造成歧义导出——先决定用哪个、怎么具名导出 `decodeEpgText`（`xmltvParser.ts:105`，函数已存在且有单测）。
- [ ] 工具：`find_channel(name)` / `channel_guide(channel, when)` / `catchup(channel, program)`（回看只对声明了回看模板的源有效）。
- [ ] 交付：有桌面端用 `zplayer://play?url=`，没有用第 2 步的本机播放器。
- [ ] skill：`skills/zplayer-live/SKILL.md`。

### 第 4 步：桌面端助手接口（只做 Electron）

- [ ] **前置**：确认 `apps/desktop/electron/local-service-kit.js` 账本里 28930–28949 仍空闲（现有 7 段，完整性测试锁死每段 `end ≤ 29109`、宽度 ≤ 40）。
- [ ] 新增 `apps/desktop/electron/assistant-bridge-service.js`：用 `local-service-kit`，只绑 `127.0.0.1`，校验 Host，除 `/health` 与配对外都要 token。
- [ ] 配对：MCP 首次使用时桌面端弹确认框，允许后下发 token，MCP 存进自己的配置目录；设置页可查看与撤销。
- [ ] 路由：`sources`（四类片单，含书源、漫画源规则，不含凭据）/ `search` / `open` / `share` / `history`。
- [ ] 渲染层新增 `packages/desktop-ui/src/assistant/commands.ts`，调用现有的模块级函数（`openVideoCardShare` / `openNovelBookShare` / `openComicCardShare`——**前置**：确认三者确为模块级导出、不依赖页面组件）。
- [ ] MCP 新增 `open_in_app` / `create_share_link` / `continue_watching`；桌面端在线时搜索改走它（drpy、Emby、音乐登录态都能覆盖）。
- [ ] 顺手收紧浏览器插件本地桥：`POST /api/play` 与 `POST /api/collection` 现在无 token，`text/plain` 简单请求不触发预检即可打到（spec §4.2）。
- [ ] Tauri 壳对齐后补。

### 第 5 步：追更与接着看

- [ ] CLI 配置增加追更清单；`track_title` 是 MCP 里唯一带写入性质的工具，工具标注里声明非只读，仅在用户明确要求时调用。
- [ ] `check_updates`：对追更清单逐个取详情，比对集数或最新章节。
- [ ] `continue_watching`：读第 2 步写回的进度。
- [ ] skill：`skills/zplayer-watchlist/SKILL.md`。

### 第 6–8 步：音乐 / 小说 / 漫画

- [ ] **前置**：核实三类 factory 读 store 的真实行号（spec §7 标为待核实：音乐 `factory.ts:48,66` + `netease.ts:140`；小说 `factory.ts:44` + `useNovel.ts:352` + `novel-source-gate.ts:36,80`；漫画 `factory.ts:74,115` + `useComic.ts:26`）。
- [ ] 做法统一：读 store 的地方留在原函数里，引擎本体改成显式入参，App 不变，Node 调用时传自己的清单。**不引入全局注册缝**，免得 App 启动时漏注册。
- [ ] 小说新增 `zplayer novel source import <json 或 url>` 与对应配置键；漫画自定义规则同小说；音乐平台内置不用配。
- [ ] 工具：`search_music`、`search_reading`（小说与漫画共用，用参数区分）。
- [ ] skill：`skills/zplayer-music/SKILL.md`、`skills/zplayer-reading/SKILL.md`。
