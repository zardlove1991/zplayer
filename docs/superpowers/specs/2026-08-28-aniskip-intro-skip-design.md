# 番剧 OP/ED 自动跳过（AniSkip 外部数据 + 显式行为兜底）设计

> 状态：已废弃（方案被替换）
> 日期：2026-08-28
> **2026-08-30 终局**：真机自测确认解析链修复后整链可用，但 **AniSkip 对长番无数据覆盖**（柯南 1271 集实测只有前 ~7 集有数据，`found:false` 是常态），用户决策**移除 AniSkip 在线解析链**，参照 LunaTV（MoonTechLab/LunaTV）替换为**手动标记模式**：播放器右键「标记片头/标记片尾」把当前播放位置写入番级 head/tail（`useIntroSkip` 两级降级：番级标记 > 全局默认值）。本文 AniSkip/TMDB/AniList 相关设计仅作历史参考；存储模型见 `packages/shared/src/video/stores/intro-skip.ts`（`episodes`/`malId` 字段已删）。
> **2026-08-29 修订**：首次真机验证全链失败，定位 4 个根因并已修复——① desktop `buildResourceHeaders` 给 AniList 注入浏览器 UA 触发 Cloudflare 403；② AniSkip 端点误写 `/api/v2/`（官方 `/v2/`）；③ 漏传必填参数 `episodeLength`（0=不过滤）；④ 「国语」等后缀连写时未剥离导致 AniList 搜不到。解析链顺序同步改为 AniList 直查优先（原 TMDB-first 会被被墙的 TMDB 烧光 15s 安全网）。细节见 §3.1 / §4.1 / §4.6 与 AGENTS.md 排查经验。
> 前置提交：`3805fa4`（行为学习版骨架，本设计替换其播放器交互层、扩展其数据层）
> 范围：**desktop only**。mobile 接入（yb-video iframe 事件模型移植）为独立后续任务，不在本 spec 内。

## 1. 背景

`3805fa4` 实现了纯行为学习的 intro-skip，检查发现三类问题：

1. **核心 bug：行为学习永不触发**。`Player.vue` 的 drift 判定（`Math.abs(currentTime - seekTo) > 5` 即清空状态）在用户拖到 OP 结束点后**正常观看**时约 5 秒内必然触发——currentTime 一直在涨，而 30 秒记录条件永远达不到。唯一能触发学习的路径是"拖过去后暂停 30 秒"，语义完全相反。结果是 `recordBehavior` 从未成功执行过。
2. **房间守卫被绕过**（`Player.vue:395`）：`enabled: usePerFilm || (autoSkip && (!isInRoom || isOwner))` 使有逐片缓存的 follower 也会本地自动 seek，违反房间模型（follower 控件禁用、进度完全跟随 owner 广播，见 `useLiveSync.ts`）。
3. 设置页文案承诺"自动学习"，实际不成立。

用户真实需求是**外部数据库查询**（AniSkip）：CMOS 源只有中文片名，AniSkip 需要 MAL ID，且 `api.aniskip.com` 国内访问不稳。本设计以 AniSkip 为主路线、显式行为记录为兜底、全局默认值为底线。

### 关键机遇：零迁移负担

正因为 drift bug，`intro-skip` store 里**没有任何存量 behavior 数据**——数据结构可以直接重定义，无需迁移逻辑。

## 2. 目标与非目标

### 目标

- 中文片名自动解析 → 每集 OP/ED 精确区间 → 自动跳过
- 解析成功一次永久缓存（AniSkip 数据不变），WebDAV 同步共享给其他端
- 网络失败 / 无数据 / 无 key 全部静默降级，绝不阻塞播放
- AniSkip base URL 可配置，为自建反代（Cloudflare Workers 等）留口

### 非目标（v1 明确不做）

- mobile 端接入
- 手动绑定 MAL 条目（错配修正 UI，v2 视实际错配反馈决定）
- `recap` / `mixed-op` / `mixed-ed` 类型跳过（v1 只消费 `op` / `ed`）
- 自建反代的实现（只留配置口）
- 隐式行为学习（拖动检测，已确认删除）

## 3. 总体架构

### 3.1 解析链路（三跳，尽力而为）

```
清洗后的中文片名（含季号）
  → ① AniList GraphQL：Media(search: 中文片名, type: ANIME) → 命中 S1 条目
      （AniList search 覆盖 synonyms，中文别名常能直查命中；直连可达）
      → 目标季 > 1 时沿 SEQUEL 关系边走 N-1 步 → 目标季 idMal
  → ② TMDB 搜索（仅当 ① 未命中且配了 key；复用现有 tmdbSearch）
      → 拿到 original_name（日文原名）→ AniList 重试
  → ③ AniSkip：GET /v2/skip-times/{idMal}/{episode}?types=op&types=ed&episodeLength=0
      → 每集 OP/ED 区间写入 intro-skip store（持久化 + WebDAV 同步）
```

> 2026-08-29 修订：原设计「TMDB → AniList」串行把被墙的 TMDB 放在了第一跳，
> TMDB 挂起会烧光 15s 安全网、能成功的 AniList 根本轮不到跑（实测复现）。
> 改为 AniList 直查优先、TMDB 降为回退；实测中文片名直查命中率够用
> （「名侦探柯南」→ MAL 235 直查命中）。

降级路径：

- AniList 直查未命中且配了 TMDB key → TMDB 拿日文原名 / CMS `vod_en`（英文名）重试 AniList
- AniList 无结果 / AniSkip 失败 / 全程任一跳失败 → 静默放弃，播放走 behavior / 全局默认值
- 整链 15s 总超时（fire-and-forget 安全网，参照 `TMDB_ENRICH_TIMEOUT` 模式）

### 3.2 消费三级降级

```
aniskip 集级区间（本集精确）
  > behavior 番级 { head, tail }（用户点击按钮显式记录）
  > 全局默认值（playerStore.skipHeadSeconds / skipEndSeconds）
```

## 4. 详细设计

### 4.1 外部 API 规格

**① AniList GraphQL（无需鉴权，主路径）**

```
POST https://graphql.anilist.co
Content-Type: application/json

query ($search: String) {
  Media(search: $search, type: ANIME, format_in: [TV, TV_SHORT, ONA]) {
    id
    idMal
    format
    title { romaji english native }
    relations {
      edges { relationType node { id idMal format title { romaji } } }
    }
  }
}
```

- search 匹配 romaji / english / native / synonyms，中文别名/日文原名均可能命中
- **季对齐（链路关键细节）**：TMDB 搜索是 show 级（整部剧），`original_name` 是剧级原名，AniList 搜到的可能是 S1，**也可能是独立标题型续作**（如「呪術廻戦 懐玉・玉折」有独立日文名，直接命中第 2 季条目）。走链分两步：
  1. **PREQUEL 回溯**：从命中条目沿 `relationType: PREQUEL` 边回溯到链头（没有 TV PREQUEL 的条目 = 第 1 季），得出命中条目的实际季位 m
  2. **SEQUEL 前进**：从链头沿 `relationType: SEQUEL` 边走 N-1 步到目标季（N = store key 里的季号）
  - 走链时只接受 `format` 为 TV / TV_SHORT 的节点（跳过 OVA / SPECIAL / 总集编混入的边）；遇多条 TV 边（分叉，罕见）**取第一条**，保证确定性；回溯/前进走不到目标 → 放弃该番解析
- 限流：90 req/min（降级后 30/min）。`malId` 番级缓存后不再请求，正常使用无压力；429 响应直接放弃本次

**② TMDB（回退路径，仅当 AniList 直查未命中且配了 key）**

- 现有 `packages/shared/src/video/tmdb.ts::tmdbSearch` 已支持中文关键词 + 英文名兜底（`tmdbKeywordCandidates`）、用户 API key 校验、超时静默
- `TmdbSearchResult.originalTitle`（TMDB 原始响应的 `original_title` / `original_name`，通常为日文原名）供 AniList 二次搜索
- **注意**：api.themoviedb.org 国内直连被墙（连接超时）。desktop 主进程对 themoviedb.org / anilist.co / aniskip.com 统一做了本地代理探测（Clash 等常见端口 CONNECT 验证），探测命中走代理、未命中直连；TMDB 挂起时 15s 安全网兜底，不阻塞已成功的直查跳

**③ AniSkip v2（无需鉴权）**

```
GET {aniskipBaseUrl}/v2/skip-times/{mal_id}/{episode_number}?types=op&types=ed&episodeLength=0
```

> 2026-08-29 订正：官方端点是 **`/v2/`**（`/api/v2/` 是 404，见 [aniskip-api](https://github.com/aniskip/aniskip-api) 文档）；`episodeLength` 是**必填**查询参数，**传 0 = 不过滤**——传真实时长会被严格过滤（与库内时长差 ~3% 即 found:false，实测 FMA:B ep1 库内 1469s、传 1420 即无结果）。

响应（简化）：

```json
{
  "found": true,
  "results": [
    {
      "interval": { "startTime": 0, "endTime": 89.95 },
      "skipType": "op",
      "skipId": "…",
      "voteCount": 33,
      "episodeLength": 1420.05
    }
  ],
  "statusCode": 200
}
```

- 解析规则：`found !== true` 或 `results` 空 → 无数据；同一 `skipType` 多条时取 `voteCount` 最高（缺失当 0）；只保留 `op` / `ed` 两条，其余类型丢弃；区间校验 `end > start >= 0` 不合法则丢弃该条
- **响应形态**（2026-08-29 实测）：`found:true` → HTTP 200；该集无数据 → HTTP **404** + JSON 体 `{"found":false,"results":[],"message":"No skip times found","statusCode":404}`；参数非法 → HTTP 400。只有 `found:false` 的 JSON 体才落档空区间；Cloudflare 403 HTML 之类的垃圾体**不落档**（落档会让该集永久静默失败，下个会话应可重试）
- 限流约 30 req/min（IP 级）；一集只查一次 + 持久缓存，无压力
- `aniskipBaseUrl` 默认 `https://api.aniskip.com`，用户可改为自建反代地址；**留空 = 禁用外部查询**（只走行为学习）

### 4.2 数据模型

`packages/shared/src/video/stores/intro-skip.ts` 重定义：

```ts
export interface SkipInterval {
  start: number
  end: number
}

export interface EpisodeSkipData {
  op?: SkipInterval
  ed?: SkipInterval
  fetchedAt: number
}

export interface IntroSkipItem {
  /** 归一化片名含季：「进击的巨人 第二季」→ 进击的巨人|s2；无季号 → |s1 */
  id: string
  /** MAL 条目 ID（取自 AniList `Media.idMal`；番级缓存一次解析终身复用；behavior-only 条目无此字段） */
  malId?: number
  /** AniSkip 集级区间，按集惰性填充 */
  episodes?: Record<number, EpisodeSkipData>
  /** behavior 显式记录（番级粗粒度） */
  head?: number
  tail?: number
  updatedAt: number
}
```

**季提取规则**（`title-normalize.ts` 从"剥季"改为"规范化季"）：

- 「第X季」「Season N」→ key 后缀 `|sN`（X 支持中文数字与阿拉伯数字）
- 无季号 → `|s1`
- 「Final Season」「最终季」等独立标题型续作提取不到季号 → 当 `|s1`
- 其余噪声剥离规则（集数 / 画质 / 配音 / 方括号）保留不变

**malId 保险丝**：向已有 `malId` 的条目写入新解析结果时，若新 `malId` 与缓存不同 → **拒绝覆盖**（保留先到数据 + console.warn 留档）。宁可少学不错学——防止独立标题型续作被误折叠进 `|s1` 后静默污染 S1 数据。

**behavior 写入**：直接覆盖 `head` / `tail`，不走保险丝（aniskip 数据存在时兜底按钮根本不显示，天然不冲突）。

### 4.3 shared 层文件清单

| 文件 | 动作 | 内容 |
|---|---|---|
| `packages/shared/src/video/intro-skip/aniskip.ts` | 新增 | AniSkip client（GET + 响应解析 + type 过滤 + voteCount 选择 + 区间校验） |
| `packages/shared/src/video/intro-skip/resolve.ts` | 新增 | 解析协调层：AniList 直查（中文别名常命中）→ 失败走 TMDB（拿日文原名重试；PREQUEL 回溯 + SEQUEL 前进的季对齐走链）→ malId；输入 `{ name, year?, type?, originName? }`（year/type/originName 从播放页已有的详情元数据取，与 filmName 同源），输出 `malId \| null`；整链 15s 超时由 useIntroSkip 安全网兜底 |
| `packages/shared/src/video/intro-skip/useIntroSkip.ts` | 重写 | `fetchIntervals(filmName, episode)`（fire-and-forget 主入口：malId 缓存命中则直接查 AniSkip；未命中跑完整链；结果写 store）+ `getPlan(filmName, episode, duration)`（三级降级，**统一区间模型**，见下）+ `recordBehavior(filmName, head, tail)`（显式记录） |

**统一区间模型**（`getPlan` 返回值，起播 seek 与播放中区间检测共用一套数据，检测逻辑只写一遍）：

```ts
interface IntroSkipPlan {
  /** OP 区间；进入区间 → seek 到 op.end（起播点在区间内时直接起播于 op.end） */
  op?: SkipInterval
  /** ED 区间；进入区间 → 切集/暂停（对应现有 outroStartTime = ed.start） */
  ed?: SkipInterval
  source: 'aniskip' | 'behavior' | 'default' | null
}
```

- aniskip：区间即 AniSkip 数据，直接用
- behavior：`op = { start: 0, end: head }`、`ed = { start: duration - tail, end: duration }`（tail > 0 时）
- 全局默认值：`op = { start: 0, end: skipHeadSeconds }`、`ed = { start: duration - skipEndSeconds, end: duration }`（沿用现有 `getPlaybackSkipPlan` 语义；实现时可以让 `getPlaybackSkipPlan` 直接消费 `IntroSkipPlan`，避免两套 plan 并存）
| `packages/shared/src/video/stores/intro-skip.ts` | 重定义 | 4.2 的数据模型 + `getSkip` / `setAniskip`（含保险丝）/ `setBehavior` / `removeSkip` / `clearSkips` |
| `packages/shared/src/video/utils/title-normalize.ts` | 修改 | 季提取规则（4.2） |
| `packages/shared/src/video/tmdb.ts` | 扩展 | `TmdbSearchResult` 补 `originalTitle`（原始 `original_name`） |
| `packages/shared/src/video/stores/setting.ts` | 扩展 | `aniskipBaseUrl: string`（默认 `'https://api.aniskip.com'`，空 = 禁用） |

**HTTP 层**：所有请求走 shared `HttpClient` 注入点（`useHttpClient`，`@zplayer/shared/core`），不得自建 fetch 副本——代码放 shared 为将来 mobile 复用做准备。desktop 由 `FetchHttpClient` 承载：anilist.co / aniskip.com / themoviedb.org 在 `IPC_HOST_PATTERNS` 内走主进程 `zplayer:fetch`（Node fetch），主进程对这三个域名做本地代理探测（命中走代理、未命中直连），且**对 anilist.co / aniskip.com 不注入浏览器 UA/Referer**（Cloudflare 对 UA 与 TLS 指纹不符的请求直接 403，2026-08-29 实测）。

**WebDAV 同步**：`intro-skip` store 已接入 sync（`3805fa4` 的 `useSync.ts` 改动保留），`IntroSkipItem` 字段扩展自动跟随导出 / 合并 / 墓碑逻辑，无需改 sync 代码。desktop 解析出的集级数据同步给其他端后零网络直接消费（mobile 将来接入时白捡）。

### 4.4 播放器集成（`apps/desktop/src/views/Player.vue`）

**删除**（bug 代码）：

- `behaviorState` 变量（原 :78）
- `seeked` 监听整段（onloadedmetadata 内的 addEventListener，原 :417-425）
- drift 判定整段（ontimeupdate 内，原 :446-454）

**新增**：

- `initPlayer` 时 fire-and-forget 调 `introSkip.fetchIntervals(filmName, currentIndex + 1)`；结果回来更新本地 `skipIntervals` ref（切集 / 离开播放页时 runId 作废）
- `onloadedmetadata` 的 plan 计算：`introSkip.getPlan(filmName, episode, duration)` 统一区间模型输出，替换现有 `usePerFilm` 逻辑；**守卫统一**为 `enabled: autoSkip && (!isInRoom || isOwner)`（修原 :395 的绕过 bug）
- `ontimeupdate` 增加区间检查：进入 `op` 区间（`currentTime >= op.start && currentTime < op.end - 5`）→ seek 到 `op.end`；`ed` 区间消费复用现有 `autoSkipOutro`（`outroStartTime` 取 `ed.start`）
- **数据迟到生效**：fire-and-forget 结果回来时若 `currentTime` 仍在 OP 区间内**且处于播放状态（非暂停）**，同样触发自动跳（数据 2-5s 迟到，OP 至少 90s，来得及；暂停挂机时不打扰）
- **续播不闪跳**：续播 seek 点落在区间内时直接续到区间端点（如 `seek < op.end` 且已有数据 → 起播点取 `op.end`）；此时数据未到则由"数据迟到生效"补跳
- 兜底按钮显示条件：`autoSkip && 无任何逐片数据`（本集无 aniskip 区间**且**该番无 behavior 记录——与 `3805fa4` 原 `!usePerFilm` 行为一致，学过的番不再弹按钮；想重教走设置页数据管理删除）；「跳过片头 {quickSkipSeconds}s」保留，点击 → seek 落点 + **`recordBehavior(filmName, 落点, 0)`**；「跳过片尾」保留，点击 → `recordBehavior(filmName, 已有 head ?? 0, duration - currentTime)` + 切集逻辑不变

**保留不动**：`autoSkipOutro` 函数本体、`quickSkipSeconds`、`hasSkippedOutro` 机制、DPlayer 销毁重建生命周期。

### 4.5 设置页（`apps/desktop/src/views/Settings.vue`）

- 「自动跳过片头片尾」开关保留；文案修正：不再承诺"自动学习"，改为"优先使用 AniSkip 数据库自动跳过；无数据的番显示跳过按钮，点击即记忆"
- 「跳过片头 / 跳过片尾」滑杆保留在折叠的「默认值」区内（无任何数据时的底线）
- **AniSkip 服务地址**：高级区文本输入，默认 `https://api.aniskip.com`，placeholder 说明"留空禁用在线查询；可填自建反代地址"
- **跳过数据管理**：新折叠区块，列出 store `items`（片名原始 key、malId 或"行为记录"、集数覆盖 `episodes` 数量、updatedAt），每条带删除按钮 + 底部「清空全部」

### 4.6 错误处理与留档

- 解析链任一跳失败：`console.warn('[intro-skip] …')` 一行留档（错配率 / 失败率收集，参照 m3u8-strip `recordStripMiss` 的轻量思路，v1 只 console 不落 storage）
- 同一集只发起一次 `fetchIntervals`（结果含失败也标记已尝试，不重试风暴）；下次播放该集若 store 已有 `episodes[N]` 则零网络
- AniSkip 返回 `found: false`（番有 malId 但该集无数据）→ 记 `episodes[N] = { fetchedAt }`（空区间），同集不再重查；**非 JSON / 非 2xx 的垃圾响应（如 Cloudflare 403 HTML）不落档**，同集在观看会话内仍只尝试一次，但跨会话可重试（2026-08-29 修订：原实现把垃圾响应也落档为空区间，网络抖动一次该集就永久静默失败）

**已知风险（验收时留意）**：CMS 分集序号与 MAL 集号可能错位——如"第 0 话特别篇"被 CMS 计入列表，导致后续集号整体 +1，区间平移一格（表现为跳过位置偏一集的 OP 差异）。v1 不做偏移配置，验收撞到再评估（数据管理里删掉该番即可止损）。

## 5. 测试计划

| 文件 | 覆盖 |
|---|---|
| `packages/shared/src/video/__tests__/intro-skip-normalize.test.ts` | 季提取：「进击的巨人 第二季」→ `进击的巨人\|s2`；中文数字季；无季号 → `\|s1`；「Final Season」→ `\|s1`；集数 / 画质 / 配音 / 方括号噪声剥离回归 |
| `packages/shared/src/video/__tests__/intro-skip-store.test.ts` | `getPlan` 三级降级优先序与边界（区间空 / 集号缺 / duration 未知）；统一区间模型转换（behavior → `op={0,head}` / `ed={duration-tail,duration}`；默认值同构）；malId 保险丝（同 key 不同 malId 拒绝覆盖）；behavior 覆盖语义；`setAniskip` 惰性按集写入 |
| `packages/shared/src/video/__tests__/aniskip-parse.test.ts` | 响应解析：`found:false`、空 results、voteCount 选最高、`recap`/`mixed-*` 过滤、区间非法丢弃、URL 拼装（types 参数） |
| `packages/shared/src/video/__tests__/intro-skip-resolve.test.ts` | mock HTTP：TMDB→AniList→AniSkip happy path；TMDB 失败降级 `vod_en`；季对齐走链（PREQUEL 回溯到链头 + SEQUEL 前进 N-1 步、跳过 OVA 边、分叉取第一条、独立标题续作直接命中非 S1 条目、走链失败放弃）；429 放弃；15s 超时；malId 缓存命中短路 |

真网验证不在 CI 内，见验收清单。

## 6. 验收清单（用户执行）

1. 设置页填 TMDB API key，AniSkip 地址保持默认
2. 播放一部当季热门番第 1 集：console 出现 `[intro-skip]` 解析日志，2-5s 内 OP 自动跳过，位置准确
3. 第 2 集起秒级生效（malId 缓存命中，仅 AniSkip 一跳）
4. 播放续作（带「第二季」片名）：确认走 SEQUEL 链拿到独立 malId，区间正确
5. AniSkip 地址留空 → 无在线查询，显示兜底按钮；点击「跳过片头」后下次播放该番自动跳到落点
6. 房间内 follower 不自主跳（跟随 owner）
7. 设置页「跳过数据管理」可见已识别条目，单删 / 清空生效
8. WebDAV 同步后另一端可见 intro-skip 数据
9. `pnpm --filter @zplayer/shared test` 全绿；`pnpm build:shared` 通过

## 7. 决策记录

| # | 决策点 | 结论 |
|---|---|---|
| 1 | 范围 | desktop only，mobile 独立任务 |
| 2 | 主路线 | AniSkip 外部数据库；行为学习降级为兜底 |
| 3 | 网络策略 | 尽力而为 + 一次成功永久缓存；base URL 可配置给自建反代留口 |
| 4 | ID 解析链路 | AniList 直查 → 失败走 TMDB 增强 → AniSkip，纯 API 无静态映射文件（2026-08-29 修订：原 TMDB-first 因 TMDB 被墙阻塞全链，见 §3.1） |
| 5 | 数据模型 | 集级区间存储，aniskip > behavior > 默认值三级降级；零迁移（store 无存量） |
| 6 | 触发方式 | 自动跳跟随开关；按钮仅在无 aniskip 数据时显示 |
| 7 | 季 | key 含季（`\|sN`）+ malId 保险丝拒绝跨季覆盖 |
| 8 | 解析时机 | 播放页 fire-and-forget（runId 作废），不做详情页预热 |
| 9 | 兜底层交互 | 显式记录（点击即写），删除全部隐式学习代码 |
| 10 | 房间守卫 | 统一 `autoSkip && (!isInRoom \|\| isOwner)`，follower 只跟随 owner |
| 11 | 错配修正 | v1 只做数据管理（查看 / 删除 / 清空）；手动绑定留 v2 |
| 12 | 测试 | 纯函数全测 + 解析链 mock；真网验证留用户 |
