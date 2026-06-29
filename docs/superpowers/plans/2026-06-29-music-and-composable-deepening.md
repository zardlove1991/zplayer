# music transport 与 composable 层架构深化——实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: 用 superpowers:subagent-driven-development（推荐）或 superpowers:executing-plans 逐 Task 实现。Steps 用 `- [ ]` checkbox 跟踪。

**Goal:** 把 music 模块的 transport seam 收敛为真 seam（6/6 adapter 经 `MusicAdapterBase`），让 `useMusicBrowse` 的 interface 诚实化，删除死代码 `useFilm`。消除 transport 真相复制（locality 回到一处）与多源假象。

**Architecture:** `MusicAdapterBase` 新增严格 `request<T>`（检查 statusCode，2xx 返回 data）；5 个绕道 adapter（netease/qq/kuwo/kugou/bilibili）改为继承 base，删私有 transport，换 `this.request`。宽松 `get/post` 保留给 migu/qianqian，零行为变更。详见 `docs/superpowers/specs/2026-06-29-music-and-composable-deepening-design.md`。

**Tech Stack:** uni-app（Vue3 `<script setup>`）、TypeScript、Pinia。无测试框架，靠人工真机/冒烟验证。

---

## 前置约定（务必先读）

1. **无测试框架**：CLAUDE.md 明确项目未配置测试。本计划用 **grep + 人工冒烟** 替代：每个 Task 的「验证」步骤需 `pnpm dev` 跑起来点一遍对应功能。
2. **type-check 暂缓**：按约定功能开发期间不跑 `pnpm type-check`，留到 Task 9 收尾。
3. **commit 用中文**（已约定）。
4. **架构语言**：先读 `CONTEXT.md` 对齐「transport seam / shallow / deletion test」等词汇。
5. **方向已定**：候选 2 走方向 B（诚实化，非真多源），候选 3 走方向 B（删除 useFilm）。方向 A 均为后续。

## File Structure

| 文件 | 动作 | Task |
|---|---|---|
| `src/adapters/music/base.ts` | 改：新增严格 `request<T>` | 1 |
| `src/adapters/music/netease.ts` | 改：继承 base + 迁 transport | 2 |
| `src/adapters/music/qq.ts` | 改：继承 base + 迁 transport | 3 |
| `src/adapters/music/kuwo.ts` | 改：继承 base + 迁 transport | 4 |
| `src/adapters/music/kugou.ts` | 改：继承 base + 迁 transport | 5 |
| `src/adapters/music/bilibili.ts` | 改：继承 base + 迁 transport | 6 |
| `src/composables/useMusicBrowse.ts` + 4 个 music 页面 | 改/改名：诚实化 | 7 |
| `docs/adr/0001-music-browse-source-strategy.md` | 新增 ADR | 7 |
| `src/composables/useFilm.ts` | 删除 | 8 |

---

## Task 1: transport seam 增强（base.ts 新增严格 request）

**目的**：给绕道 adapter 一个「检查 statusCode」的统一入口，是后续 5 个迁移 Task 的前提。

**Files:**
- Modify: `src/adapters/music/base.ts`

- [ ] **Step 1: 在 `MusicAdapterBase` 内新增 `request<T>`**

在现有 `get` / `post` 之后追加（保留宽松 `get/post` 不动）：

```ts
/**
 * 严格 transport：非 2xx 抛错，2xx 返回 data。
 * 供依赖 statusCode 判断失败（weapi 鉴权、4xx/5xx 错误体）的 adapter 使用。
 * 宽松的 get/post（不检查 statusCode）保留给端点宽松的 migu/qianqian。
 */
protected async request<T = any>(opts: {
  url: string
  method?: 'GET' | 'POST'
  params?: Record<string, any>
  data?: any
  headers?: Record<string, string>
  timeout?: number
}): Promise<T> {
  const res = await this.http.request<T>(opts)
  if (res.statusCode < 200 || res.statusCode >= 300)
    throw new Error(`HTTP ${res.statusCode}`)
  return res.data
}
```

- [ ] **Step 2: 验证**

`pnpm dev` 起服务，确认无编译错误（base 改动不触及运行时路径，migu/qianqian 仍走 get/post）。

- [ ] **Step 3: Commit**

```bash
git -C /Users/songyu/wlsk/zplayer commit -am "refactor(music): transport seam 新增严格 request（检查 statusCode）"
```

---

## Task 2: 迁移 netease

**注意**：netease 最复杂——weapi 加密 + `postRequest` 强制 `Content-Type: application/x-www-form-urlencoded`。

**Files:**
- Modify: `src/adapters/music/netease.ts`

- [ ] **Step 1: 改为继承 base**

```ts
// 旧
export class NeteaseAdapter implements IMusicAdapter {
// 新
import { MusicAdapterBase } from './base'
export class NeteaseAdapter extends MusicAdapterBase {
```

删除 `import { proxyUrl } from '@/api/http'`（不再需要）。

- [ ] **Step 2: 删除私有 `postRequest`，调用点改 `this.request`**

删掉 `postRequest` 方法（行 69-85）。每个 `this.postRequest<any>(URL, body, headers)` 调用改为：

```ts
this.request<any>({
  url: URL,
  method: 'POST',
  data: body,
  headers: { ...this.buildHeaders(), 'Content-Type': 'application/x-www-form-urlencoded' },
})
```

涉及调用点（逐个改，别漏）：`search`、`getWeApiDownloadUrl`、`getEAPIDownloadUrl`、`getLyrics`、`getSongById`、`getHotSongs`、`getHotPlaylists`、`fetchArtistsByCategory`、`getArtistHotSongs` 内的 attempts 循环。`buildHeaders()`（UA/Referer/X-Real-IP/X-Forwarded-For）保留不动。

- [ ] **Step 3: 验证**

真机/浏览器冒烟：netease 搜索（cloudsearch）、热门歌单（推荐 tab）、榜单（charts tab）、歌手列表（artists tab）。确认 weapi 鉴权路径仍正常（`code === 200` 判断不变）。

- [ ] **Step 4: Commit**

```bash
git -C /Users/songyu/wlsk/zplayer commit -am "refactor(music): netease 迁移到 transport seam（继承 base）"
```

---

## Task 3: 迁移 qq

**Files:**
- Modify: `src/adapters/music/qq.ts`

- [ ] **Step 1: 改为继承 base，删 `proxyUrl` import 与私有 `request`**

```ts
export class QqAdapter extends MusicAdapterBase {
```

删除私有 `request`（行 32-48）。

- [ ] **Step 2: 调用点改 `this.request`**

原 `this.request<T>(url, { data, header, method })` 改为 `this.request<T>({ url, method: (method as 'GET'|'POST') ?? 'GET', data, headers: header })`。注意：

- POST 调用（`getStreamUrl`、`getHotPlaylists`、`getHotSongs`、`getHotArtists`）原本 `data` 已是 `JSON.stringify(...)`、header 带 `'Content-Type': 'application/json'`——保留这个 `data` 字符串与 header 不变。
- GET 调用（`search`、`getLyrics`、`getSongById`、`getArtistHotSongs`、`getPlaylistSongs`）`data` 是对象。

- [ ] **Step 3: 验证**

冒烟：qq 搜索、qq 榜单（musicu.fcg）、qq 歌单/歌词。

- [ ] **Step 4: Commit**

```bash
git -C /Users/songyu/wlsk/zplayer commit -am "refactor(music): qq 迁移到 transport seam"
```

---

## Task 4: 迁移 kuwo

**Files:**
- Modify: `src/adapters/music/kuwo.ts`

- [ ] **Step 1: 继承 base，删 `proxyUrl` import 与私有 `request`（固定 GET）**

```ts
export class KuwoAdapter extends MusicAdapterBase {
```

删除私有 `request`（行 39-55）。

- [ ] **Step 2: 调用点改 `this.request`（全部 GET）**

原 `this.request<T>(url, { data, header })` → `this.request<T>({ url, method: 'GET', data, headers: header })`。`buildHeaders()`（kw_token/csrf）保留。

- [ ] **Step 3: 验证**

冒烟：kuwo 搜索、getHotSongs（榜单 + 封面补全并发）、歌词、歌单详情。

- [ ] **Step 4: Commit**

```bash
git -C /Users/songyu/wlsk/zplayer commit -am "refactor(music): kuwo 迁移到 transport seam"
```

---

## Task 5: 迁移 kugou

**Files:**
- Modify: `src/adapters/music/kugou.ts`

- [ ] **Step 1: 继承 base，删 `proxyUrl` import 与私有 `request`（固定 GET）**

```ts
export class KugouAdapter extends MusicAdapterBase {
```

删除私有 `request`（行 42-58）。

- [ ] **Step 2: 调用点改 `this.request`（全部 GET）**

原 `this.request<T>(url, { data, header })` → `this.request<T>({ url, method: 'GET', data, headers: header })`。

- [ ] **Step 3: 验证**

冒烟：kugou 搜索、getStreamUrl（三条降级链 mobile/tracker/webapi）、getHotSongs、getHotPlaylists、getHotArtists、getPlaylistSongs。

- [ ] **Step 4: Commit**

```bash
git -C /Users/songyu/wlsk/zplayer commit -am "refactor(music): kugou 迁移到 transport seam"
```

---

## Task 6: 迁移 bilibili

**注意**：bilibili 用 `http()` 兼容函数（非 this.http）+ WBI 签名。**实现前先读全文**确认 `http()` 调用点与 WBI 签名位置。

**Files:**
- Modify: `src/adapters/music/bilibili.ts`

- [ ] **Step 1: 先读全文，定位所有 `http(...)` 调用与 WBI 签名逻辑**

- [ ] **Step 2: 继承 base**

```ts
export class BilibiliAdapter extends MusicAdapterBase {
```

- [ ] **Step 3: `http(opts)` 调用改 `this.request`（注意 statusCode 行为差异）**

bilibili 原走 `http()`（不检查 statusCode）。改 `this.request`（检查 statusCode）**会收紧**：原本 4xx 静默返回错误体，迁移后非 2xx 抛错。逐调用点确认：B 站接口正常应是 200，收紧是安全的；但 `getStreamUrl` 等已有 try/catch 兜底的路径不受影响。WBI 签名逻辑（wbi sign / key）**完全不动**，只换 transport 入口。

- [ ] **Step 4: 验证**

冒烟：bilibili 搜索（WBI 签名路径）、getStreamUrl（playurl）、合集检测、歌词。

- [ ] **Step 5: Commit**

```bash
git -C /Users/songyu/wlsk/zplayer commit -am "refactor(music): bilibili 迁移到 transport seam"
```

---

## Task 7: useMusicBrowse 诚实化（方向 B）+ ADR

**目的**：消除「通用 browse 层」假象，承认当前仅 netease，记 ADR 锁定决策。

**Files:**
- Modify: `src/composables/useMusicBrowse.ts`
- Modify: `src/pages-sub/music/{index,playlist,chart,artist}/index.vue`
- Create: `docs/adr/0001-music-browse-source-strategy.md`

- [ ] **Step 1: 改名为 useNeteaseBrowse**

```bash
git -C /Users/songyu/wlsk/zplayer mv src/composables/useMusicBrowse.ts src/composables/useNeteaseBrowse.ts
```

文件内 `export function useMusicBrowse()` → `useNeteaseBrowse()`。顶部补一段注释明确：「当前 music 主页 3 tab 仅 netease 提供数据源；多源 browse 见后续方向 A。选源决策见 ADR-0001。」`OFFICIAL_CHARTS` 等编排逻辑保持不动（这是本模块的 leverage，不是透传）。

- [ ] **Step 2: 改 4 个 music 页面的调用**

`useMusicBrowse()` → `useNeteaseBrowse()`（4 个页面：`music/index`、`music/playlist`、`music/chart`、`music/artist`）。

- [ ] **Step 3: 写 ADR-0001**

创建 `docs/adr/0001-music-browse-source-strategy.md`：

```markdown
# ADR-0001：music 主页 browse 层的选源策略

- 日期：2026-06-29
- 状态：已采纳

## 决策
music 主页 3 tab（推荐/榜单/歌手）的 browse 层现阶段**仅以 netease 为数据源**，
不实现跨源协调。该层诚实命名为 `useNeteaseBrowse`。

## 背景
factory 已支持 `getXxx(source)` 多源参数，且 `useMusic.crossSourceSearch` 是真跨源。
但主页浏览所需的 `getHotPlaylists/getHotArtists/getArtistHotSongs` 目前只有 netease/kuwo
部分实现。在其余源补全前做「真多源 browse」是 YAGNI。

## 后果
- 不再把 browse 层伪装成通用（避免误导维护者以为换 source 即可切源）。
- source-selection seam 的多源能力保留在 factory 层；未来方向 A 从 factory 接入。
- 重开条件：≥2 个源完整实现主页方法时，再评估升级为 `useMusicBrowse` 真多源。
```

- [ ] **Step 4: 验证**

冒烟：music 主页 3 tab 数据正常加载（行为不变，仅改名）。

- [ ] **Step 5: Commit**

```bash
git -C /Users/songyu/wlsk/zplayer commit -am "refactor(music): useMusicBrowse 诚实化为 useNeteaseBrowse + ADR-0001"
```

---

## Task 8: 删除 useFilm（方向 B）

**目的**：清死代码壳。已 grep 确认 0 调用。

**Files:**
- Delete: `src/composables/useFilm.ts`

- [ ] **Step 1: 再确认 0 调用**

```bash
grep -rn "useFilm(" src || echo "0 调用，可安全删除"
```

- [ ] **Step 2: 删除**

```bash
git -C /Users/songyu/wlsk/zplayer rm src/composables/useFilm.ts
```

- [ ] **Step 3: 验证**

`pnpm dev` 冒烟：首页/搜索/详情/播放 各点一遍（useFilm 若被自动导入引用会在编译期暴露）。`useSource`（上游）不受影响。

- [ ] **Step 4: Commit**

```bash
git -C /Users/songyu/wlsk/zplayer commit -m "refactor: 删除死代码 useFilm（0 调用的 shallow 透传）"
```

---

## Task 9: 收尾验收（seam 统一性 + lint + type-check）

- [ ] **Step 1: 验证 transport seam 已统一**

```bash
echo "=== music adapter 基类关系（期望 6/6 extends base）==="
grep -rn "extends MusicAdapterBase\|implements IMusicAdapter" src/adapters/music/*.ts
echo "=== music adapter 内残留的 uni.request（期望 0）==="
grep -rn "uni.request" src/adapters/music || echo "0 处，seam 已统一"
echo "=== music adapter 内残留的 proxyUrl（期望 0，统一走 HttpClient）==="
grep -rn "proxyUrl" src/adapters/music || echo "0 处"
```

- [ ] **Step 2: lint + type-check**

```bash
pnpm lint:fix
pnpm type-check   # 收尾阶段跑，清新增错误
```

- [ ] **Step 3: 全量真机冒烟**

逐源验证（netease/qq/kuwo/kugou/bilibili/migu/qianqian）：搜索、取播放地址、歌词；music 主页 3 tab；视频/直播页不受影响。

- [ ] **Step 4: 更新 CONTEXT.md / CLAUDE.md（若有偏差）**

迁移完成后，若实际基类关系与 `CONTEXT.md` §2 描述有出入，更新对应行。

- [ ] **Step 5: Commit**

```bash
git -C /Users/songyu/wlsk/zplayer commit -am "chore(music): 架构深化收尾（lint + type-check + seam 统一验证）"
```

---

## 完成定义

- 6/6 music adapter `extends MusicAdapterBase`；music adapter 内 0 处 `uni.request`、0 处散落 `proxyUrl`。
- `useMusicBrowse` → `useNeteaseBrowse`，ADR-0001 落地。
- `useFilm` 删除，项目正常构建。
- 全源真机冒烟行为与迁移前一致；`pnpm lint` 通过；type-check 无新增错误。
