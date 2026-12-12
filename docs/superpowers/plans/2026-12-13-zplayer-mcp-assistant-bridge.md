# zplayer-mcp 桌面端助手接口（第 4 步）实施记录

> 总计划：`docs/superpowers/plans/2026-12-12-zplayer-mcp-find-and-play.md` 批次 D 第 4 步。
> 只做 Electron；Tauri 壳对齐后补。开工前先读总计划 §4.1/§4.2 与本文件。

## 前置核实（2026-12-13）

1. **端口段 28930–28949 空闲**：`apps/desktop/electron/local-service-kit.js` 的 `LOCAL_SERVICE_PORTS` 现有 7 段（pan 28888–28909 / drpy 28910–28929 / localMedia 29010–29029 / webdav 29030–29049 / share 29050–29069 / extBridge 29070–29089 / driveMedia 29090–29109）；完整性测试断言各段不重叠、`end ≤ 29109`、宽度 ≤ 40、段数 ≥ 6。领 28930–28949 零测试改动。
2. **三个分享入口确为模块级导出**：`packages/desktop-ui/src/composables/useSharePoster.ts` 的 `openVideoCardShare`(:419) / `openNovelBookShare`(:484) / `openComicCardShare`(:532) 都是 `export async function`，不依赖页面组件实例（内部走 `registerSharePosterMessageApi` 注入的桥）。渲染层 `assistant/commands.ts` 可直接 import。
3. **插件桥确有 text/plain 写面**：`apps/desktop/electron/extension-bridge-service.js` 的 `POST /api/play`(:339) / `POST /api/collection`(:344) 无 token；OPTIONS 只回 `GET, OPTIONS`，但 `text/plain` 简单请求不触发预检，body 照样 `JSON.parse` 生效。合法插件（`apps/extension/src/shared/desktop-sync.ts`）发送 `content-type: application/json`，因此按 Content-Type 收紧不影响一键同步。

## 落地清单

- [ ] `local-service-kit.js` 账本加 `assistantBridge: 28930–28949`。
- [ ] `apps/desktop/electron/assistant-bridge-service.js`：用 local-service-kit、只绑 127.0.0.1、Host 校验；`/health` 与 `/pair` 免 token，其余路由 token 门控。
- [ ] 配对：MCP 首次使用时经 `/pair/request` 触发桌面确认弹窗，允许后下发 token；CLI 存 `configDir()/assistant-token.json`（POSIX 0600）；设置/CLI 可查看与撤销。
- [ ] 路由：`sources`（四类片单，含书源/漫画规则，不含凭据）、`search`、`open`、`share`、`history`。
- [ ] `packages/desktop-ui/src/assistant/commands.ts`：调用三个模块级分享函数。
- [ ] MCP 新增 `open_in_app` / `create_share_link` / `continue_watching`；桌面端在线时 `search_video` 改走助手接口（覆盖 drpy / Emby / 音乐登录态）。
- [ ] 收紧插件桥两个 POST：只接受 `application/json`，`text/plain` 简单请求 415。
- [ ] Tauri 壳对齐后补（本步不做）。

## 验证

每步结束跑：`pnpm --filter @zplayer/shared verify:cli-kit`、`pnpm --filter @zplayer/cli typecheck/test/build`、`node apps/cli/scripts/mcp-smoke.mjs`（Node 22 + Node 20）、桌面端相关测试文件。工具清单四处断言同步。
