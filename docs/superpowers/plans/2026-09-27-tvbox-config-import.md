# TVBox 配置导入 — 实施计划

日期：2026-09-27
对应 spec：`docs/superpowers/specs/2026-09-27-tvbox-config-import-design.md`
范围：`packages/shared/src/tvbox`（新模块）+ `apps/desktop` 设置页
预估：4~6 天（含测试与真实验收）

---

## Task 1：shared 模块骨架 + 解析纯函数

**文件**：
- `packages/shared/src/tvbox/types.ts` — `TvboxSubscription` / `TvboxConfigRaw` / `TvboxSiteRaw` / `TvboxLiveRaw` / `SiteMappingResult` / `MultiRepoEntry`
- `packages/shared/src/tvbox/parse.ts` — 纯函数（零依赖，便于单测）：
  - `parseTvboxConfig(text: string): { kind: 'single'|'multi', sites?: TvboxSiteRaw[], lives?: TvboxLiveRaw[], multiUrls?: MultiRepoEntry[], name?: string }`
  - `resolveRelativeUrl(path: string, baseUrl: string): string`（`new URL(path, base目录)`，容错非法输入返回空串）
  - `stripMd5Suffix(v: string): string`（剥 `;md5;…`）
  - `mapSiteToSite(raw, subscriptionId, baseUrl): { ok: true, site: Site } | { ok: false, key, name, reason }`
  - `mapLivesToSources(raw[], subscriptionId, baseUrl): { sources: IptvSource[], skipped: SkippedEntry[] }`

**要点**：
- 映射规则严格按 spec §5 表格；`drpy.*\.min\.js` 判定注意大小写与 `./lib/` 前缀
- `Site.ext`：string → 解析相对路径；object → 原样透传；t1 的 `playUrl` 从 ext object 顶层取（factory 消费 `extConfig.playUrl`）
- lives `epgUrl` 仅当值不含 `{name}` / `{date}` 模板时导入

**验证**：`npx vitest run src/tvbox/`（Task 2 完成后）

## Task 2：fixture 单测

**文件**：`packages/shared/src/tvbox/__tests__/tvbox-parse.spec.ts` + `__tests__/fixtures/`（从 `qist/tvbox@0825` / `js.json` 截取脱敏片段：type 1 样本、drpy type 3 样本、csp_ 样本、ext object 样本、lives 带 epg 模板样本、多仓 urls 样本）

**用例**：spec §8 六条全数覆盖，外加：
- 多仓 `storeHouse` 变体：fixture 按常见形态构造，**实施期先 curl 一份真实多仓样本核对字段名**（spec §1.1 已注明的未验证点），不符则修正 parser
- `resolveRelativeUrl` 对已是绝对 URL 的输入原样返回

## Task 3：client + store + composable

**文件**：
- `packages/shared/src/tvbox/client.ts` — `fetchTvboxConfig(url)` 走 `useHttpClient()`（core 注入点），10s 超时，响应 JSON.parse 失败给出语义化错误（配置不是合法 JSON / 是 HTML）
- `packages/shared/src/tvbox/stores/tvbox.ts` — `defineStore('tvbox')`，`subscriptions[]` + `add/remove/update/sync`；`persist: true`；**不注册 `useSync`**（同 torrent-search 先例，测试加防回归断言）
- `packages/shared/src/tvbox/composables/useTvboxConfig.ts` — `syncSubscription(sub)`：
  1. fetch → parse（multi 时直接抛「是多仓，请展开选择子配置」）
  2. `mapSiteToSite` 全量 → `siteStore.importSites(sites)`（enabled 由 `sub.importSites` 门控）
  3. `mapLivesToSources` → `iptvStore.importSources(sources)`
  4. 回写 `lastResult` / `lastSyncAt`
  - 竞态守卫：同订阅并发同步直接 return（照 `useTorrentSearch` 的 in-flight Map 写法）
- `packages/shared/src/tvbox/index.ts` + `packages/shared/package.json` exports 加 `"./tvbox"`

**验证**：`pnpm --filter @zplayer/shared test`；`pnpm type-check`

## Task 4：desktop 设置分区 UI

**文件**：
- `apps/desktop/src/components/SettingsNav.vue` — 「视频」组加 `{ id: 'tvbox', label: 'TVBox 导入', icon: TvOutline }`
- `apps/desktop/src/views/Settings.vue` — 新 inline 分区（照 `magnet-search` 分区写法）：
  - 订阅表：名称（可改）/ URL / 启用 / 导入范围两 checkbox / 立即同步（loading 态）/ 删除
  - 同步结果：added/updated 计数行 + skipped 可折叠明细（name + reason）
  - 添加订阅：粘贴 URL → fetch 探测；`kind==='multi'` 时展开子配置清单勾选 → 逐条 addSubscription
  - 空态说明文案（零内置地址，写清「配置 URL 用户自备」+ 支持/不支持类型速览）

**验证**：`pnpm dev:desktop` 手工过一遍 CRUD / 同步 / 多仓 / skipped 展示

## Task 5：真实配置端到端验收

按 spec §10 五条验收标准逐条过：

1. 找一份公开配置 URL（ghfast 镜像可达的）导入 → 源管理新站点可搜索可播（t1 站点 + drpy 站点各验一个）
2. lives → 直播页新源，频道同步成功（txt / m3u 各一）
3. 多仓 → 子配置勾选添加
4. 重复同步 → `added=0, updated=N` 无重复
5. `pnpm lint` / `pnpm type-check` / `pnpm test` 全绿

**实测记录落 spec**：drpy 站点播放链路若撞 drpy2.min.js 版本差异（qist 的 lib/drpy2.min.js vs `local-tvbox.ts` 默认的 hjdhnx drpy-webpack 版本），回退方案：mapSite 时 drpy 引擎 URL 统一替换为 `DEFAULT_DRPY_API_URL`（与 local-tvbox 同策略），ext 保留配置内脚本地址。

## Task 6：文档收尾

- `AGENTS.md` shared 模块清单加 `tvbox` 条目（职责一句话 + 契约以实测为准的指针）
- spec 状态改「已实施」，补实施期修正记录（storeHouse 实测结论 / drpy 引擎 URL 决策）

## 依赖与风险

- 无新 npm 依赖（解析纯 JSON 操作，URL 解析用全局 `URL`）
- 配置仓库可达性是用户侧问题（镜像自选），不阻塞开发——单测全走本地 fixture，不依赖网络
- 最大不确定性：`storeHouse` 多仓变体字段名（Task 2 实测校准）、drpy 引擎版本差异（Task 5 已备回退方案）
