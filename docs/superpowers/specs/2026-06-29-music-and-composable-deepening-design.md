# music transport 与 composable 层架构深化设计

- 日期：2026-06-29
- 状态：待实现（设计已与需求方确认方向，候选 2 需定夺 A/B 路线）
- 领域词汇：见 `CONTEXT.md`
- 配套实现计划：`docs/superpowers/plans/2026-06-29-music-and-composable-deepening.md`

## 1. 背景与目标

基于一次架构复审（用 code-review-graph 知识图谱 + 代码走查），识别出 music 模块与 composable 层的**三处架构摩擦**，共性是「shallow 模块 / 被绕过的 seam」——interface 看似统一或有用，实现却要么透传、要么分裂、要么无人调用。

**目标**：把 transport seam 收敛为真 seam（locality 回到一处），让 browse 层的 interface 诚实反映实现（消除误导），清掉死代码壳。最终让 music 模块对未来修改（retry/timeout/多源/测试）具备 leverage，让维护者不被假象误导。

**非目标**：不引入测试框架（项目约定无测试，靠人工验证）；不重写 adapter 业务逻辑（只动 transport 入口与 composable 边界）。

## 2. 架构现状（三个摩擦点）

### 2.1 transport seam 半统一（候选 1，最实）

`MusicAdapterBase`（`src/adapters/music/base.ts`）设计为统一 transport 的 deep seam：子类继承后用 `this.http.get/post`，只写源特定逻辑。但它**只被 2/6 的 music adapter 采用**：

| adapter | 基类关系 | transport 入口 | statusCode 检查 |
|---|---|---|---|
| `migu` | `extends MusicAdapterBase` | `this.http` | 否（端点宽松） |
| `qianqian` | `extends MusicAdapterBase` | `this.http` | 否 |
| `netease` | `implements IMusicAdapter` | 私有 `postRequest` → 直接 `uni.request` | **是**（weapi 鉴权依赖） |
| `qq` | `implements IMusicAdapter` | 私有 `request` → 直接 `uni.request` | **是** |
| `kuwo` | `implements IMusicAdapter` | 私有 `request` → 直接 `uni.request` | **是** |
| `kugou` | `implements IMusicAdapter` | 私有 `request` → 直接 `uni.request` | **是** |
| `bilibili` | `implements IMusicAdapter` | `http()` 兼容函数（间接经 `HttpClient`，但未继承 base） | 否 |

后果：同一 `IMusicAdapter` interface 后面**并存两条 transport 实现路径**；`proxyUrl` 在 music adapter 内散落 8 处（正是 `http.ts` 注释里想消除的「7 个 adapter 副本」的回归）；`MusicAdapterBase` 注释承诺的「未来加 retry/mock/metrics 只改一处」对一半 adapter 失效。transport 的真相被复制到 4 个地方，**locality 丢失**。

### 2.2 useMusicBrowse 钉死单源，名实不符（候选 2，中）

`useMusicBrowse`（`src/composables/useMusicBrowse.ts`）的 interface 看起来是通用 tab 加载层（`loadTabContent(tab)` / `loadChartDetail` / `loadArtists` / `loadPlaylistDetail` / `loadArtistDetail`），但实现**全程传死 `'netease'`**；`OFFICIAL_CHARTS` 的 `bangId` 直接就是 netease 的 playlist id。

而 `src/adapters/music/factory.ts` 的 `getHotPlaylists(source)` / `getHotArtists(source)` / `getArtistHotSongs(..., source)` **明明接受 `source` 参数**，`useMusic.crossSourceSearch` 也是真·跨源。删除测试：删掉 `useMusicBrowse`，4 个调用页直接调 `factory.getHotSongs('netease')`——复杂度几乎不增。它是 **shallow 模块**，且 interface 制造「换个 source 就能切源」的假象。

### 2.3 useFilm 死代码（候选 3，高把握但性质是卫生）

`useFilm`（`src/composables/useFilm.ts`）5 个方法全是 `if (!adapter) return null; return adapter.method()` 的 1:1 透传。全仓 grep `useFilm(` **0 调用**（自动导入也未触达）。删除测试：删掉它复杂度直接消失。它是死代码壳。

## 3. 范围与非目标

### 范围
- 候选 1：transport seam 增强一处 + 迁移 5 个绕道 adapter（netease/qq/kuwo/kugou + bilibili）。
- 候选 2：useMusicBrowse 诚实化（方向见 §5，需定夺）。
- 候选 3：useFilm 处理（删除或种子化）。

### 非目标（YAGNI）
- 不动 `migu` / `qianqian`（已是 deep seam 用户，无需迁移；除非 §4 方案选「统一改严格」）。
- 不做「真多源 music 主页」（候选 2 方向 A，列为后续）。
- 不引入 vitest（项目约定）。

## 4. 候选 1：transport seam 统一

### 4.1 迁移障碍：HTTP 错误感知

迁移不是简单换调用——4 个绕道 adapter 的私有 `request` 都做了**非 2xx 视为错误并 reject**：

```ts
success: (res) => {
  if (res.statusCode >= 200 && res.statusCode < 300) resolve(res.data as T)
  else reject(new Error(`HTTP ${res.statusCode}`))
}
```

而当前 `HttpClient.get/post` 只看 `uni.request` 的 `success/fail`，**不检查 `statusCode`**——任何 HTTP 调用成功（含 4xx/5xx）都 resolve 并返回 body。netease 的 weapi 端点会返回 `code !== 200` 的鉴权失败体（如 `-460/-301` 反爬），qq/kuwo/kugou 也依赖 statusCode 判失败。

**这是当初没迁移的真实原因**：迁过去会丢失错误感知，把错误体当成功数据解析，得到垃圾而非抛错。所以 transport seam 必须先补上「HTTP 错误感知」能力。

### 4.2 方案：base 新增严格 transport 口，宽松口保留

在 `MusicAdapterBase` 上新增一个**检查 statusCode 的严格 transport 方法**，宽松的 `get/post`（不检查）保留给已迁移的 migu/qianqian，**零行为变更**：

```ts
// src/adapters/music/base.ts（草案，签名在 plan 阶段细化）
protected async request<T>(opts: {
  url: string
  method?: 'GET' | 'POST'
  params?: Record<string, any>
  data?: any
  headers?: Record<string, string>
  timeout?: number
}): Promise<T> {
  const res = await this.http.request<T>(opts)   // 已有，返回 { data, statusCode }
  if (res.statusCode < 200 || res.statusCode >= 300)
    throw new Error(`HTTP ${res.statusCode}`)
  return res.data
}
```

- 5 个绕道 adapter 改为 `extends MusicAdapterBase`，私有 `request/postRequest` 删除，调用点改 `this.request({ url, method, data, headers })`。
- netease 的 `Content-Type: application/x-www-form-urlencoded`、qq POST 的 `application/json`：在各自调用点显式传 `headers`（或在 adapter 的 `buildHeaders` 里附），不藏进 transport seam。
- bilibili 从 `http()` 兼容函数改 `this.request`（WBI 签名逻辑保留在 adapter 内，只换 transport 入口）。

> 备选方案（**不在本期**）：让 `HttpClient.get/post` 统一改为检查 statusCode。需先验证 migu/qianqian 的端点对非 2xx 的容忍度，风险更大，列为后续。

### 4.3 transport seam 终态

迁移后 `MusicAdapterBase` 同时提供：`get/post`（宽松，migu/qianqian 沿用）+ `request`（严格，5 个迁移者用）。`HttpClient` 本身不变（`request<T>` 仍返回 `{data, statusCode}`）。transport 修改点收敛到 `HttpClient` + `MusicAdapterBase` 两处，所有 adapter 共享。

## 5. 候选 2：useMusicBrowse 多源诚实化

interface 与实现不符是核心病。两个方向，需定夺：

### 方向 A：深化为真多源 browse 层
让 `loadTabContent` 等接受 `source`，跨源协调（类 `crossSourceSearch`）。**前提**：其他源（kuwo 已部分实现）补全主页方法。工作量大，列为后续。

### 方向 B（建议本期）：诚实化 + 收编 netease 编排逻辑
- 把 `useMusicBrowse` 改名 `useNeteaseBrowse`（或保留名但在 interface/文档明确「当前仅 netease」），消除「通用」假象。
- 把 netease 特有的编排（`OFFICIAL_CHARTS` 的 Promise.all、空榜过滤）下沉为该模块的核心逻辑（从 shallow 透传变成有 leverage 的 netease 专层）。
- source-selection seam 的真多源能力保留在 factory 层，未来方向 A 时再从 factory 接入。

### 5.1 ADR

无论选 A/B，**建议记一条 ADR**（`docs/adr/0001-music-browse-source-strategy.md`），记录「现阶段 browse 钉死单源是 YAGNI / 还是技术债」的决策与理由，避免未来架构复审反复重提。skill 流程要求：被合理拒绝的候选要落 ADR。

## 6. 候选 3：useFilm 处理

- **方向 B（建议，最快）**：直接删除 `useFilm.ts`。0 调用，无副作用。`useSource`（它依赖的上游）保留。
- **方向 A（种子化，后续）**：若要为 `video-session` 概念（见 `CONTEXT.md`）预留落点，反过来深化 `useFilm`——把散在 `pages-sub/detail` / `player` 页面的跨切面逻辑（分页状态、播放历史恢复、继续播放、错误兜底）收进来。但需先读这两个页面确认逻辑确实散落，是更大重构，列为后续。

## 7. 文件清单

| 文件 | 动作 | 候选 |
|---|---|---|
| `src/adapters/music/base.ts` | 改：新增严格 `request<T>` 方法 | 1 |
| `src/adapters/music/netease.ts` | 改：继承 base + 删 `postRequest` + 换 `this.request` | 1 |
| `src/adapters/music/qq.ts` | 改：继承 base + 删 `request` + 换 `this.request` | 1 |
| `src/adapters/music/kuwo.ts` | 改：同上 | 1 |
| `src/adapters/music/kugou.ts` | 改：同上 | 1 |
| `src/adapters/music/bilibili.ts` | 改：继承 base + `http()` → `this.request`（WBI 保留） | 1 |
| `src/composables/useMusicBrowse.ts` | 改/改名：诚实化（方向 B）或深化（方向 A） | 2 |
| `docs/adr/0001-music-browse-source-strategy.md` | 新增：选源策略 ADR | 2 |
| `src/composables/useFilm.ts` | 删除（方向 B） | 3 |
| `src/pages-sub/music/{index,playlist,chart,artist}/index.vue` | 改（仅方向 B 改名时）：import 改名 | 2 |

## 8. 风险与不确定项

| 项 | 风险 | 应对 |
|---|---|---|
| 迁移后 statusCode 行为差异 | 5 个 adapter 行为应**不变**（原本就检查 statusCode，新 `this.request` 也检查） | 逐个 adapter 迁移后单独真机验证 search/getStreamUrl/getLyrics |
| netease Content-Type | `postRequest` 原写死 `x-www-form-urlencoded`，迁移后需显式传 header | 调用点补 header，plan 逐方法列出 |
| bilibili WBI 签名 | 用 `http()` 函数（非 this.http），换入口需确认签名前置不变 | WBI 签名逻辑不动，只换 transport 入口；真机验证 B 站搜索/播放 |
| type-check | 多处类型改动 | 开发期间跳过（已约定），收尾 Task 统一跑 |
| 候选 2 方向 | A/B 需用户定夺 | plan 默认走 B，A 留作后续 |
| 自动导入 | `useFilm` 删除后若有隐性引用 | grep 已确认 0 调用；删除后 `pnpm dev` 冒烟 |

## 9. 验收标准

- **候选 1**：6/6 music adapter 均 `extends MusicAdapterBase`；`grep -rn "uni.request" src/adapters/music` 仅剩（理想为 0）；`proxyUrl` 在 music adapter 内的散落点归零（统一走 `HttpClient`）；netease/qq/kuwo/kugou/bilibili 的 search/getStreamUrl/getLyrics 行为与迁移前一致（真机）。
- **候选 2**：browse 层 interface 不再制造多源假象；ADR 记录选源决策。
- **候选 3**：`useFilm.ts` 删除后项目正常构建，音乐/视频/搜索各页冒烟正常。
- 收尾：`pnpm lint` 通过、`pnpm type-check` 无新增错误。

## 10. 后续（不在本期）

- 候选 2 方向 A：真多源 music 主页（需其他源补全主页方法）。
- 候选 3 方向 A：`video-session` 深化（收编 detail/player 跨切面逻辑）。
- `HttpClient.get/post` 统一改为检查 statusCode（需先验证 migu/qianqian 容忍度）。
- stores 横向审视（22 个 store 的可聚合性）、novel-reader 编排抽 reader-session（bridge 节点 loadChapter/runPaginateDirect 现住页面内）。
