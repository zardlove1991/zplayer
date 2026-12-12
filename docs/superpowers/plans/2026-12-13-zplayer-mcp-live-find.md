# zplayer-mcp 找台 / 节目单 / 回看（第 3 步）实施记录

> 总计划：`docs/superpowers/plans/2026-12-12-zplayer-mcp-find-and-play.md` 批次 D 第 3 步。
> 本文件记录开工前的「前置核实」结论与实际落地，供后续步骤对齐。

## 前置核实（2026-12-13）

1. **两个 `parseXmltv` 语义差异**（spec §4.4 / §7 锚点）
   - `packages/shared/src/live/iptvParser.ts::parseXmltv(text: string)`：regex 实现，属性顺序硬编码 `channel→start→stop`，仅收文本，主流源（iptv-org / WebGrab+Plus）属性乱序时整单 0 条。
   - `packages/shared/src/live/xmltvParser.ts::parseXmltv(input: EpgPayload)`：indexOf/手写状态机实现，属性顺序无关，时区后缀可选，`decodeEpgText` 自动处理 `.xml.gz`（pako）/ GBK / UTF-8，是 epg store 当前用的修复版。
   - 决定：保留 `iptvParser` 的旧名导出不破坏消费方；把稳健版以别名 `parseEpgXmltv` 进 cli-kit，同时具名导出 `decodeEpgText` / `parseEpg` / `parseEpgChannelNames`。**不用 `export *`**，否则 `parseXmltv` 与 `parseXmltvTime` 双双歧义。
2. **回看模板渲染**：`packages/shared/src/live/catchup.ts::renderCatchupUrl` 是纯函数（零副作用/零 barrel），整文件 `export *` 进 cli-kit；无 catchup 模板返回 null，禁止硬拼旧签名 URL。
3. **直播片单来源**：桌面端扩展桥 `/api/sites` 只有视频源，没有直播源；助手接口（第 4 步）尚未做。所以本步直播片单只来自 CLI 登记的订阅（m3u/txt/TVBox lives），经 `createSubscriptionProvider` + `mergePacks().live` 解析。

## 落地

- `packages/shared/src/cli-kit.ts`：显式具名导出 xmltvParser 的 `decodeEpgText` / `parseEpg` / `parseEpgXmltv` / `parseEpgChannelNames` / `EpgPayload`，`export * from './live/catchup'`；`verify-cli-kit.mts` 必需名单同步。
- `apps/cli/src/core/live-find.ts`（新）：找台（名称归一 + 前 3 线路探活）、节目单（前后 6 小时）、回看（catchup 模板渲染）。频道句柄 `c1…` 进程内 30 分钟过期；裸流地址只放 `zplayer://play?url=` 深链，不进结构化出参。
- `apps/cli/src/mcp/tools.ts`：新增三个只读工具 `find_channel` / `channel_guide` / `catchup`；`test/mcp-tools.test.ts` 句柄错误路径断言；`skills/zplayer-live/SKILL.md`；README / AGENTS 同步。

## 验证

- `pnpm --filter @zplayer/shared verify:cli-kit`、`pnpm --filter @zplayer/shared typecheck`
- `pnpm --filter @zplayer/cli typecheck` / `test` / `build`、`node apps/cli/scripts/mcp-smoke.mjs`（Node 22 + Node 20）
- 工具清单四处断言同步（mcp-tools / mcp-server / mcp-smoke / skill）。
