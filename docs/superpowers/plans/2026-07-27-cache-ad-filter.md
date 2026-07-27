# 缓存广告过滤 spec + plan

**日期**:2026-07-27
**状态**:Draft(待实现)
**关联**:`src/composables/useVideoCache.ts::fetchMediaPlaylist` / `src/utils/m3u8-ad-strip/`
**依赖**:无(独立于"恢复下载"功能)

---

## 1. Goal

缓存视频时过滤广告段(只对 feifei/ffzy 系 CDN),节省磁盘空间 + 让离线播放无广告。

## 2. Background(为什么需要)

### 现状
`downloadM3U8`(useVideoCache.ts:214)入队所有段:
```ts
const todo = parsed.segments.filter(seg => !skipSet.has(seg.index))  // 只过滤"已下段"(续下)
```
**广告段也被下载**(stripM3u8Ads 函数存在但 downloadM3U8 没用)。

### 离线播放也不过滤
`cachedPlayer.resolve()` 返回本地 `file://` URL。player 的 pLoader 虽注入了 `buildPLoaderString`,但 `stripM3u8Ads` 第一行:
```ts
if (!isAdCdn(hostname)) return lines.map(rewriteUri).join('\n')
```
本地 `file://` 的 hostname 是空 → `isAdCdn` 返回 false → **pLoader 走透传,不过滤广告**。

### 影响
- 磁盘浪费:每集 ~5 段广告 × ~3.3s ≈ 20s 视频额外占用
- UX 差:离线看缓存会看到广告(在线播放有 pLoader 过滤,缓存没有)

## 3. 方案

**复用 `stripM3u8Ads`**(已验证可靠,memory `project-m3u8-adstrip-duration-pattern`),在 `fetchMediaPlaylist` 抓到 leaf(media playlist)文本后过滤,再 parse:

```
fetchMediaPlaylist(playUrl)
  ├─ text = fetchPlayText(playUrl)
  ├─ parsed = parseM3U8(text, playUrl)
  ├─ if parsed.isMaster → 递归 fetchMediaPlaylist(variant.uri)  // master 无 EXTINF,不过滤
  └─ else (leaf):
       filteredText = filterAdsFromM3u8(text, playUrl)  // 新增:ad-CDN 才过滤
       parsed = parseM3U8(filteredText, playUrl)        // 重新 parse
```

后续 `downloadM3U8` 逻辑不变(入队、rewriteM3U8、_meta.json 都基于过滤后 parsed)—— 自动跳过广告段。

## 4. 关键决策

**决策 A:抽出 `filterAdsFromM3u8(text, playUrl)` 纯函数**
- 封装 `extractHostname(playUrl)` + `isAdCdn` + `stripM3u8Ads`
- 放 `src/utils/cache-video/ad-filter.ts`(单一职责,易测)
- 比 inline 在 fetchMediaPlaylist 里更清晰 + 可测

**决策 B:rewriteUri 用 identity(`(line) => line`)**
- 缓存下载用原 URI(段直连源站),不 proxy、不解析相对路径
- parseM3U8 后续会用 baseUrl(playUrl)解析相对路径,所以 stripM3u8Ads 阶段保持原样

**决策 C:extractHostname 用正则,不用 `new URL`**
- APP 老 webview 可能缺 `URL` 全局(m3u8-ad-strip/index.ts:157 注释提到)
- 正则 `/^https?:\/\/([^/]+)/` 安全 + 足够

**决策 D:只在 leaf 过滤,master 不过滤**
- master playlist 无 EXTINF(只有 variant 引用),广告过滤逻辑不适用
- fetchMediaPlaylist 递归到 leaf 才过滤

## 5. 实现 Task

### Task 1: `ad-filter.ts` helper + 单测(TDD)

**Files:**
- Create: `src/utils/cache-video/ad-filter.ts`
- Test: `src/utils/cache-video/__tests__/ad-filter.test.ts`
- Modify: `src/utils/cache-video/index.ts`(barrel export)

#### Step 1: 写失败测试

`src/utils/cache-video/__tests__/ad-filter.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { filterAdsFromM3u8 } from '../ad-filter'

// 构造含广告的 m3u8(模拟 ffzy 时长模式 4.87/3.33/6.37/1.73/3.33)
const ffzyUrl = 'https://cdn.ffzy-online2.com/movie/playlist.m3u8'
const normalUrl = 'https://cdn.example.com/movie/playlist.m3u8'

function makeM3u8(durations: number[]): string {
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:10', '#EXT-X-MEDIA-SEQUENCE:0']
  durations.forEach((d, i) => {
    lines.push(`#EXTINF:${d},`)
    lines.push(`https://cdn.ffzy-online2.com/seg/${String(i).padStart(5, '0')}.ts`)
  })
  lines.push('#EXT-X-ENDLIST')
  return lines.join('\n')
}

describe('cache-video/ad-filter filterAdsFromM3u8', () => {
  it('ffzy 源 + 含广告段(时长模式匹配)→ 移除广告段', () => {
    // 前 5 段是广告(4.87/3.33/6.37/1.73/3.33),后 3 段正常
    const text = makeM3u8([4.87, 3.33, 6.37, 1.73, 3.33, 10.0, 8.5, 9.2])
    const filtered = filterAdsFromM3u8(text, ffzyUrl)
    const extinfCount = (filtered.match(/#EXTINF:/g) || []).length
    expect(extinfCount).toBe(3)  // 8 段 - 5 广告 = 3
  })

  it('ffzy 源 + 不含广告段(时长不匹配)→ 原样返回', () => {
    const text = makeM3u8([10.0, 8.5, 9.2, 7.0, 6.5])
    const filtered = filterAdsFromM3u8(text, ffzyUrl)
    const extinfCount = (filtered.match(/#EXTINF:/g) || []).length
    expect(extinfCount).toBe(5)  // 不变
  })

  it('非 ad-CDN(非 ffzy/feifei)→ 不过滤(原样返回)', () => {
    const text = makeM3u8([4.87, 3.33, 6.37, 1.73, 3.33, 10.0])  // 即使匹配广告模式
    const filtered = filterAdsFromM3u8(text, normalUrl)
    expect(filtered).toBe(text)  // 完全不变
  })

  it('无效 URL(提取 hostname 失败)→ 不过滤(安全降级)', () => {
    const text = makeM3u8([4.87, 3.33, 6.37, 1.73, 3.33])
    const filtered = filterAdsFromM3u8(text, 'not-a-url')
    expect(filtered).toBe(text)
  })
})
```

#### Step 2: 跑测试确认失败
```bash
pnpm exec vitest run src/utils/cache-video/__tests__/ad-filter.test.ts
```
Expected: FAIL —— `Cannot find module '../ad-filter'`

#### Step 3: 写实现

`src/utils/cache-video/ad-filter.ts`:

```ts
/**
 * 缓存下载用的广告过滤:对 m3u8 文本应用 stripM3u8Ads(仅 ad-CDN 生效)。
 *
 * 下载场景的 rewriteUri 是 identity(段 URI 原样保留,parseM3U8 后续用 baseUrl 解析相对路径)。
 * 详见 docs/superpowers/plans/2026-07-27-cache-ad-filter.md。
 */
import { stripM3u8Ads } from '@/utils/m3u8-ad-strip'

/** 从 URL 提取 hostname。用正则避免 APP 老 webview 缺 URL 全局。失败返回空串。 */
function extractHostname(url: string): string {
  const m = url.match(/^https?:\/\/([^/]+)/)
  return m ? m[1] : ''
}

/**
 * 过滤 m3u8 文本里的广告段(feifei/ffzy 系 CDN 才过滤,其它源原样返回)。
 * - 非 ad-CDN / hostname 提取失败 → 原样返回(安全降级,不影响下载)
 * - ad-CDN → stripM3u8Ads 移除时长模式匹配的广告段
 */
export function filterAdsFromM3u8(text: string, playUrl: string): string {
  const hostname = extractHostname(playUrl)
  if (!hostname) return text
  return stripM3u8Ads(text, {
    baseUrl: playUrl,
    hostname,
    rewriteUri: (line: string) => line,  // 下载用原 URI,不重写(parseM3U8 后续解析相对路径)
    logTag: 'cache ad-strip',
  })
}
```

#### Step 4: barrel export
`src/utils/cache-video/index.ts` 加:
```ts
export * from './ad-filter'
```

#### Step 5: 跑测试确认通过
```bash
pnpm exec vitest run src/utils/cache-video/__tests__/ad-filter.test.ts
```
Expected: PASS (4 tests)

#### Step 6: SKIP COMMIT(用户偏好)

---

### Task 2: fetchMediaPlaylist 集成 filterAdsFromM3u8

**Files:**
- Modify: `src/composables/useVideoCache.ts`(fetchMediaPlaylist + import)

#### Step 1: 加 import

useVideoCache.ts 的 `@/utils/cache-video` import 块加 `filterAdsFromM3u8`:
```ts
import {
  // ... existing ...
  filterAdsFromM3u8,
} from '@/utils/cache-video'
```

#### Step 2: 改 fetchMediaPlaylist(leaf 过滤广告)

当前 `fetchMediaPlaylist`(useVideoCache.ts:~489-520):
```ts
async function fetchMediaPlaylist(playUrl: string, depth = 0): Promise<ParsedM3U8> {
  const text = await fetchPlayText(playUrl)
  let parsed = parseM3U8(text, playUrl)

  if (parsed.isMaster) {
    if (depth >= MASTER_RESOLVE_MAX_DEPTH) throw new Error('主播放列表嵌套过深,疑似死循环')
    if (parsed.variants.length === 0) throw new Error('主播放列表无变体')
    const variants = [...parsed.variants]
    const best = variants.sort((a, b) => (b.bandwidth ?? -1) - (a.bandwidth ?? -1))[0]
    parsed = await fetchMediaPlaylist(best.uri, depth + 1)
  }

  if (!parsed.isVOD) throw new Error('直播流不支持缓存')
  return parsed
}
```

**改为**(leaf 过滤广告):
```ts
async function fetchMediaPlaylist(playUrl: string, depth = 0): Promise<ParsedM3U8> {
  let text = await fetchPlayText(playUrl)
  let parsed = parseM3U8(text, playUrl)

  if (parsed.isMaster) {
    if (depth >= MASTER_RESOLVE_MAX_DEPTH) throw new Error('主播放列表嵌套过深,疑似死循环')
    if (parsed.variants.length === 0) throw new Error('主播放列表无变体')
    const variants = [...parsed.variants]
    const best = variants.sort((a, b) => (b.bandwidth ?? -1) - (a.bandwidth ?? -1))[0]
    parsed = await fetchMediaPlaylist(best.uri, depth + 1)
  }
  else {
    // leaf(media playlist):过滤广告段(feifei/ffzy)。非 ad-CDN 原样返回。
    const filteredText = filterAdsFromM3u8(text, playUrl)
    if (filteredText !== text) {
      const before = (text.match(/#EXTINF:/g) || []).length
      const after = (filteredText.match(/#EXTINF:/g) || []).length
      console.log(`[cache-dl] 广告过滤: ${before} → ${after} 段(移除 ${before - after} 广告)`)
      text = filteredText
      parsed = parseM3U8(filteredText, playUrl)
    }
  }

  if (!parsed.isVOD) throw new Error('直播流不支持缓存')
  return parsed
}
```

**关键变化**:
- master 分支不变(递归)
- 新增 `else`(leaf):调 filterAdsFromM3u8,如果文本变了(过滤生效),重新 parse
- log 显示过滤前后段数

#### Step 3: 跑测试确认无回归
```bash
pnpm exec vitest run src/utils/cache-video/__tests__/
```
Expected: PASS(ad-filter 4 + 既有 67 = 71 全过)

#### Step 4: SKIP COMMIT

---

## 6. 测试策略

| 测试 | 覆盖 |
|---|---|
| ad-filter.test.ts 4 case | ffzy+广告 / ffzy+无广告 / 非 ad-CDN / 无效 URL |
| 既有 67 测试 | 无回归(fetchMediaPlaylist 改动不影响 paths/reconcile/persist 等) |
| 真机验证 | 缓存一部 ffzy 剧 → 看 log `广告过滤: N → M 段` → 播放缓存无广告 |

## 7. 风险与缓解

| 风险 | 缓解 |
|---|---|
| 老缓存(未过滤)续下时段数不一致 | downloadM3U8:178-186 已有"段 URI 变化 → 全删重下"逻辑,自动处理 |
| AD_PATTERN 漂移(源站改广告模式) | 跟播放过滤共用 AD_PATTERN,双端一起失效(已有排查经验) |
| 非 ad-CDN 源误过滤 | stripM3u8Ads 内部 isAdCdn 守护,非 ad-CDN 原样返回 |
| extractHostname 在 weird URL 失败 | 返回空串 → filterAdsFromM3u8 原样返回(安全降级) |
| master playlist 误过滤 | master 分支不过滤(只 leaf 过滤) |

## 8. 改动文件清单

| 文件 | 改动 | 行数 |
|---|---|---|
| `src/utils/cache-video/ad-filter.ts` | 新文件:filterAdsFromM3u8 + extractHostname | ~25 |
| `src/utils/cache-video/__tests__/ad-filter.test.ts` | 新文件:4 测试 | ~45 |
| `src/utils/cache-video/index.ts` | barrel export ad-filter | +1 |
| `src/composables/useVideoCache.ts` | import + fetchMediaPlaylist leaf 过滤 | ~15 |

**总改动 ~85 行(含测试)**。无新依赖,复用成熟 stripM3u8Ads。

## 9. 真机验证清单

1. HBuilderX 打包 APK
2. 找一个 ffzy 源的剧(如 ffzy-plays.com / ffzy-online2.com)
3. 缓存一集,看 log:
   - `[cache-dl] 广告过滤: N → M 段(移除 K 广告)` ← 看到 K > 0 说明过滤生效
   - 如果 K = 0 + warn `0 segments matched AD_PATTERN` → AD_PATTERN 漂移,需更新
4. 播放缓存视频:确认无广告(对比在线播放的广告位置)
5. 对比缓存空间:过滤后节省 ~K 段(K 个 .ts 文件)
6. 非 ffzy 源(如其它 CMS):缓存不应触发过滤(log 无"广告过滤"行)

## 10. 后续可选优化(不在本次 scope)

- **AD_PATTERN 配置化**:把 `[4.87, 3.33, 6.37, 1.73, 3.33]` 移到配置文件,源站变广告模式时热更新(不重新打包)
- **多广告模式支持**:目前只匹配一组时长模式,未来支持多组(不同源/不同剧)
- **过滤统计**:在缓存列表显示"已过滤 N 个广告"badge
