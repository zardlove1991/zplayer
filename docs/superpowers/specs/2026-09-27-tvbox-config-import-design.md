# TVBox 配置导入（desktop）— 设计文档

日期：2026-09-27
范围：`packages/shared/src/tvbox`（新增 shared 模块）+ `apps/desktop` 设置页新分区
状态：已实施（2026-09-27，实施记录见 §11）
前置调研：市面聚合桌面端功能对比（zyfun / TVBox 系 / VidHub 系 / Stremio 系）+ 本会话对两份真实 TVBox 配置的实测解析（见 §1.1）

---

## 1. 背景与目标

TVBox（及分支影视仓 / OK影视 / FongMi）是聚合圈的事实标准安卓播放器，App 本体零内容，全部内容由用户粘贴的**配置 URL**（一个 JSON 文件，圈内俗称 vod.json）声明。围绕这个配置格式形成了海量公开配置仓库（如 qist/tvbox 等），用户换一个 URL 就换一批源。

zplayer 已有完整的源管理体系（8 种 CMS adapter + `site.importSites()` 批量 upsert + IPTV 源 `iptv.importSources()`），但**吃不进这个生态**：现有 `local-tvbox.ts` 只扫本地 drpy 脚本目录，不解析远程配置。

本次目标：

- 设置页新增「TVBox 导入」分区：粘贴配置 URL → 解析 → 点播 sites 批量导入为视频源、lives 导入为 IPTV 直播源
- 支持**订阅**：配置 URL 持久化，一键重新同步（配置仓库更新频繁，重新同步即拿到新源）
- 支持**多仓**：配置本身是 `{"urls":[...]}` 时识别为多仓，展开子配置让用户勾选添加
- 不支持的源类型**显式标注原因**（如「需要 jar 爬虫引擎」），绝不静默失败——延续 pan 失效链路「判不出不误杀」的设计基调

### 1.1 格式契约（2026-09-27 实测，两份真实配置）

实测样本：`qist/tvbox` 仓库 `0825.json`（135 sites，type 3/1 混合）与 `js.json`（298 sites，纯 drpy）。
按 AGENTS 惯例，契约以真实样本为准，不凭 README 印象：

| 字段 | 实测形态 | 处理 |
|---|---|---|
| 顶层 key | `spider, lives, wallpaper, sites, doh, rules, ads`（js.json 另有 `parses, flags`） | 只消费 `sites` / `lives`，其余忽略 |
| `spider` | `"./jar/pg_upgraded.jar;md5;e58c3a…"`（相对路径 + `;md5;哈希` 后缀） | **只用来判断**：顶层有 spider 且 sites 里出现 `csp_` 前缀 api → jar 爬虫生态，对应源标不支持 |
| `sites[].key` | 配置内唯一键（如 `"drpy_js_豆瓣"`） | 生成 Site.id 的命名空间成分 |
| `sites[].type` | 实测出现 `1` / `3`（`0`/`4` 为圈内已知值） | 映射规则见 §5 |
| `sites[].api` | 完整 URL（type 1 如 mac cms json 端点）或相对路径（type 3 如 `./lib/drpy2.min.js`）或 `csp_XXX` | 相对路径相对**配置 URL 所在目录**解析；剥掉 `;md5;…` 后缀 |
| `sites[].ext` | **三种形态并存**：string（脚本/规则 URL）、object、undefined | string → 解析相对路径后透传；object → 透传给 Site.ext；undefined → 不设 |
| `sites[].playUrl` | sites **顶层字段**（解析/嗅探 URL，不在 ext 里），实测样本未出现但圈内常见 | t1 映射时折叠进 ext object（factory 消费 `extConfig.playUrl`） |
| `lives[]` | `{name, type:0, url:"./list.txt", playerType:2, ua, epg:"http://…/?ch={name}&date={date}", logo}` | type 0 → IPTV 源；`epg` 含 `{name}` 模板的**不导入**（zplayer EPG 走 m3u 头 `x-tvg-url`，语义不同）；`logo/playerType/ua` 忽略 |
| 多仓 | `{"urls":[{"url","name"}…]}`（fast.json 形态；`storeHouse:[{sourceName,sourceUrl}]` 变体实施期以真实样本验证） | 识别为多仓，UI 展开子配置勾选添加 |

关键发现（**v1.1 修正**）：drpy 源在 TVBox 里是 type 3 + `api: "./lib/drpy2.min.js"` + `ext: "./js/xxx.js"`——这是「**客户端引擎**」模式（TVBox 下载引擎+脚本，在 App 沙箱里执行）。zplayer 的 `t4-drpys` 适配器是「**服务器模式**」（向 `{api}?extend=脚本` 发 mac-JSON 请求，对应 drpy-node 类部署）。**两者不兼容**：静态引擎文件 URL 忽略查询参数，适配器拿到 JS 文本而非 JSON——v1.0 曾按「同构」映射导致全部 drpy 源无数据（2026-09-27 实测翻车）。v1.1 起 drpy 源跳过并标注，待本地引擎执行器（另立 spec：drpy-engine-executor）落地后再放开。

## 2. 设计原则

1. **仓库零内置配置**：与 pansou / torrent-search / CMS 源同一基调——应用不带任何配置地址，用户自备 URL；未配置时空态给使用说明
2. **复用现有导入管道，零新概念**：点播落 `site.importSites()`（按 id upsert，`added/updated` 计数现成），直播落 `iptv.importSources()`；不新建第二个源列表
3. **映射器可扩展**：type→Site.type 的映射是一张显式表，不支持的组合返回 `{ ok: false, reason }` 而非丢进垃圾源；后续补 type 4（catvod）/ t3-alist 识别只改这张表
4. **订阅即配置，源即数据**：订阅列表（URL/开关/上次同步结果）持久化在 tvbox store，**不注册进 `useSync`**（同 torrent-search 隐私先例）；导入出的 sites 随 site store 正常参与 WebDAV 同步；**lives 不参与**（iptv store 未接入 useSync，直播模块既有缺口，v1.1 实查确认），订阅列表仅存本机
5. **配置 URL 原样透传**：解析用渲染层 `useHttpClient()`（desktop 直连），不强制镜像改写；GitHub raw 国内不通是用户侧 URL 选择问题（ghfast/gh-proxy 镜像直接可用），不做自动镜像猜测

## 3. 合规定位

- 仓库只含**配置解析器**，不含任何配置地址 / 源数据 / jar 引擎
- 导入是用户显式操作（粘贴 URL → 点同步），无自动发现 / 内置推荐 / 批量抓网
- `csp_` jar 爬虫源（需要执行远程 jar 的能力）明确不做，标注「暂不支持 jar 爬虫源」——不在渲染层引入任意代码执行

## 4. 架构

```
┌──────────────────────────────────────────────────────────────┐
│ apps/desktop                                                  │
│   SettingsNav.vue        「视频」组加 { id:'tvbox' } 导航项      │
│   views/Settings.vue     新 inline 分区（订阅 CRUD + 同步结果） │
└──────────────┬───────────────────────────────────────────────┘
               │ useTvboxConfig()
               ▼
┌──────────────────────────────────────────────────────────────┐
│ packages/shared/src/tvbox/          ← 新增（照 pan 四件套）     │
│   types.ts          TvboxSubscription / 映射结果类型            │
│   parse.ts          纯函数：parseConfig / resolveRelative /     │
│                     stripMd5Suffix / mapSites / mapLives       │
│   client.ts         fetchConfig（useHttpClient 注入点）         │
│   stores/tvbox.ts   subscriptions[]（persist，本机）            │
│   composables/useTvboxConfig.ts   syncSubscription 竞态守卫     │
│   index.ts + __tests__/（真实样本脱敏 fixture）                 │
└─────────┬──────────────────────────────┬─────────────────────┘
          │ siteStore.importSites()      │ iptvStore.importSources()
          ▼                              ▼
   视频源（8 adapter 体系）         IPTV 直播源（m3u/txt 已通吃）
```

## 5. 源映射规则（`parse.ts::mapSite`）

| TVBox site | 判定 | 结果 |
|---|---|---|
| `type:0` | api 为 xml 采集端点 | → `t0`，url = 解析后的 api |
| `type:1` | api 为 json CMS 端点（mac cms `ac=videolist` 同构，`T1JsonAdapter` 已验证） | → `t1`，url = 解析后的 api；ext object 含 `playUrl/categories` 时透传 |
| `type:3` + api 含 `csp_` | jar 爬虫 | ❌ 跳过，reason=`需要 jar 爬虫引擎（csp_）` |
| `type:3` + api 匹配 `drpy.*\.min\.js` | drpy 客户端引擎源（§1.1 v1.1 修正） | ❌ 跳过，reason=`drpy 客户端引擎源暂不支持（本地引擎开发中）`——引擎执行器落地后改为指向本地网关 |
| `type:3` + 其他（含 appys/alist/嗅探） | 契约未验证 | ❌ 跳过，reason=`暂不支持的 type 3 源`（预留：alist 域名嗅探后续加） |
| `type:4` | catvod 系，url 契约未验证 | ❌ 跳过，reason=`暂不支持的 type 4 源` |
| `type:2` / 未知 | — | ❌ 跳过，reason=`未知源类型` |

lives：`type:0` → `IptvSource{ type:'remote', url, epgUrl? }`（epg 仅在不含 `{name}/{date}` 模板时导入）；其余 type 跳过。

Site.id 命名空间：`tvbox_<订阅id>_<sites[].key>`；IptvSource.id：`tvbox_<订阅id>_live_<slug(name)>_<序号防撞>`。同订阅重复同步按 id upsert（`importSites` 语义天然幂等）。

## 6. 数据模型（`stores/tvbox.ts`）

```ts
export interface TvboxSubscription {
  id: string                 // crypto.randomUUID()
  name: string               // 默认取配置顶层 name 或域名，可改
  url: string                // 配置 URL（原样保存）
  enabled: boolean           // 关闭后手动同步跳过
  importSites: boolean       // 默认 true
  importLives: boolean       // 默认 true
  lastSyncAt?: number
  /** 上次同步结果，UI 直接展示 */
  lastResult?: {
    sitesAdded: number
    sitesUpdated: number
    livesAdded: number
    livesUpdated: number
    skipped: { key: string, name: string, reason: string }[]
  }
}
```

多仓：`parseConfig` 返回 `kind: 'single' | 'multi'`；multi 时 `urls[]` 展示在 UI，用户勾选的子配置按「新订阅」逐条添加（url 展开为绝对地址）。

同步语义 v1：**只 upsert 不删除**——配置里消失的源保留在本机（避免误删用户数据），`lastResult.skipped` 明细可见；自动清理留后续。

## 7. UI（desktop 设置页）

- `SettingsNav.vue`「视频」组加 `{ id: 'tvbox', label: 'TVBox 导入' }`（icon 用 `@vicons/ionicons5` 的 `TvOutline`）
- `Settings.vue` 新 inline `v-else-if="activeSection === 'tvbox'"` 分区（照 `magnet-search` 分区的体量与写法）：
  - 订阅列表：名称 / URL / 启用开关 / 导入范围（点播、直播两个 checkbox）/ 立即同步 / 删除
  - 同步结果面板：`added/updated` 计数 + skipped 明细（可折叠，reason 列）
  - 多仓展开：子配置清单 + 勾选添加
  - 空态：一段使用说明（配置 URL 从哪来、当前支持/不支持的源类型），零内置地址

## 8. 测试（`__tests__/tvbox-parse.spec.ts`）

fixture 取自实测样本脱敏片段，锁死：

1. 顶层 `urls` → 识别多仓；`sites/lives` → single
2. 相对路径解析（`./lib/drpy2.min.js` 相对配置目录）；`;md5;…` 后缀剥离
3. type 1 → t1（含 ext object `playUrl` 透传）
4. type 3 drpy → 跳过带 reason（v1.1，客户端引擎模式，见 §1.1/§5）；`csp_` → 跳过带 reason；未知 type 跳过带 reason
5. lives type 0 → IptvSource；epg 带 `{name}` 模板不导入 epgUrl；txt URL 原样导入（`detectIptvFormat` 已支持 txt）
6. `mapSites` 幂等：同输入两次生成相同 id（订阅 id 固定前提下）

## 9. 风险与边界

- **配置体积**：实测 135~300 sites / 数百 KB，解析是纯同步 JSON 操作无压力；同步后 site 列表会明显变长，源管理页已有搜索/启停能力兜底
- **drpy 源整体跳过（v1.1）**：引擎可达性不再是本功能的课题——等 drpy 引擎执行器（另立 spec）落地后，源 url 将指向本地网关，与配置仓库托管无关
- **lives txt 变体**：`detectIptvFormat` 支持 `分组名,#genre#` txt 格式（已确认），但极少数 lives 是 spider 型（type 3）→ v1 跳过
- **mobile / tv 端**：业务层三端可用（`useHttpClient` 注入），但 UI 仅 desktop（照 pan / torrent-search 先例）；`local-tvbox.ts` 的 127.0.0.1 限制与本功能无关（本功能无本地依赖）

## 10. 验收标准

1. 粘贴一份真实配置 URL → 同步 → 源管理出现新站点（t1 类型可搜索可播），skipped 列表给出每个不支持源（drpy/csp_/嗅探）的明确原因
2. 含 lives 的配置 → 直播页出现新 IPTV 源，txt/m3u 均可同步频道
3. 多仓 URL → 识别为多仓并列出子配置，勾选后逐个成为订阅
4. 再次同步同一 URL → `added=0, updated=N`，无重复站点
5. `pnpm lint` / `pnpm type-check` / `pnpm test` 全绿（新增 vitest 用例通过）

## 11. 实施记录（2026-09-27）

- **真实样本 smoke 全过**（`npx tsx packages/shared/scripts/tvbox-smoke.mts`）：qist/tvbox@0825.json 135 源 → 28 可导入（21 t4-drpys + 7 t1），107 跳过（106 csp_ + 1 嗅探）；js.json 298 源 → **223 全部 drpy 可导入**；lives 全部可导入。解析出的 drpy 引擎/脚本/直播清单 URL 在原仓库实测全部 200 可达。
- **实现微调 vs 原设计**：t1 顶层 `playUrl` 折叠进 ext 时，ext object 自带的 playUrl 优先（源自带配置更具体），测试锁死。
- **多仓 `storeHouse` 变体未实现**：v1 只认顶层 `urls` 形态（已实测）；storeHouse 字段名未拿到真实样本验证，留待后续按需补（parse.ts 结构已预留，加一个分支即可）。
- **验证结果**：shared 全量 vitest 全绿（tvbox 28 例）、shared + desktop typecheck 全绿（lint 管道实际仅覆盖 mobile，未跑）。
- **代码审查修复（2026-09-27 同日，code-reviewer 代理 + 人工复核）**：
  1. **[致命] desktop FetchHttpClient 对 JSON 响应预 parse 成对象**（`apps/desktop/src/api/http.ts`：content-type 含 application/json 或 body 以 {/[ 开头都 JSON.parse）——`String(obj)` 得到 `"[object Object]"`，桌面端第一次贴真实 URL 就会失败。修复：client.ts 把对象响应 `JSON.stringify` 回文本 + 单测锁死。测试桩此前全部返回字符串，完美踩中「断言 simulator 别盲信」教训。
  2. **[重要] 重同步复活用户手动停用的源**：importSites/importSources 都是 incoming-wins，映射器硬编码 enabled:true 会让每次同步把停用源翻回 true。修复：doSync 落库前保留既有条目的 enabled=false。
  3. **[重要] 同一 URL 重复添加订阅**：site id 按 `tvbox_<subId>_<key>` 命名空间隔离，重复添加会以新 uuid 重建整套 id，源管理出现整套重复源。修复：添加订阅/多仓勾选添加时按 url 去重拦截。
  4. **[重要] 多仓子配置相对 url 未解析**（spec §6 遗漏实现）：parseTvboxConfig 增加 baseUrl 参数，entries 展开为绝对地址。
  5. [次要] lives 清洗后同 id 的重名（'A B'/'A.B'）互相覆盖——去重计数改按 sanitizeIdPart 同键；[次要] 首次自动同步可能被全局同步槽吞掉——UI 改为按订阅并发同步（Set 化 in-flight）。
- **[v1.1 重大修正] drpy 源「可导入」结论错误（2026-09-27 用户真实使用发现）**：
  - 现象：jsm.json 导入后全部 drpy 源无数据。
  - 根因：**模式错配**——TVBox 的 drpy 源是客户端引擎模式（App 下载 drpy2.min.js + ext 脚本本地执行），`T4DrpysAdapter` 是服务器模式（向 `{api}?extend=` 发 mac-JSON 请求）。静态引擎文件 URL 忽略查询参数（实测 curl 返回 JS 模块文本），适配器永远拿不到 JSON。§1.1 的「与 local-tvbox 同构、已验证可播」是**错误结论**——`tvbox-server.js` 只是静态文件服务，local-tvbox 链路在协议层面同样不通。
  - 修复：mapper 将 drpy 源改为跳过（reason=`drpy 客户端引擎源暂不支持`），测试/设置页文案/spec 同步修正；新增「清源」按钮（按订阅 id 前缀清理已导入源）供用户清掉 v1.0 导入的死源。
  - 后续：drpy 本地引擎执行器另立 spec（`2026-09-27-drpy-engine-executor-design.md`），落地后 mapper 放开 drpy 分支并指向本地网关。
  - 顺带实测：**t1 CMS 采集源真实可用**（0825 的量子 lziapi 返回 15.6 万部、非凡 ffzy 9.8 万部 JSON）。
- **待用户 GUI 验收（v1.1 口径）**：跑 `pnpm dev:desktop` → 设置 → TVBox 导入 → 粘贴真实配置 URL → 确认 t1/t0 站点与直播源可用、drpy/csp_ 源在 skipped 明细中标注原因；对 v1.0 遗留的死源订阅点「清源」完成清理。
