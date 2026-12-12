# zplayer-mcp 音乐搜索（第 6 步）实施计划

> 总计划：`docs/superpowers/plans/2026-12-12-zplayer-mcp-find-and-play.md` 批次 D 第 6 步。
> 前置：第 3/4/5 步已提交；MCP 现有 14 个工具。开工前先读总计划 §7 与本文件。

## 前置核实结论（2026-12-13，逐条对照 spec §7 的待核实锚点）

| 锚点 | 核实结果 |
|---|---|
| `music/adapters/factory.ts:48` | 属实：`useMusicPluginStore().enabledBuiltinKeys`（在 `syncBuiltinAdapters()` 内） |
| `music/adapters/factory.ts:66` | 属实：`useMusicPluginStore().getAllAdapters()`（在 `syncPluginAdapters()` 内） |
| `adapters/netease.ts:140` | 属实：`deviceId: useNeteaseDeviceStore().ensure()`（`buildEapiHeader()` 内）；store 用 `defineStore` + `persist: true`，纯 Node 无 Pinia 会抛 |
| 可提取的纯工厂 | `factory.ts:23-38` 的 `createBuiltinAdapter(key)` 是零 store 的 switch，覆盖 `BUILTIN_MUSIC_SOURCES` 七个 key：`netease / kuwo / kugou / qq / migu / bilibili / qianqian` |
| 现有跨源引擎 | `factory.ts:241-280` 的 `crossSourceSearchPage(keyword, page)` 做并发、`Promise.allSettled`、按 `source:id` 去重、`isEnd` 聚合；但入口 `ensureSources()` 读 store，不能直接给 CLI 用 |
| **门禁阻断点** | `bilibili/kugou/kuwo/netease/qq` 五个 adapter `import … from '@zplayer/shared/core'`；`core/index.ts` 含副作用 `import './abort-shim'` + `import './persist-migrations'`，正是 esbuild gate-2 的禁运模块。`migu/qianqian` 经 `./base` 同样中招 |
| 可替换的精确模块 | `core/http.ts` 提供 `useHttpClient` / `http` / `proxyUrl`；`core/wbi-sign.ts` 提供 `BILI_HEADERS` / `signedGet`；`core/storage.ts` 提供 `getStorageSync` / `setStorageSync`（平台存储注入点，App 与 CLI 都能注入） |
| cli-kit 现状 | 无任何 music 导出；`verify-cli-kit.mts` 必需名单需同步加名 |
| 出参字段风险 | `MusicSong` 带 `url?` / `lyricText?` / `lyricTranslation?` / `lyricYrc?`，`MvDetail.urls` 是直链表——这些字段一律不进 MCP 出参 |

## 决策

1. **不引入全局注册缝**（总计划红线）。App 侧 factory/store 保持原样；CLI 侧另走一条显式入参路径，不修改 App 行为。
2. **新建纯工厂模块** `packages/shared/src/music/adapters/builtin-factory.ts`：导出 `createBuiltinMusicAdapter(key)`（七 key switch，构造失败返回 null）与 `createBuiltinMusicAdapters(keys)`。零 store / 零 barrel / 零副作用，`export *` 进 cli-kit。原 `factory.ts::createBuiltinAdapter` 改为转发，导出面不变。
3. **改写五个 adapter + base.ts 的 barrel import** 为精确模块（`@zplayer/shared/core/http`、`core/wbi-sign`、`core/types`）。纯机械替换，App 行为不变；由 `verify:cli-kit` + esbuild gate-2 双门禁证明。
4. **网易 deviceId**：新增纯模块 `music/adapters/netease-device.ts`，用 `core/storage` 的 `getStorageSync/setStorageSync` 实现 `ensureNeteaseDeviceId()`（仍 52 位大写 hex、跨会话稳定）。`netease.ts` 改引纯函数；原 `stores/netease-device.ts` 变成薄包装（保留 `deviceId` ref 与 `ensure()`，内部委托纯函数）。**风险点**：持久化 key 必须与旧 pinia persist key 对齐，否则用户 deviceId 一次性重置（网易风控只影响稳定性，不致命）；实施时先核对旧 key 名再定。
5. **CLI 显式入参引擎**：`apps/cli/src/core/music-find.ts`，输入 `keys: string[]`（默认全部内置平台），自己 `Promise.allSettled` 并发搜，按 `source:id` 去重，返回 `{songs, coverage, timedOut}`；**不复制 shared 去重/打分逻辑**——把 `factory.ts::crossSourceSearchPage` 的纯内核抽成 `runMusicSearch(keyword, adapters, page)` 显式入参版本，工厂方法转发给它。
6. **`search_music` MCP 工具**：入参 `keyword` / `limit?` / `platforms?` / `timeoutSeconds`；出参只有 `title / artist / album / source / platformName / duration / vip?`，**不含 url / 歌词 / 直链**；压 `runWithDeadline`，到点回已完成平台并标 `timedOut`（与 `search_video` 同口径，且必须避免 `coverage` 撒谎）。
7. **skill** `skills/zplayer-music/SKILL.md`（选工具 / 结果怎么读 / 交付 / 三条边界 / 找不到时怎么办）；README / AGENTS / 四处工具清单断言同步。

## 明确不做

- 不做音乐播放 / 歌词 / 歌单工具（本步只解决"找歌"）；播放走已有桌面端或 `zplayer play`。
- 不给 CLI 加音乐插件系统（插件适配器仍需 Pinia，CLI 只用内置七平台）。
- 不改 App 的 factory / store 行为，不引入插件注册缝。

## 验证

1. `pnpm --filter @zplayer/shared typecheck`、`verify:cli-kit`（新增导出全部可用）、相关 music 单测原样通过（尤其 `netease-stream` 的 deviceId 用例）。
2. `pnpm --filter @zplayer/cli typecheck/test/build`、`node apps/cli/scripts/mcp-smoke.mjs`（Node 22 + Node 20）；gate-2/gate-3 必须仍 clean（证明 vue/pinia/abort-shim/persist-migrations 没进包）。
3. 新增 `test/music-find.test.ts`：纯工厂七 key、去重、单平台失败不连坐、出参零 `url` / 零歌词。
4. 桌面端 `useMusicPluginStore().enabledBuiltinKeys` 行为不变（原 factory 转发后测试通过即证明）。
