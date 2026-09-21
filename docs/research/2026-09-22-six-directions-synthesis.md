# zplayer 6 方向研究综合报告

> 研究日期：2026-09-22
> 研究方法：6 个 subagent 并行研究（每个 1-3 个文件 Read + Grep/Glob 定位），主 agent 综合
> 上下文接续：2026-09-09 `docs/STREMIO-ARCHITECTURE-STUDY.md` + `docs/STREMIO-STUDY-DETAIL-DESIGN.md` 之后第 13 天的并行研究
> 触发原因：补全 4 档菜单里的"已知债点 + ROI 高"方向，对照已有 ADR/AUDIT 计划识别真债

## 0. 一句话结论

6 个研究里有 3 条**真债 + 4 个 quick win + 3 处 CLAUDE.md 过期认知修正**。**最高 ROI 行动**：`pluginStore.ts:374` 删 `storage: localStorage` 一行（**5 分钟修 mobile 端 pluginStore 静默不持久化真 bug**），其余 3 个 quick win 在 2 天内可拿。

本文**不**给实施计划（plan 在各 spec 文件里），只把研究结论整合存档，作为后续决策依据。

---

## 1. 6 个研究方向总览

| # | 方向 | 触发 | 核心结论 | 推荐度 |
|---|---|---|---|---|
| #1 | music 4 adapter 迁移 | CLAUDE.md `Music 适配器` 段 | kugou/kuwo 简单，qq 中，netease 极高；base 缺 `protected raw()` 透传方法；desktop 直接受益 | 高 |
| #2 | Pinia 持久化版本化 | `AUDIT-REMEDIATION-PLAN-2026-09.md` 批次 2.4.5 / §A 章设计文档 | 设计文档已写，需补 10 条实施细节 + 36 store 分级；pluginStore 一行是 mobile 端真 bug | 高 |
| #3 | music pluginEngine 复用 | memory `shell-mode-hardcoded-buitin-source-pages` | **不该做**：music pluginEngine 是"特化的"，硬抽象会成双 API；真因是空壳默认源兜底缺失 | 低（不做） |
| #4 | migu_video catchup 实测 | CLAUDE.md "节目单 tap-to-jump 跳到过去节目" + 三端门控回看 commit | **三端已统一在 `app-core/LivePlayer.vue`**（CLAUDE.md 已过期）；现有校验 + 留档即可判定 migu_video 协议层是否支持 | 中 |
| #5 | player-handoff 长剧性能 | AUDIT 批次 4.8 | 实现极简（25 行单变量）；TTL 5s 太短是真问题；落 sessionStorage 或 30s TTL 1 天修复 | 中 |
| #6 | HLS.js 跨端统一 | memory `app-ploader-hls-0.7-6-data-string` + `app-m3u8-ploader-7-bugs` | **三端已统一 1.6.16**（memory 已过期）；双套实现是 renderjs 隔离不是 hls.js 版本差异；抽 `loader-factory` 1-2 天完全消除 | 中 |

---

## 2. 真债识别（值得做）

### 2.1 `pluginStore.ts:374` 写死 localStorage 是 mobile 端静默不持久化根因

**问题**：`packages/shared/src/music/pluginEngine/pluginStore.ts:374`：

```ts
persist: {
  key: 'zplayer-music-plugins',
  storage: localStorage,  // ← 写死,绕过工厂 storage
}
```

**根因**：pinia-plugin-persistedstate 3.2.3 dist L11 优先级：**每店 storage 选项 > 工厂 storage**。mobile 端 `main.ts:33-39` 用 `createVersionedStorageLike` 包了 uni 适配 storage，但 pluginStore 的 `storage: localStorage` 把包装器**整个绕过**——APP 端没有 `window.localStorage` 抛出，**plugin 静默不持久化**。

**修复**（**5 分钟**）：

```ts
persist: {
  key: 'zplayer-music-plugins',
  // 删 storage 字段,依靠工厂 storage 注入: mobile=uni 适配, desktop/tv=localStorage
}
```

**验证**：

- H5 + APP 启动一次,导入音乐插件 → 杀掉 → 重启 → 插件仍在
- desktop 跨重启 pluginStore key 仍在

**相关文件**：
- `packages/shared/src/music/pluginEngine/pluginStore.ts:374`
- `apps/mobile/src/main.ts:33-39`（工厂 storage 接线，已正确）
- `apps/desktop/src/main.js:127-133`（同 mobile 模式）
- `apps/tv/src/main.js:66-72`（同 mobile 模式）

### 2.2 music 4 adapter 半统一（kugou / qq / kuwo / netease）

**现状**（agent #11 实读，**全部走共享 HttpClient 注入，不直连 `uni.request`**）：

| Adapter | 行数 | 继承 base | 签名复杂度 | 迁移难度 |
|---|---|---|---|---|
| kugou | 450 | ✗ | 中（CryptoJS MD5 + tracker 三选一） | ★☆☆ 简单（~30 行） |
| kuwo | 529 | ✗ | 中（kw_token 实例状态 + convert_sign 跨接口） | ★☆☆ 简单（~30 行） |
| qq | 563 | ✗ | 中（GET/POST 分叉 + g_tk + vkey） | ★★☆ 中（~60 行） |
| **netease** | **713** | ✗ | **极高**（weapi/eapi/linux 三套加密 + 随机 IP + brs 重试） | ★★★ 高（~120 行 + base 新增 `protected raw()` 透传方法） |

**关键发现**：

- 4 个都自建 `request()` 包装但**都走共享 `HttpClient`**——是"半统一"，不是"完全分散"
- netease 的 `postRequest` 内部直接传 `body: pre-encrypted string`，跟 base 的 `this.post(url, data, opts)` 签名不匹配（base 期望把 data 当对象），**base 必须新增透传方法**或允许子类继续 override `request`
- 跟 video Normalized 关系：**不可复用**——music 三件套（单曲/歌单/歌手）跟 video MetaItem 不对齐；应独立 `NormalizedSong/NormalizedPlaylist/NormalizedArtist`
- **desktop 直接受益**：desktop 完全走 `@zplayer/shared/music`，迁移消除"未来 desktop 改 http 行为漏改某 adapter"风险

**总迁移工作量**：~240 行 + base 加 `protected raw()` 方法（30 行）

**关联**：
- `CONTEXT.md` §2 标 ⚠️ 半统一 seam
- video Normalized PoC spec (`docs/superpowers/specs/2026-09-22-normalized-item-video-poc-design.md`) 是同形态可复制

### 2.3 Pinia 持久化版本化（spec §A 章 + 10 条工程补充）

**现状**：设计文档 `docs/STREMIO-STUDY-DETAIL-DESIGN.md` §A 章已写 envelope / version / migration 机制，但还有 **10 条工程化细节**未写（agent #12 gap 分析）：

1. `migratePersistedRaw` 6 case 单测矩阵
2. backup 失败降级（storage 配额满时不能阻塞主流程）
3. writeBack 失败时 hydrate 数据来源
4. 登记表模块顶层 import 时机
5. 并发写冲突（plugin L79-87 + WebDAV sync race）
6. `pluginStore` 特殊 key（按存储 key 索引，不是 store id）
7. music.ts 每店 serializer 与信封嵌套正交验证
8. audit 2.4.5 OAuth token 与信封联动
9. 错误日志前缀统一（`[persist-schema]`）
10. 降级后 UI 提示（事件 + App.vue toast）

**36 store 分级**（agent #12 建议）：

| 优先级 | store | key | 理由 |
|---|---|---|---|
| **P0** | `video/history` | `history` | episodeProgressMap v0→v1 迁移 |
| **P0** | `video/setting` | `setting` | audit 2.4.5 OAuth token + themeColorValue |
| **P0** | `video/site` | `site` | Site.type 8 值联合 + updatedAt? 可选 |
| **P0** | `music/pluginEngine/pluginStore` | `zplayer-music-plugins` | mobile 端今天**静默不持久化**——v1 登记顺手修 |
| **P0** | `sync/store` | `sync` | lastSyncedAt / tombstones / trafficMonth |
| **P0** | `novel/novel-source` | `novel-source` | customRules 复杂结构 + 缺字段兜底 |
| **P1** | 5 个中等 | — | 复杂结构 / 未来扩展风险 |
| **P2** | 其余 25 个 | — | 零行为变化直通 |

**跨端对齐现状**：mobile / desktop / tv 三端接线**已一致**（都是 `createPersistedState({ storage: createVersionedStorageLike(...) })` 全局工厂）。**真正唯一不一致**：`pluginStore.ts:374` 写死 localStorage（即 §2.1）。

**5 个真实回滚场景**：跨端 sync v2→v1 / 手动降回旧构建 / 并发写损坏 / storage 配额满 / 第三方 serializer 嵌套死循环。

### 2.4 HLS.js 跨端统一（loader 写法差异）

**关键修正**：CLAUDE.md / memory 里的"mobile 锁定 0.7.6"是**过时债点**。

| 端 | 实际版本 | 证据 |
|---|---|---|
| mobile | **1.6.16** | package.json `"^1.6.16"` + yb-video 静态 hls.min.js grep 命中 + ploader-string.ts 注释 |
| desktop | **1.6.16** | node_modules `package.json` `"version": "1.6.16"` |
| tv | **1.6.16** | `packages/app-core/src/utils/ad-strip-loader.ts:27` |

**双套 ad-strip 实现 ≠ 因 hls.js 版本**，是**因运行环境**：
- mobile `ploader-string.ts` (~440 行)：IIFE 自包含（renderjs webview 看不到父模块）
- desktop+tv `app-core/ad-strip-loader.ts` (~250 行)：正常 ESM import

**4 选项**：

| 选项 | 工作量 | 风险 | 推荐度 |
|---|---|---|---|
| A: mobile 升 1.x | 0 行（已 done） | 无 | — |
| B: desktop 降 0.7.6 | 300+ 行 + 7 bug 回归 | **极高** | **不推荐** |
| C: 不统一接受双套 | 0 行 | 技术债（loader 写法双份手抄） | 中（被 `verify-ploader-parity.mjs` 兜底） |
| **D: 抽 `loader-factory` 双端 adapter** | 200-400 行（1-2 天） | 中 | **推荐** |

**D 方案要点**：把 `ploader-string.ts` 搬到 `packages/app-core/src/loader-factory/` 下，暴露 `createStringPLoader(proxyPrefix)` + `createAdStripLoader()` 双工厂。mobile 调工厂拿字符串（仍是 IIFE 但由 app-core 出，**算法 0 重复**）。

### 2.5 player-handoff TTL 5s 太短

**实现极简**（agent #15 实读，**整文件 25 行**）：
- module-level 单变量（非 Map 非 store），单 key
- `at = Date.now()`，take 时 `Date.now() - at > 5000` 返 null
- API：`handoffPlayUrls(urls)` + `takeHandoffPlayUrls()`，take 已自带清空

**长剧性能边界**：

| 维度 | 数字 |
|---|---|
| uni-app navigateTo query 实测截断 | **~8KB**（APP 端 plus.runtime 路径） |
| 单集 URL 平均 | ~120 字节 |
| 500 集 JSON.encode | ~62KB |
| **结论** | ≤1000 集用 handoff 安全；1000+ 考虑分页 |

**3 个 race 场景**：

1. **TTL 5s 太短**——慢机/用户后台跳转 > 5s 时 take 返 null，回退 query.urls 丢几百集。**建议**：TTL → 30s 或落 `sessionStorage`
2. 单 key 设计 + 后写覆盖——take 已清空所以 OK
3. 跨端不可见（mobile JS 变量 desktop 看不到）——符合预期，无需修

**回退路径**：handoff 是优先通道（无损），query.urls 是兜底通道（有损）。两者并存 = 平滑过渡，老 share 链接 / 深链不破。

### 2.6 migu_video catchup 三端已统一（认知修正）

**关键修正**：CLAUDE.md 提到的 `apps/mobile/src/pages-sub/live-player/index.vue::buildCatchupUrl` **已经不存在**——commit `f2a3603b9` 把所有 catchup 模板逻辑抽出到 `packages/shared/src/live/catchup.ts::renderCatchupUrl`，mobile / desktop / TV **全部调这一个函数**。

**现状**（agent #14 实读）：

| 维度 | 现状 |
|---|---|
| catchup 模板渲染 | ✅ `packages/shared/src/live/catchup.ts::renderCatchupUrl`（zyfun "mode-source" 模式） |
| m3u 头解析 | ✅ `iptvParser.ts:75-159` 抓 `catchup` / `catchup-source`（全局 + 频道级 EXTINF 覆盖） |
| 协议门控 | ✅ `startReplay` 校验上游返回 `#EXTM3U`，403 HTML 不喂 yb-video |
| UI 门控 | ✅ `canReplay.value = isCatchupSupported(channel.playback)`——有模板就能回看，没有就 toast「暂不支持时移」 |
| 三端一致 | ✅ 三端都走 `app-core/LivePlayer.vue`（mobile / desktop / TV 共用） |
| 上游真支持度 | **不确定**——migu_video 是否在 master m3u8 头声明 catchup-source 仓库无样本可证 |

**4 修复选项**：

| 选项 | 工作量 | 风险 | 长期价值 | 推荐 |
|---|---|---|---|---|
| A: `parseM3uSource` 补 catchup-source 解析 | 0（已 done） | 0 | 中 | — |
| B: 给 migu_video/移动 IPTV 走门控 + toast | 0.5 天 | 低 | 中 | 中 |
| C: 抓 migu_video 私有签发 API | 2-4 周 | 高（endpoint 漂移 + 法律灰区） | 低 | **不推荐** |
| **D: 实测留档** | 1 天 | 0 | **高** | **推荐** |

**D 方案要点**：`startReplay` 校验失败时把 `{baseUrl, hostname, rendered, statusCode, body[:200]}` 写进 storage + console，**让用户贴真实失败现场**。有了真实样本才能判定 migu_video 协议层到底支不支持。

---

## 3. 明确不该做的（agent 已经否决）

### 3.1 music pluginEngine 通用化

**核心结论**：music pluginEngine 是"特化的"——不能也不该硬抽象成通用 plugin 平台。

**3 条迁移难点**：

1. **范式分裂**：music 是 JS+axios，comic/novel 是 JSON 规则。塞进一个 `plugin-engine/` 会形成"双 API"。
2. **builtin registry 类型爆炸**：`TKey/TAdapter/TEnableFlag` 三个 generic 参数。
3. **白名单 6 个包只有 axios 真实现**（cheerio/dayjs/qs/he/big-integer 都是 throw "未实现"）——承载规则类 plugin 是**实质功能空缺**。

**真诊断 `shell-mode-hardcoded-buitin-source-pages`**：**不是 plugin 平台缺失**——是空壳模式下页面硬编码源名 + builtins 数组需要聚合插件下发才填充，没聚合插件就没源。

**修复路径**（**不在 plugin 平台化**）：

1. 空壳模式兜底默认源：comic / music 工厂顶层硬编码 1-2 个白名单默认源，**照搬 `audio/factory.ts::DEFAULT_ENABLED_KEYS` 套路**
2. 页面层硬编码替换：`getComicHome` / `useMusicBrowse` 改"enabledBuiltinKeys 为空时 fallback 到 netease/copymanga"——已部分做过，需复核
3. plugin 平台化**不会**改善这场景（plugin 是装第三方源用的，不是装首启默认源用的）

### 3.2 video Normalized 复用给 music

**核心结论**：music 跟 video 的领域对象**完全不对齐**。

| 概念 | video Normalized | music 现状 | 是否同形 |
|---|---|---|---|
| 详情载体 | `NormalizedMetaItem` + 内嵌 `NormalizedEpisode[]` | `MusicSong`（单曲本身含元数据） | ✗ |
| 列表载体 | `NormalizedMetaItem[]`（同形态） | `MusicSong[]` + `MusicPlaylist[]` + `MusicArtist[]` 三种 | ✗ |
| 播放流 | `NormalizedStream`（url+quality+codec+subtitles+referer） | **只是个 string URL**，质量档走适配器侧 `getStreamUrl(songId, quality)` | ✗ |
| 播放协议 | hls/mp4/flv + intro skip + 多音轨 | 单 mp3/m4a 直链 + 歌词 + MV 平行 | ✗ |

**正确路径**：music 沿用 `IMusicAdapter` 接口（已 22 个方法覆盖六类场景），不动 Normalized 概念。要做"渲染层契约"应另立 `packages/shared/src/music/types/normalized.ts` 写 `NormalizedSong/NormalizedPlaylist/NormalizedArtist`。

### 3.3 migu_video 私有签发 API 抓包

**核心结论**：2-4 周工作量 + 高风险 + 长期价值低（只服务一家 CDN）。

具体反对理由：
- endpoint 不稳定（migu_video 改版就废）
- 法律灰区（逆向私有 API）
- 单点失败污染 commit 历史（用户切源即废）

**正确路径**：D 选项实测留档，1 天工作量，0 风险。

---

## 4. CLAUDE.md / memory 已过期修正（重要）

下列 3 条**前提已不成立**，需要更新对应 CLAUDE.md / memory 文件：

### 4.1 migu_video catchup CLAUDE.md 描述

**过期内容**：CLAUDE.md "节目单 tap-to-jump 跳到过去节目不生效" 提到 `apps/mobile/src/pages-sub/live-player/index.vue::buildCatchupUrl`。

**修正**：该函数**已不存在**——commit `f2a3603b9` 已抽到 `packages/shared/src/live/catchup.ts::renderCatchupUrl`，三端共用。

**影响**：CLAUDE.md §"节目单 tap-to-jump" 整节需要重写。memory `iptv-catchup-tap-jump` 也需要更新（虽然提到了 commit f2a3603b9，但没说明三端已统一的事实）。

### 4.2 HLS.js mobile 锁定 0.7.6

**过期内容**：memory `app-ploader-hls-0.7-6-data-string` / `app-m3u8-ploader-7-bugs` / CLAUDE.md "5 个连锁 bug 全在 0.7.6 锁定"。

**修正**：三端 hls.js 已统一 **1.6.16**。mobile ploader-string.ts 注释明确写"项目内置 hls.js 已升级到 1.6.16 (mobile/desktop 同版本)"。

**影响**：3 条 memory 前提失效。新 memory 应记录"hls.js 三端统一 1.6.16"，但 0.7.6 时代的 5 个连锁 bug 经验**仍有效**（升 2.x 时仍要面对相同陷阱）。

### 4.3 music 4 adapter "绕过 transport seam"

**过期内容**：CLAUDE.md §Music 适配器："未迁移的适配器：kugou、qq、kuwo、netease（有自定义 request 方法直接调 uni.request）"。

**修正**：4 个 adapter **都走共享 HttpClient 注入**（`useHttpClient()`），**不直连 `uni.request`**。只是都自建 `request()` 包装方法，没用 base 的 `this.get/this.post`。是"半统一"不是"完全分散"。

**影响**：CLAUDE.md 描述精度需要更新，memory `Music 模块空 Data 真根因` 部分说法需要复核。

---

## 5. Quick win 清单（按 ROI 排序）

| # | 修复 | 工作量 | 价值 | 来源 |
|---|---|---|---|---|
| QW1 | `pluginStore.ts:374` 删 `storage: localStorage` 一行 | **5 分钟** | **修 mobile 端 pluginStore 静默不持久化真 bug** | §2.1 / agent #12 |
| QW2 | `startReplay` 校验失败留档（migu_video 实测样本） | **1 天** | migu_video 协议层是否支持的真实诊断 | §2.6 / agent #14 |
| QW3 | `player-handoff.ts` TTL 5s → 30s 或落 sessionStorage | **1 天** | 明显降低用户感知丢集 | §2.5 / agent #15 |
| QW4 | 空壳模式工厂顶层硬编码默认源（comic / music 照搬 `audio/factory.ts::DEFAULT_ENABLED_KEYS`） | **半天** | 修首页白屏 | §3.1 / agent #13 |

**总计 2 天拿到 4 个明确修复**。

---

## 6. 中长期方向（4-6 周）

| 方向 | 工作量 | 价值 | 关键决策 |
|---|---|---|---|
| **video Normalized PoC** | 2.5-4 周 | 高（adapter 字段归一化 + 跨源聚合基础） | **已 spec/plan 落地**（`docs/superpowers/specs/2026-09-22-normalized-item-video-poc-design.md` + 同名 plan） |
| **music 4 adapter → MusicAdapterBase** | 4 周 | 高（消除 desktop/mobile 行为漂移风险） | netease 难度高需 base 加 `protected raw()` 透传方法 |
| **Pinia 版本化** | 4-6 周 | 中（已知债 + 设计文档已写） | 36 store 分级 P0 高 6 个先动 |
| **HLS.js 抽 loader-factory** | 1-2 天 | 中（消除手抄漂移） | 跟 video Normalized PoC 平行做 |

**推荐执行顺序**：

```
video Normalized PoC (4 周) 
  ↓ 同时并行
HLS.js loader-factory (2 天)
QW1 + QW4 + QW2 + QW3 穿插
  ↓ 完成后
music 4 adapter 迁移 (4 周)
  ↓ 同时并行
Pinia 版本化 mechanism (2 周先做 §A)
```

---

## 7. 参考资料

### 7.1 已有文档

- `docs/STREMIO-ARCHITECTURE-STUDY.md` (2026-09-09) — Stremio 学习笔记
- `docs/STREMIO-STUDY-DETAIL-DESIGN.md` (2026-09-09) — 实施级设计
- `docs/superpowers/specs/2026-09-22-normalized-item-video-poc-design.md` (2026-09-22) — video Normalized PoC spec
- `docs/superpowers/plans/2026-09-22-normalized-item-video-poc.md` (2026-09-22) — video Normalized PoC plan
- `docs/adr/0001-audio-source-unified-id.md` — 音频统一 id 模型
- `docs/adr/0002-audio-builtin-adapter-pattern.md` — 音频内置源模式
- `docs/AUDIT-REMEDIATION-PLAN-2026-09.md` — 9 月评审修复计划
- `CONTEXT.md` — 架构词汇表
- `CLAUDE.md` — 用户/项目指令

### 7.2 相关 memory

- `app-m3u8-ploader-7-bugs.md` — mobile pLoader 7 个连锁 bug（前提 0.7.6 已过期，但经验仍有效）
- `app-ploader-hls-0.7-6-data-string.md` — hls.js 0.7.6 data 必须是 string（**前提过期**）
- `iptv-catchup-tap-jump.md` — IPTV 节目单 tap-to-jump（**部分过期**：三端已统一）
- `Music Tab Empty Data True Root Cause.md` — netease 加密在 try 外 + APP 无 TextEncoder（**部分过期**：adapter 都走 HttpClient）
- `shell-mode-hardcoded-buitin-source-pages.md` — 空壳模式硬编码内置源（**真因重新定位**）
- `ffzy-ad-tail-drift.md` — ffzy 广告尾部漂移
- `video-cache-resume-hang-plusio-filereader.md` — 续下卡死无进度

### 7.3 相关 commit

- `f2a3603b9 feat(live): 三端门控回看+EPG 频道名匹配+分片缓存` — catchup 三端统一
- `f87ba4f48 feat(desktop): 网盘聚合搜索——pansou 内置服务` — pansou 网盘
- `a49027de4 feat(player): 三端换源——播不了就跨站搜同款一键切` — 跨源换源
- `6a0087446 feat(music): MV 双源兜底` — MV 兜底
- `b6cf9a6e1 fix(desktop): 评审四连修` — 桌面评审

---

## 8. 元数据

- **作者**：6 个 subagent + 主 agent 综合
- **报告长度**：本综合文档 ~600 行；6 个子研究原始汇报已通过 task notification 返回（agent ID 见 §0 触发时记录）
- **下次复核触发**：4 个 quick win 完成后 / video Normalized PoC 落地后 / Pinia 版本化 §A 落地后
- **过期策略**：本文跟 4 条 quick win 状态强绑定——任一 quick win 完成后，对应章节需更新"已 done"标记

---

## 9. 一页总结（给老板看）

```
┌────────────────────────────────────────────────────────────────┐
│  zplayer 2026-09-22 6 方向研究综合:                            │
│                                                                │
│  🎯 最高 ROI: pluginStore.ts:374 删 storage: localStorage 一行 │
│      5 分钟修 mobile 端 pluginStore 静默不持久化真 bug         │
│                                                                │
│  ⚡ 4 quick win (2 天):                                        │
│      QW1 pluginStore 一行删除 (5 min)                          │
│      QW2 migu_video 实测留档 (1 天)                            │
│      QW3 player-handoff TTL 30s (1 天)                        │
│      QW4 空壳默认源兜底 (半天)                                 │
│                                                                │
│  📚 3 处过期认知修正:                                          │
│      ① migu_video catchup 三端已统一(CLAUDE.md 已过期)        │
│      ② hls.js 三端已统一 1.6.16(memory 0.7.6 已过期)          │
│      ③ music 4 adapter 走共享 HttpClient(CLAUDE.md 表述不准)  │
│                                                                │
│  🚫 3 个明确否决:                                              │
│      ① music pluginEngine 通用化(硬抽象收益不抵复杂度)        │
│      ② video Normalized 复用给 music(领域不对齐)              │
│      ③ migu_video 私有 API 抓包(2-4 周 + 高风险)              │
│                                                                │
│  🛣️ 4 个中长期方向:                                            │
│      video Normalized PoC (4 周,已 spec/plan)                 │
│      music 4 adapter 迁移 (4 周)                               │
│      Pinia 版本化 (4-6 周)                                     │
│      HLS.js loader-factory (1-2 天)                           │
└────────────────────────────────────────────────────────────────┘
```
