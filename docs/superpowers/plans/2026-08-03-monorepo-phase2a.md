# Phase 2a: 音乐模块迁移 shared 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 music 业务层（11 adapter + 5 store + 1 composable useMusicLyrics）从 `apps/mobile/src/adapters/music/` + `stores/music*` 迁到 `packages/shared/src/music/`，mobile 改 import `@zplayer/shared/music`，mobile 音乐功能零回归。**`useMusic` + `useMusicBrowse` 留 mobile**（用 `uni.showToast` + `uni.createInnerAudioContext`，Phase 2a 决策）。desktop music view（Phase 2b）待后续 plan。

**Architecture:** `packages/shared/src/music/{adapters,stores,composables}`（mobile + desktop 共享）。adapter 分两类改造：MusicAdapterBase 子类（migu/qianqian）只搬位置；自定义 `uni.request` 的 4 adapter（kugou/kuwo/qq/netease）改 `useHttpClient()`（保留 netease 加密）。shared/core 的 setPlatformHttp 注入（Phase 1 已就绪）。

**Tech Stack:** pnpm workspace / Turborepo / uni-app / Vue 3 / Pinia 3 / TypeScript（同 Phase 1）

**Spec:** `docs/superpowers/specs/2026-08-03-monorepo-and-music-desktop-design.md` §8.1 + 8.2 + Phase 2.1/2.2
**分支:** `refactor/monorepo`（Phase 1 后继续）
**前置:** Phase 1 完成（shared/core setPlatformHttp 注入 + mobile main.ts 注入已就绪）

---

## 前置探索结论（plan 阶段确认）

1. **music adapter 分类**（grep `uni.request` + `extends MusicAdapterBase` 确认）：
   - **MusicAdapterBase 子类**（用 `this.http.get/post`）：`migu`（447行）/ `qianqian`（138行）—— 改造小（只搬位置）
   - **自定义 `uni.request`**：`kugou`（399）/ `kuwo`（364）/ `qq`（427）/ `netease`（395）+ `netease-crypto.ts`（99）—— 改造中（uni.request → useHttpClient，保留加密）
   - **bilibili**（205）：WBI sign（shared/core 的 signedGet）+ http() —— 改造小
   - `base.ts`（40）/ `factory.ts`（78，Phase 1 Gap 22 已改 lazy）/ `types.ts`（72）

2. **factory bilibili key 不冲突**：video factory（`createAdapter(site)`，key = site.type）与 music factory（`getMusicAdapter(source)`，key = source）是分开的 factory，`bilibili` 在各自 factory 不冲突。spec §8.1 注释的"factory 注册 key 冲突"不成立（两 factory 独立）。

3. **wbi-sign shim 可删**：Phase 1 Task 4 建的 `apps/mobile/src/utils/wbi-sign.ts` shim（委托 shared/core）在 Phase 2a 后无人用（video bilibili 在 shared/video 用 shared/core；music bilibili 进 shared/music 用 shared/core）→ Phase 2a 末删 shim。

4. **music store/composable 用 shared/core http**（间接，通过 adapter/composable）+ pinia（已在 shared deps）。

---

## Task 1: shared/music 骨架 + package.json exports

**Files:**
- Create: `packages/shared/src/music/{adapters,stores,composables}/.gitkeep`（占位）
- Modify: `packages/shared/package.json`（加 `./music` exports）

- [ ] **Step 1: 创建 music 子目录**

```bash
mkdir -p packages/shared/src/music/{adapters,stores,composables}
```

- [ ] **Step 2: shared/package.json 加 ./music exports**

`packages/shared/package.json` 的 `exports` 字段，在 `./video` 后加：

```json
    "./music": {
      "import": { "types": "./src/music/index.ts", "default": "./src/music/index.ts" },
      "types": "./src/music/index.ts"
    }
```

> pinia / pinia-plugin-persistedstate / md5 deps 已在 Phase 1 Task 6 加（music store 用 pinia，netease-crypto 可能用 crypto-js —— Step 3 确认）。

- [ ] **Step 3: 加 netease-crypto 依赖（crypto-js）**

`netease-crypto.ts:1 import CryptoJS from 'crypto-js'`（grep 确认）。`shared/package.json` 加依赖：

```bash
cd packages/shared
pnpm add crypto-js@^4.2.0
```

> Phase 1 Task 4 Gap 11 延后到 Phase 2 加（之前 music 不在 shared）。现在 netease 进 shared，crypto-js 必须随之进。

- [ ] **Step 4: commit**

```bash
git add -A
git commit -m "refactor(monorepo): Phase 2a Task 1 shared/music 骨架 + ./music exports"
```

---

## Task 2: 搬 types.ts + base.ts（shared/music/adapters/）

**Files:**
- Move: `apps/mobile/src/adapters/music/{types,base}.ts` → `packages/shared/src/music/adapters/`

- [ ] **Step 1: 搬 types.ts + base.ts**

```bash
git mv apps/mobile/src/adapters/music/types.ts packages/shared/src/music/adapters/types.ts
git mv apps/mobile/src/adapters/music/base.ts packages/shared/src/music/adapters/base.ts
```

- [ ] **Step 2: 确认 base.ts import（已在 Phase 1 Task 5 改 from shared/core）**

```bash
grep -nE "^import" packages/shared/src/music/adapters/base.ts
```

预期：`import type { HttpClient } from '@zplayer/shared/core'` + `import { useHttpClient } from '@zplayer/shared/core'`（Phase 1 Task 5 已改，无需再改）。

> types.ts 无外部 import（纯类型 + 常量），搬后无需改。

- [ ] **Step 3: commit**

```bash
git add -A
git commit -m "refactor(monorepo): Phase 2a Task 2 搬 music types + base 到 shared/music/adapters"
```

---

## Task 3: 搬 MusicAdapterBase 子类（migu + qianqian）

**Files:**
- Move: `apps/mobile/src/adapters/music/{migu,qianqian}.ts` → `packages/shared/src/music/adapters/`

- [ ] **Step 1: 搬 migu + qianqian**

```bash
git mv apps/mobile/src/adapters/music/migu.ts packages/shared/src/music/adapters/migu.ts
git mv apps/mobile/src/adapters/music/qianqian.ts packages/shared/src/music/adapters/qianqian.ts
```

- [ ] **Step 2: 确认 import（相对 './base' + './types' 同目录搬，不变）**

```bash
grep -nE "^import" packages/shared/src/music/adapters/migu.ts packages/shared/src/music/adapters/qianqian.ts
```

预期：`from './base'` + `from './types'`（同目录，不变）。无 `@/*` import（migu/qianqian 用 MusicAdapterBase 的 this.http，不直接 import http）。

> migu/qianqian 改造小（只搬位置，业务逻辑不变）。

- [ ] **Step 3: commit**

```bash
git add -A
git commit -m "refactor(monorepo): Phase 2a Task 3 搬 migu + qianqian（MusicAdapterBase 子类）"
```

---

## Task 4: 搬 bilibili adapter（WBI sign）

**Files:**
- Move: `apps/mobile/src/adapters/music/bilibili.ts` → `packages/shared/src/music/adapters/bilibili.ts`
- Modify: `bilibili.ts` import（`@/utils/wbi-sign` → `@zplayer/shared/core`）

- [ ] **Step 1: 搬 bilibili.ts**

```bash
git mv apps/mobile/src/adapters/music/bilibili.ts packages/shared/src/music/adapters/bilibili.ts
```

- [ ] **Step 2: 改 import @/utils/wbi-sign → @zplayer/shared/core**

```bash
sed -i '' "s|from '@/utils/wbi-sign'|from '@zplayer/shared/core'|g" packages/shared/src/music/adapters/bilibili.ts
```

bilibili 用 `BILI_HEADERS` + `signedGet`（from wbi-sign，shared/core 提供）。

- [ ] **Step 3: 确认无残留 @/* import**

```bash
grep -nE "from '@/" packages/shared/src/music/adapters/bilibili.ts && echo "⚠️ 有残留" || echo "✅ 无残留"
```

- [ ] **Step 4: commit**

```bash
git add -A
git commit -m "refactor(monorepo): Phase 2a Task 4 搬 music bilibili（WBI sign 改 shared/core）"
```

---

## Task 5: 搬自定义 request adapter（kugou + kuwo + qq + netease + netease-crypto）

**Files:**
- Move: `apps/mobile/src/adapters/music/{kugou,kuwo,qq,netease,netease-crypto}.ts` → `packages/shared/src/music/adapters/`
- Modify: 4 adapter 的 `uni.request` + `proxyUrl` → `useHttpClient().request`

**这是 Phase 2a 最复杂的 Task**（4 adapter 自定义 request 改造）。

- [ ] **Step 1: 搬 5 文件**

```bash
for f in kugou kuwo qq netease netease-crypto; do
  git mv apps/mobile/src/adapters/music/$f.ts packages/shared/src/music/adapters/$f.ts
done
```

- [ ] **Step 2: 改 import（@/api/http → @zplayer/shared/core）**

```bash
# 4 adapter 的 proxyUrl import 改 shared/core（proxyUrl 在 shared/core 注入点）
find packages/shared/src/music/adapters -name "*.ts" -exec sed -i '' "s|from '@/api/http'|from '@zplayer/shared/core'|g" {} +
```

- [ ] **Step 3: 改造 netease 的 postRequest（uni.request → useHttpClient）**

`packages/shared/src/music/adapters/netease.ts` 的 `postRequest`（约 line 69-85）：

改前：
```ts
import { proxyUrl } from '@zplayer/shared/core'  // Step 2 已改
...
private postRequest<T>(url: string, body: string, headers: Record<string, string>): Promise<T> {
  return new Promise((resolve, reject) => {
    uni.request({
      url: proxyUrl(url),
      method: 'POST',
      data: body,
      header: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
      success: (res) => {
        if (res.statusCode >= 200 && res.statusCode < 300) resolve(res.data as T)
        else reject(new Error(`HTTP ${res.statusCode}`))
      },
      fail: err => reject(err),
    })
  })
}
```

改后：
```ts
import { useHttpClient } from '@zplayer/shared/core'  // 加 useHttpClient（proxyUrl 不再用，UniHttpClient 内部 proxyUrl）
...
private async postRequest<T>(url: string, body: string, headers: Record<string, string>): Promise<T> {
  const res = await useHttpClient().request<T>({
    url,
    method: 'POST',
    data: body,
    headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
  })
  if (res.statusCode >= 200 && res.statusCode < 300) return res.data
  throw new Error(`HTTP ${res.statusCode}`)
}
```

> 关键：`useHttpClient().request()` 返回 `HttpResponse<T>`（data + statusCode），UniHttpClient 内部调 proxyUrl（H5 走 /__proxy/）。netease 不再显式 proxyUrl。保留 `encryptLinux/encryptWeApi/encryptEApi` 加密 + `buildHeaders`（X-Real-IP 伪装）逻辑不变。

- [ ] **Step 4a: 改造 kugou + kuwo（GET only → useHttpClient.get）**

`kugou.ts:44` + `kuwo.ts:41` 都是 `uni.request({ url: proxyUrl(url), method: 'GET', data: opts?.data, ... })`（GET only）。

改前模式（kugou/kuwo 通用）：
```ts
import { proxyUrl } from '@/api/http'
// ... 改 from '@zplayer/shared/core'
private getRequest<T>(url: string, opts?: { params?, headers? }): Promise<T> {
  return new Promise((resolve, reject) => {
    uni.request({
      url: proxyUrl(url),
      method: 'GET',
      data: opts?.data,
      header: opts?.headers,
      success: res => { if (res.statusCode >= 200 && res.statusCode < 300) resolve(res.data as T); else reject(new Error(`HTTP ${res.statusCode}`)) },
      fail: reject,
    })
  })
}
```

改后（kugou + kuwo 各 1 个 request 函数）：
```ts
import { useHttpClient } from '@zplayer/shared/core'  // 删 proxyUrl
// proxyUrl 删（UniHttpClient 内部处理）
private async getRequest<T>(url: string, opts?: { params?: Record<string, any>; headers?: Record<string, string> }): Promise<T> {
  return useHttpClient().get<T>(url, { params: opts?.params, headers: opts?.headers })
}
```

> kugou/kuwo 用 `useHttpClient().get`（params 自动拼 query string，UniHttpClient 内部 proxyUrl）。原始 request 的 `data: opts?.data` 在 GET 时是 query params，迁移到 `get` 的 `params`（语义对齐）。

- [ ] **Step 4b: 改造 qq（dynamic method → useHttpClient.request）**

`qq.ts:34` 是 `uni.request({ url: proxyUrl(url), method: (opts?.method || 'GET') as any, data: opts?.data, ... })`（method 可变，POST/GET 都有）。

改后：
```ts
import { useHttpClient } from '@zplayer/shared/core'
private async qqRequest<T>(url: string, opts: { method?: 'GET' | 'POST'; params?: Record<string, any>; data?: any; headers?: Record<string, string> }): Promise<T> {
  const res = await useHttpClient().request<T>({
    url,
    method: opts.method || 'GET',
    params: opts.params,   // GET query
    data: opts.data,        // POST body
    headers: opts.headers,
  })
  if (res.statusCode >= 200 && res.statusCode < 300) return res.data
  throw new Error(`HTTP ${res.statusCode}`)
}
```

> qq adapter 内部调 `qqRequest` 时按 method 传 `'GET'` / `'POST'`。`useHttpClient().request` 支持 `params`（GET query）+ `data`（POST body）+ method，UniHttpClient 内部按 method 路由。

- [ ] **Step 4c: 改造 netease 的 postRequest（POST only → useHttpClient.request）**

- [ ] **Step 5: 验证无残留 uni.request + proxyUrl 显式调用**

```bash
grep -rnE "uni\.request|proxyUrl\(" packages/shared/src/music/adapters/ && echo "⚠️ 有残留" || echo "✅ 无残留"
```

> `proxyUrl` 显式调用应 0（UniHttpClient 内部处理）。`uni.request` 应 0（全改 useHttpClient）。

- [ ] **Step 6: commit**

```bash
git add -A
git commit -m "refactor(monorepo): Phase 2a Task 5 搬 kugou/kuwo/qq/netease + netease-crypto（uni.request → useHttpClient）"
```

---

## Task 6: 搬 factory.ts + 改 import

**Files:**
- Move: `apps/mobile/src/adapters/music/factory.ts` → `packages/shared/src/music/adapters/factory.ts`
- Modify: factory import（已 Phase 1 Gap 22 改 lazy，搬后 import './xxx' 同目录不变）

- [ ] **Step 1: 搬 factory.ts**

```bash
git mv apps/mobile/src/adapters/music/factory.ts packages/shared/src/music/adapters/factory.ts
```

- [ ] **Step 2: 确认 import（相对 './xxx' 同目录，不变）**

```bash
grep -nE "^import" packages/shared/src/music/adapters/factory.ts
```

预期：`from './bilibili'` + `from './kugou'` 等（同目录搬，不变）+ `from './types'`。

> factory 已 lazy（Phase 1 Gap 22），搬后 lazy 逻辑不变。

- [ ] **Step 3: 确认 mobile adapters/music/ 已空（除可能残留）**

```bash
ls apps/mobile/src/adapters/music/ 2>/dev/null
```

预期：空（11 文件全搬走）或只剩 README/旧文件。删空目录：

```bash
rmdir apps/mobile/src/adapters/music/ 2>/dev/null || echo "目录非空，手动检查"
```

- [ ] **Step 4: commit**

```bash
git add -A
git commit -m "refactor(monorepo): Phase 2a Task 6 搬 music factory 到 shared/music/adapters"
```

---

## Task 7: 搬 5 music store + 1 composable（useMusicLyrics 纯函数进 shared；useMusic + useMusicBrowse 用 uni 留 mobile）

**Files:**
- Move: `apps/mobile/src/stores/{music,music-favorite,music-history,music-search-history,mini-player}.ts` → `packages/shared/src/music/stores/`
- Move: `apps/mobile/src/composables/useMusicLyrics.ts` → `packages/shared/src/music/composables/`
- **留 mobile（不搬）**: `apps/mobile/src/composables/{useMusic,useMusicBrowse}.ts`（用 `uni.showToast` + `uni.createInnerAudioContext`，搬 shared 后编译报 `Cannot find name 'uni'`）

- [ ] **Step 1: 搬 5 store**

```bash
for f in music music-favorite music-history music-search-history mini-player; do
  git mv apps/mobile/src/stores/$f.ts packages/shared/src/music/stores/$f.ts
done
```

- [ ] **Step 2: 搬 1 composable（useMusicLyrics 纯函数；useMusic + useMusicBrowse 留 mobile）**

```bash
git mv apps/mobile/src/composables/useMusicLyrics.ts packages/shared/src/music/composables/useMusicLyrics.ts
# useMusic + useMusicBrowse 留 mobile（用 uni.showToast / uni.createInnerAudioContext）
ls apps/mobile/src/composables/useMusic*  # 确认 useMusic.ts + useMusicBrowse.ts 仍在 mobile
```

- [ ] **Step 3: 改 store + useMusicLyrics 的 @/* import → @zplayer/shared/music**

```bash
find packages/shared/src/music/{stores,composables} -name "*.ts" -exec sed -i '' \
  -e "s|from '@/adapters/music/factory'|from '@zplayer/shared/music'|g" \
  -e "s|from '@/adapters/music/types'|from '@zplayer/shared/music'|g" \
  -e "s|from '@/stores/music'|from '@zplayer/shared/music'|g" \
  -e "s|from '@/stores/music-favorite'|from '@zplayer/shared/music'|g" \
  -e "s|from '@/stores/music-history'|from '@zplayer/shared/music'|g" \
  -e "s|from '@/stores/music-search-history'|from '@zplayer/shared/music'|g" \
  -e "s|from '@/stores/mini-player'|from '@zplayer/shared/music'|g" \
  -e "s|from '@/composables/useMusicLyrics'|from '@zplayer/shared/music'|g" \
  {} +
```

> useMusic + useMusicBrowse 留 mobile（Step 2 不删），不参与 import 改写。

- [ ] **Step 4: 确认 store/composable 不用 uni.*（grep）**

```bash
grep -rnE "\buni\." packages/shared/src/music/{stores,composables}/ | head -10
```

> 若 store/composable 用 `uni.getStorageSync`（持久化），通过 pinia-plugin-persistedstate 配 storage（main.ts），store 内不直接 uni。若 composable 用 `uni.showToast` 等，grep 确认是否需注入（desktop window.uni shim 已就绪，mobile 真 uni）。

- [ ] **Step 5: 验证无残留 @/* import**

```bash
grep -rnE "from '@/" packages/shared/src/music/ && echo "⚠️ 有残留" || echo "✅ 无残留"
```

- [ ] **Step 6: commit**

```bash
git add -A
git commit -m "refactor(monorepo): Phase 2a Task 7 搬 music 5 store + useMusicLyrics 到 shared/music"
```

---

## Task 8: shared/music/index.ts barrel

**Files:**
- Create: `packages/shared/src/music/index.ts`

- [ ] **Step 1: 创建 barrel（grep 各文件 export 确认无冲突）**

```bash
# 先 grep export 名确认无冲突
grep -rhE "^export (function|const|class|interface|type) " packages/shared/src/music/ | \
  sed -E 's/^export (function|const|class|interface|type) ([a-zA-Z_][a-zA-Z0-9_]*).*/\2/' | sort | uniq -d
```

预期：无输出（无重复 export 名）。

```ts
// packages/shared/src/music/index.ts
// music 模块 barrel: 11 adapter + 5 store + 1 composable(useMusicLyrics)。
// useMusic + useMusicBrowse 留 mobile（用 uni，Phase 2a 决策）。
// mobile/desktop 共享音乐业务（不含 music 页面 + 用 uni 的 composable）。
export * from './adapters/factory'
export * from './adapters/types'
export * from './stores/music'
export * from './stores/music-favorite'
export * from './stores/music-history'
export * from './stores/music-search-history'
export * from './stores/mini-player'
export * from './composables/useMusicLyrics'
```

> 不 export 各 adapter class（factory 内部 new，调用方用 getMusicAdapter）。若某 adapter 需直接 export（如 bilibili 类型），加 `export * from './adapters/bilibili'`。

- [ ] **Step 2: commit**

```bash
git add -A
git commit -m "refactor(monorepo): Phase 2a Task 8 shared/music/index.ts barrel"
```

---

## Task 9: mobile 改 import + 删 wbi-sign shim

**Files:**
- Modify: `apps/mobile/src/**`（@/adapters/music/* + @/stores/music* + @/composables/useMusic* → @zplayer/shared/music）
- Delete: `apps/mobile/src/utils/wbi-sign.ts`（Phase 1 shim，Phase 2a 后无人用）

- [ ] **Step 1: sed 改 mobile 全局 import**

```bash
cd apps/mobile
find src -type f \( -name "*.ts" -o -name "*.vue" \) | xargs sed -i '' -E \
  -e "s#from '@/adapters/music/factory'#from '@zplayer/shared/music'#g" \
  -e "s#from '@/adapters/music/types'#from '@zplayer/shared/music'#g" \
  -e "s#from '@/stores/music'#from '@zplayer/shared/music'#g" \
  -e "s#from '@/stores/music-favorite'#from '@zplayer/shared/music'#g" \
  -e "s#from '@/stores/music-history'#from '@zplayer/shared/music'#g" \
  -e "s#from '@/stores/music-search-history'#from '@zplayer/shared/music'#g" \
  -e "s#from '@/stores/mini-player'#from '@zplayer/shared/music'#g" \
  -e "s#from '@/composables/useMusic'#from '@zplayer/shared/music'#g" \
  -e "s#from '@/composables/useMusicBrowse'#from '@zplayer/shared/music'#g" \
  -e "s#from '@/composables/useMusicLyrics'#from '@zplayer/shared/music'#g"
```

- [ ] **Step 2: 验证无残留 music @/* import**

```bash
grep -rlnE "from '@/adapters/music/|from '@/stores/(music|mini-player)|from '@/composables/useMusic" src && echo "⚠️ 有残留" || echo "✅ 无残留"
```

- [ ] **Step 3: 检查 auto-import 依赖（music factory lazy，调用方显式 import）**

```bash
# useMusic/useMusicBrowse/getMusicAdapter 等使用方是否都有显式 import
for sym in useMusic useMusicBrowse useMusicLyrics getMusicAdapter getAllMusicPlatforms; do
  grep -rln "$sym" src --include="*.vue" --include="*.ts" | while read f; do
    grep -q "import.*\b$sym\b" "$f" || echo "⚠️ $sym 使用但无 import: $f"
  done
done
```

> mobile vite.config auto-import dirs 含 src/composables（但 useMusic 等已搬 shared，不在 mobile src/composables）。auto-import 不自动注入 shared/music。调用方需显式 import（Step 1 sed 覆盖显式 import，auto-import 依赖需手动补）。

- [ ] **Step 4: 确认 wbi-sign shim 无人用 + 删**

```bash
cd /Users/songyu/wlsk/zplayer
grep -rln "@/utils/wbi-sign" apps/mobile/src && echo "⚠️ 还有人用 shim，不删" || echo "✅ shim 无人用，可删"
git rm apps/mobile/src/utils/wbi-sign.ts
```

> video bilibili（shared/video）+ music bilibili（shared/music）都用 shared/core 的 wbi-sign。mobile 无 @/utils/wbi-sign 引用 → shim 删。

- [ ] **Step 5: commit**

```bash
git add -A
git commit -m "refactor(monorepo): Phase 2a Task 9 mobile 改 import @zplayer/shared/music + 删 wbi-sign shim"
```

---

## Task 10: 验证 + commit

**Files:**
- Verify: `packages/shared/`（build:shared）+ `apps/mobile/`（dev:h5 音乐功能）

- [ ] **Step 1: pnpm install + build:shared 验证**

```bash
pnpm install
pnpm build:shared
```

**预期**：build 成功，`packages/shared/dist/music/` 产出。关键验证：
- music adapter 的 useHttpClient 解析（shared/core）
- netease-crypto 加密逻辑编译
- store persist（pinia-plugin-persistedstate augmentation，Phase 1 Gap 15 已处理）
- barrel export 无冲突

- [ ] **Step 2: pnpm dev:h5 验证 mobile 音乐功能**

```bash
pnpm dev:h5
```

**关键验证**（mobile 音乐功能零回归）：
- 音乐主页 3 tab（推荐歌单 / 榜单 / 歌手）—— netease getHotPlaylists + kuwo getHotArtists/getArtistHotSongs
- 跨 7 源搜索（music search 页）—— useMusic().crossSourceSearch
- 音乐播放器（music-player）—— getStreamUrl + 歌词
- 收藏（music-mine）—— music-favorite store
- 历史（music-collection / music-history）—— music-history store
- mini-player —— mini-player store

- [ ] **Step 3: 确认无 PlatformHttp 未注入（Phase 1 Gap 22 教训，factory lazy）**

dev:h5 启动 + 进音乐 tab，控制台无 `PlatformHttp 未注入`（factory lazy registerAll 在 setPlatformHttp 后）。

- [ ] **Step 4: commit（若 Step 1-2 改了什么，否则 Task 9 已 commit）**

```bash
git status  # 应 clean（Task 1-9 已 commit）
```

---

## Self-Review（plan 写完后自查）

**Spec 覆盖检查**（spec §8.1 + 8.2 + Phase 2.1/2.2）：
- §8.1 adapter 进 shared（migu/qianqian/kugou/qq/kuwo/netease/bilibili + base + factory + netease-crypto）→ Task 2-6 ✓
- §8.1 stores（music/music-favorite/music-history/music-search-history/mini-player）→ Task 7 ✓
- §8.1 composables（useMusic/useMusicBrowse/useMusicLyrics）→ Task 7 ✓
- §8.1 自定义 request → useHttpClient（保留加密）→ Task 5 ✓
- §8.2 mobile 改 import + 验证 → Task 9-10 ✓
- Phase 2.1 build:shared 通过 → Task 10 Step 1 ✓
- Phase 2.2 mobile 音乐功能验证 → Task 10 Step 2 ✓

**待 plan 执行时确认的细节**（非 placeholder，是执行时对照现状的灵活点）：
- Task 5 Step 4：kugou/kuwo/qq 各自 request 函数签名（GET/POST + params/data）—— 执行时 grep `uni.request` 看每个 adapter 的 request，按 netease 模式改
- Task 8 Step 1：barrel export 列表（各文件实际 export）—— 执行时 grep 确认
- Task 9 Step 3：auto-import 依赖（useMusic 等无显式 import 的使用）—— 执行时 grep 确认

**Phase 1 经验预判的潜在 gap**（执行时注意）：
- BSD sed ERE（Phase 1 Gap 14）：本 plan sed 用 `-E` + `(a|b)` + `#` 分隔符
- pinia 3 exports（Phase 1 Gap 21）：music store 用 pinia，已有 patch，不受影响
- factory 加载顺序（Phase 1 Gap 22）：music factory 已 lazy（Phase 1 改），搬后保持 lazy
- store persist augmentation（Phase 1 Gap 15）：music store 用 persist，shared/global.d.ts 已 import pinia-plugin-persistedstate
- vite externalize（Phase 1 Gap 8）：music 由应用代码 import @zplayer/shared/music（不走 vite.config），不受影响

---

## Phase 2a 验收

- [ ] `pnpm build:shared` 通过（music 模块编译）
- [ ] `pnpm dev:h5` mobile 音乐功能零回归（3 tab / 搜索 / 播放器 / 收藏 / 历史）
- [ ] 无 `PlatformHttp 未注入`（factory lazy）
- [ ] `apps/mobile/src/adapters/music/` 已删（11 文件全搬）
- [ ] `apps/mobile/src/utils/wbi-sign.ts` shim 已删
- [ ] mobile `@/adapters/music` + `@/stores/music*` + `@/composables/useMusic*` 全改 `@zplayer/shared/music`

**Phase 2a 完成后**：mobile 音乐业务在 shared/music（一份），desktop 待 Phase 2b 建 view 复用。
