# 播放器 m3u8 广告过滤双端统一方案 (Spec)

> 状态：设计待 review · 2026-07-22
> 关联代码：`src/pages-sub/player/index.vue`、`src/utils/m3u8-ad-strip/`、`src/uni_modules/yingbing-video/`

## 1. 背景与目标

当前 H5 与 APP 的 m3u8 广告过滤用的是**两套完全不同的机制**，算法相同但调用方式不同，且 APP 端把算法手抄了一份内联进 pLoader 字符串。这带来三个问题：

- **竞态风险**：H5 的 prep 模式（主动 fetch + Blob）在快速切集时串台 / Blob 泄漏（见 P0-#1）
- **算法漂移**：`APP_PLOADER_STRING` 是 `utils/m3u8-ad-strip/index.ts` 的手抄副本，改一处忘改另一处就会静默失效
- **代码膨胀**：H5 prep 相关代码 ~120 行（`stripMasterPlaylistH5` + Blob 管理 + 递归 variant），维护负担重

**目标**：双端统一走 pLoader intercept 模式，单一算法真相源，prepareSrc 退化为极简透传。

## 2. 现状：双端差异

| 维度 | H5（当前） | APP（当前） |
|---|---|---|
| 过滤模式 | **prep**：player page 主动 fetch master + 递归 variant → strip → Blob URL 喂 yb-video | **intercept**：pLoader 字符串注入 hls.js，请求时即时 strip |
| 算法来源 | `import { stripM3u8Ads } from '@/utils/m3u8-ad-strip'` | 手抄副本内联进 `APP_PLOADER_STRING` |
| variant 递归 | `stripMasterPlaylistH5` 手动并发抓每个 variant | hls.js 自己请求 variant，每次过 pLoader |
| 竞态风险 | 有（async prep + Blob 生命周期） | 无（loader 生命周期由 hls.js 管）|
| Blob URL 管理 | `currentBlobUrl` / `variantBlobUrls` / `revokeAllBlobs` | 无 |
| segment 走代理 | prep 时 `defaultRewriteUri` 包 `/__proxy/` 写进 Blob | webview 无 CORS，segment 直连 CDN |

## 3. 关键发现：双端 parseHlsConfig 完全一致

yb-video 双端外壳都支持把 `hlsConfig.pLoader`（字符串）eval 成 class：

- **renderjs（APP）**：`components/modules/video.vue:425-435`
  ```js
  parseHlsConfig (config = {}) {
    Object.keys(config).forEach(key => {
      if ( ['pLoader', 'fLoader'].includes(key) ) {
        config[key] = (new Function(`return ${config[key]}`))();
      }
    })
    return config
  }
  ```
- **iframe（H5）**：`static/html/video.html:243-253` —— **逐字相同**

**结论**：H5 完全可以抛弃 prep、改用和 APP 一样的 pLoader intercept。统一在协议层面成立。

## 4. 统一设计

### 4.1 核心思路

两端都用 pLoader intercept，差异仅在一个 `proxyPrefix` 参数：

- **APP**：`proxyPrefix = ''`（webview 无 CORS，URL 原样）
- **H5**：`proxyPrefix = '/__proxy/'`（iframe 必须走 vite proxy 绕 CORS）

### 4.2 新增 `buildPLoaderString(proxyPrefix)`

新文件：`src/utils/m3u8-ad-strip/ploader-string.ts`

导出一个纯函数，返回 pLoader 字符串。基于现有 `APP_PLOADER_STRING` 改造，改动点：

```ts
export function buildPLoaderString(proxyPrefix: string): string {
  return `(function () {
  var PROXY_PREFIX = ${JSON.stringify(proxyPrefix)};

  // ---- 内联工具（与 ./index.ts 算法一致，单测保证不漂移）----
  function extractHostname(url) { /* 同现有 */ }
  function isAdCdn(hostname) { return /feifei|ffzy/.test(hostname) }

  // 还原 /__proxy/<encoded> → 真实 URL；APP 端 PROXY_PREFIX='' 直接原样返回
  function realUrlOf(url) {
    if (!PROXY_PREFIX) return url
    if (url.indexOf(PROXY_PREFIX) === 0) {
      try { return decodeURIComponent(url.slice(PROXY_PREFIX.length)) } catch (e) { return url }
    }
    return url
  }
  // 真实 URL → proxy URL；APP 端原样返回
  function proxyWrap(url) {
    return PROXY_PREFIX ? PROXY_PREFIX + encodeURIComponent(url) : url
  }

  function resolveRelativeUrl(ref, baseUrl) { /* 同现有 */ }
  function defaultRewriteUri(line, baseUrl) {
    var t = (line || '').trim()
    if (!t || t.charAt(0) === '#') return line
    return proxyWrap(resolveRelativeUrl(t, baseUrl))   // ← 唯一改动：加 proxyWrap
  }
  function stripM3u8Ads(text, opts) { /* 同现有 */ }

  // ---- loader class ----
  var DefaultLoader = (typeof Hls !== 'undefined' && Hls.DefaultConfig && Hls.DefaultConfig.loader)
    || (typeof window !== 'undefined' && window.Hls && window.Hls.DefaultConfig && window.Hls.DefaultConfig.loader)
  return class {
    constructor(config) { this._xhr = null; this._cfg = config }
    load(context, config, callbacks) {
      if (context.responseType === 'arraybuffer') {
        console.log('[pLoader] non-playlist passthrough:', context.url)
        if (DefaultLoader) { new DefaultLoader(this._cfg || config).load(context, config, callbacks); return }
        callbacks.onError({ code: 0, text: 'pLoader: no default loader' }, {}, context); return
      }
      console.log('[pLoader] load playlist:', context.url)
      var realUrl = realUrlOf(context.url)           // ← 还原真实 URL（判 ad-CDN + 做 baseUrl）
      var hostname = extractHostname(realUrl)
      var xhr = new XMLHttpRequest(); this._xhr = xhr
      try { xhr.open('GET', context.url, true); xhr.responseType = '' }   // ← fetch 用 context.url（两端通用）
      catch (e) { callbacks.onError({ code: 0, text: 'xhr.open failed' }, {}, context); return }
      xhr.onload = function () {
        if (xhr.readyState !== 4) return
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            var stripped = stripM3u8Ads(xhr.responseText, {
              baseUrl: realUrl,                      // ← 真实 URL 做 base
              hostname: hostname,
              rewriteUri: function (l) { return defaultRewriteUri(l, realUrl) },
              logTag: 'pLoader',
            })
            callbacks.onSuccess({ url: context.url, data: stripped }, {}, context)
          } catch (e) { callbacks.onError({ code: 0, text: 'parse err' }, {}, context) }
        } else { callbacks.onError({ code: xhr.status || 0, text: 'HTTP ' + xhr.status }, {}, context) }
      }
      xhr.onerror = function () { callbacks.onError({ code: 0, text: 'xhr network error' }, {}, context) }
      xhr.ontimeout = function () { callbacks.onError({ code: 0, text: 'xhr timeout' }, {}, context) }
      try { xhr.send() } catch (e) { callbacks.onError({ code: 0, text: 'xhr.send failed' }, {}, context) }
    }
    abort() { if (this._xhr) { try { this._xhr.abort() } catch (e) {} this._xhr = null } }
    destroy() { this.abort() }
  }
})()`
}
```

**vs 现有 `APP_PLOADER_STRING` 的改动汇总**（便于 review）：

| 改动 | 原因 |
|---|---|
| 加 `PROXY_PREFIX` / `realUrlOf` / `proxyWrap` | 参数化双端 proxy 差异 |
| `defaultRewriteUri` 输出加 `proxyWrap` | H5 variant/segment URL 走代理；APP `proxyPrefix=''` 无影响 |
| `load` 里 `realUrl = realUrlOf(context.url)` | H5 context.url 是 `/__proxy/encoded`，需还原真实 URL 判 ad-CDN + 做 baseUrl；APP 无害 |
| `fetch(context.url)` 保持不变 | 两端通用：APP 是真实 URL 直连，H5 是 `/__proxy/encoded` 走 vite proxy |
| logTag 从 `'app-pLoader'` 改 `'pLoader'` | 双端共用，去掉 app 前缀 |

### 4.3 `prepareSrc` 退化为极简透传

```ts
async function prepareSrc(originalUrl: string) {
  // playUrl 联动：ad-CDN 由 pLoader 即时处理，非 ad-CDN 直接透传。
  // 不再做 fetch / strip / Blob —— 全部交给 yb-video 内的 hls.js + pLoader。
  preparedSrc.value = originalUrl || ''
}
```

**竞态条件天然消失**（P0-#1 解决）：不再有 async fetch + Blob 生命周期，`preparedSrc` 只是同步赋值。

### 4.4 `hlsConfig` 双端统一

```ts
import { buildPLoaderString } from '@/utils/m3u8-ad-strip/ploader-string'

const hlsConfig = computed(() => {
  // #ifdef H5
  return { pLoader: buildPLoaderString('/__proxy/') }
  // #endif
  // #ifdef APP-VUE
  return { pLoader: buildPLoaderString('') }
  // #endif
})
```

## 5. 平台差异处理：URL 流转

以 H5 feifei master 为例，统一后完整流转：

```
prepareSrc 设 preparedSrc = '/__proxy/<encoded master>'
  ↓ yb-video src → hls.js src
hls.js 请求 master → pLoader.load(context.url='/__proxy/<encoded master>')
  ├─ realUrlOf → 真实 master URL（判 ad-CDN ✓、做 baseUrl）
  ├─ fetch(context.url) → vite proxy → 上游 master 文本
  ├─ stripM3u8Ads(rewriteUri=defaultRewriteUri)
  │   └─ variant 行 → resolveRelativeUrl(variant, realMaster) → proxyWrap → '/__proxy/<encoded variant>'
  └─ onSuccess(改写后的 master 文本)
  ↓ hls.js 解析 master，发现 variant URL = '/__proxy/<encoded variant>'
hls.js 请求 variant → pLoader.load(context.url='/__proxy/<encoded variant>')
  ├─ realUrlOf → 真实 variant URL
  ├─ fetch(context.url) → vite proxy → 上游 variant 文本
  ├─ stripM3u8Ads → 段广告被剥；segment 行 → proxyWrap → '/__proxy/<encoded .ts>'
  └─ onSuccess(改写后的 variant 文本)
  ↓ hls.js 解析 variant，发现 segment URL = '/__proxy/<encoded .ts>'
hls.js 请求 segment → responseType='arraybuffer' → pLoader passthrough → default loader
  └─ default loader fetch('/__proxy/<encoded .ts>') → vite proxy → 上游 .ts
```

APP 流转相同，但 `proxyPrefix=''` 所以所有 URL 都是真实 URL，webview 直连 CDN。

**关键不变量**：
- `fetch` 永远用 `context.url`（两端通用）
- `hostname` / `baseUrl` 永远用 `realUrlOf(context.url)`（真实 URL）
- `defaultRewriteUri` 输出永远 `proxyWrap(absoluteUrl)`

## 6. 改动清单

### 新增
- `src/utils/m3u8-ad-strip/ploader-string.ts` — `buildPLoaderString(proxyPrefix)`
- `scripts/verify-ploader-parity.mjs` — 算法一致性校验脚本（见 §8）

### 修改
- `src/pages-sub/player/index.vue`
  - `hlsConfig` computed：双端统一用 `buildPLoaderString`（替换现有 `APP_PLOADER_STRING` 引用）
  - `prepareSrc`：退化为极简透传（替换现有 ~95 行 prep 逻辑）
  - 删除 `watch(playUrl)` 里的 async 竞态路径（prepareSrc 同步化后，watch 仍保留但无竞态）

### 删除（整块移除）
| 代码 | 行号（当前）| 说明 |
|---|---|---|
| `ensureM3u8ToolsShared` | 153-165, 206 | pLoader 字符串自包含，不再需要 window 共享 |
| `APP_PLOADER_STRING` | 242-466 | 移到 `ploader-string.ts`，由 `buildPLoaderString` 生成 |
| `revokeAllBlobs` | 482-491 | 不再用 Blob URL |
| `stripMasterPlaylistH5` | 501-561 | variant 递归交给 hls.js + pLoader |
| `currentBlobUrl` / `variantBlobUrls` | 201-202 | Blob 状态 |
| `extractHostname`（player page 那份）| 681-690 | ploader-string 里有自己的 |
| `prepareSrc` 的 H5 prep 分支 | 621-655 | fetch + strip + Blob 整段 |
| `prepareSrc` 的 APP pass-through 分支 | 666-669 | 与 H5 统一，不再分平台 |
| `onUnmounted` 里 `revokeAllBlobs()` 调用 | 718 | 函数已删 |

预计净减 ~150 行。

## 7. 实现任务分解

1. **新建 `ploader-string.ts`**：从现有 `APP_PLOADER_STRING` 抽取，按 §4.2 改造（加 PROXY_PREFIX 三件套 + defaultRewriteUri proxyWrap + realUrlOf）
2. **新建 `verify-ploader-parity.mjs`**：对一批样本 m3u8，断言 `utils.stripM3u8Ads` 与 `eval(buildPLoaderString('')).stripM3u8Ads` 输出一致（见 §8）
3. **改 `index.vue` hlsConfig**：双端统一用 `buildPLoaderString`
4. **改 `index.vue` prepareSrc**：退化为 §4.3 极简版
5. **删 §6 删除清单里的代码**
6. **H5 浏览器验证**（见 §9 checklist）
7. **APP 真机验证**（见 §9 checklist）
8. 验证通过后，再做 P0-#2（loading 兜底）/ P0-#3（unmute timer）/ P0-#4（合并 onUnmounted）

## 8. 算法一致性校验（替代单测）

项目暂未配 vitest（见 CLAUDE.md）。写零依赖 node 脚本 `scripts/verify-ploader-parity.mjs`：

```js
// 伪代码
import { stripM3u8Ads } from '../src/utils/m3u8-ad-strip/index.ts'  // 经 tsx/esbuild 跑
import { buildPLoaderString } from '../src/utils/m3u8-ad-strip/ploader-string.ts'

const samples = [/* 一批 feifei/ffzy master + variant + 非 ad-CDN 样本 */]
const ploaderModule = new Function('return ' + buildPLoaderString(''))  // eval 出 IIFE
// 注意：IIFE 返回的是 class，不是带 stripM3u8Ads 的对象。
// 方案：buildPLoaderString 额外导出一个 buildPLoaderInternals(proxyPrefix) 返回 { stripM3u8Ads, ... } 供校验
// 或：校验脚本只验最终行为——用 jsdom 模拟 hls.js loader 调用，比对 onSuccess 的 data

for (const s of samples) {
  const a = stripM3u8Ads(s.text, { /* utils 调用 */ })
  const b = ploaderInternals.stripM3u8Ads(s.text, { /* ploader 调用 */ })
  assert(a === b, `drift on sample ${s.name}`)
}
```

> 实现注意：ploader-string 的 IIFE 返回的是 loader class，`stripM3u8Ads` 是闭包内私有，外部拿不到。校验脚本有两个选项：
> (a) `ploader-string.ts` 额外导出 `buildPLoaderInternals(proxyPrefix)` 返回纯函数集合（仅供校验，不进 bundle）；
> (b) 重构 ploader-string 让 stripM3u8Ads 等函数从 `./index.ts` 复用（需解决 renderjs eval 不能 import 的问题——见 §10 风险）。
>
> 推荐先 (a)：零运行时影响，校验脚本能跑就行。

## 9. 验证 checklist

### H5（浏览器 `pnpm dev`）
- [ ] feifei/ffzy 单 variant m3u8：广告段被剥，控制台 `[pLoader] removed N ad segments`
- [ ] feifei/ffzy 多 variant（master+variant）：每个 variant 都过 pLoader strip，无 403
- [ ] 非 ad-CDN m3u8（如普通 HLS 源）：透传，`[pLoader]` 日志显示 passthrough / 正常 load
- [ ] .mp4 / .flv 源：不走 pLoader（hls.js 不介入），正常播放
- [ ] segment .ts 请求走 `/__proxy/`（Network 面板确认），无 CORS 报错
- [ ] 快速切集 5 次：不串台、无 Blob 泄漏（Memory 面板确认无堆积 Blob）
- [ ] master 的 `sign=` 等鉴权 query 正确继承到 variant / segment（无 403/401）

### APP（真机）
- [ ] feifei/ffzy m3u8：广告段被剥，console `[pLoader] removed N ad segments`
- [ ] segment .ts 直连 CDN（不走 proxy），播放流畅
- [ ] 非 ad-CDN m3u8：透传正常
- [ ] 快速切集：不串台（原本 APP 无此问题，回归确认）

## 10. 风险与回退

| 风险 | 概率 | 应对 |
|---|---|---|
| H5 iframe 里 pLoader fetch `/__proxy/` 解析错误（baseURL）| 低 | iframe 同源，`/__proxy/` 相对主页 origin 解析正确；验证 checklist 覆盖 |
| `buildPLoaderString` 字符串内模板字面量/反引号转义错误（IIFE 截断）| 中 | 沿用现有 `APP_PLOADER_STRING` 验证手法：`awk` 数反引号必须正好成对；加 verify 脚本 |
| H5 build 环境（无 vite dev server）`/__proxy/` 不存在 | — | **现有问题，统一不改变现状**；当前 H5 prep 也依赖 `/__proxy/`，本次不处理 |
| renderjs `new Function` eval 作用域问题 | 低 | 已用现有 `APP_PLOADER_STRING` 验证过（无 `class extends`，普通 class）|
| 算法漂移（改 utils 忘改 ploader-string）| 中 | verify 脚本 + CI |

**回退方案**：保留 git 历史，若 H5 pLoader 验证失败，`git revert` 本次改动即可恢复 prep 模式。删除的代码都在一个 commit 里，回退干净。

## 11. 后续（不在本次范围）

- 本方案完成后，继续 P0-#2 / P0-#3 / P0-#4（loading 兜底 / unmute timer / 合并 onUnmounted）
- 再之后 P1-#5（拆 composable）：prepareSrc 同步化后，广告过滤逻辑天然适合抽成 `usePlayerAdStrip`
- 可选：vite 构建插件从 `./index.ts` AST 生成 ploader-string，彻底消除手抄（当前用 verify 脚本兜底已够）

## 12. 实现演进：DISC 配对 → 时长模式匹配（2026-07-23）

> §4 的"双端统一 pLoader 架构"已落地，但 `stripM3u8Ads` 算法从 DISC 配对改为**时长模式匹配**——这是个反直觉的坑。

### 问题：DISC 配对假设对 ffzy 不成立

ffzy variant 的 `#EXT-X-DISCONTINUITY` 是**均匀分段标记**（每 ~5 段一个），不是成对包夹广告。实测 52 个 DISC 的奇偶区间（算法认定的"广告区" vs "正常区"）段数/时长/3.333 占比完全无法区分（21% vs 19%）。按奇偶配对 strip → 误删一半正常 segment → 视频变短 + 快进 404 + ENDLIST 误删 → hls.js 当 live 反复刷新。

广告真实结构：跨多个 DISC（注入器在广告中间插 DISC 分段），时长组合 `4.87 / 3.33 / 6.37 / 1.73 / 3.33`（~20s，5 段）。segment URL 全同域（相对 URL），无法用域名区分。

### 最终算法

扫描连续 5 段 EXTINF，时长匹配 `AD_PATTERN = [4.87, 3.33, 6.37, 1.73, 3.33]`（容差 0.15s）才 strip（EXTINF + 紧跟的 URL 行）。DISC / ENDLIST / 正常 segment 全保留。三处一致：`utils/m3u8-ad-strip/index.ts` + `ploader-string.ts` + `vite.config.ts::rewriteM3U8Text`。`isAdCdn = /feifei|ffzy/`。

### 限制

依赖固定时长组合。ffzy/feifei 换广告注入器（不同时长）会失效，需更新 `AD_PATTERN`。验证广告识别必须看 segment URL 域分布（全同域 = 无外部注入）+ 实际播放确认，不能只看 `removed N` 日志（DISC 配对会"删得很热闹"但删的是正常 segment）。

### 踩坑顺序（供复盘）

1. 双端统一 pLoader（§4）✅
2. unpaired 分支改进（末尾孤立 DISC 不回滚全部）✅
3. ENDLIST 守卫（unpaired strip 连 ENDLIST 删 → hls.js 当 live）✅
4. **ffzy DISC 误判**（算法模型错）→ 时长匹配 ✅

## 13. 实现演进：DISC 脊柱检测 + 量子门控（2026-09-06）

**触发**：ffzy play9 源 1:35:52 仍见广告 + `removed 122` 日志虚高。

**三项修复**（`packages/m3u8-strip/src/index.ts` + `ploader-string.ts` 同步）：

1. **DISC 小块脊柱检测**（新，兜 4 段 online6 家族）：AD_PATTERNS[1] 的顺序签名 `6.96/3.76/2.80` 被注入器绕过——中段漂移到 `4.00/2.56`（各差 0.24 > 容差 0.15）且出现旋转起始 `2.920/6.960/4.000/2.560`。改为块级判据：DISC 双侧包夹的内部块（首尾块跳过）+ ≤6 段 + 块内任意连续三段命中 `[6.96±0.15, 4.0±0.35, 2.7±0.35]` + 块总时长 10~25s → 整块判广告。顺序无关，旋转/漂移免疫。
2. **量子 run-length 检测门控**：只对 `/cdnlz|lz-cdn/` 域族启用。ffzy-play9 正片实测有 7 处 ≥5 段连续 4.000s run（片中 6 处 + 片尾 62 段 ≈4.1 分钟；码率与正片同分布、不在 DISC 包夹内），此前对 ffzy 跑量子检测误删 112 段正片（`removed 122` = 112 误删 + 10 真广告）。
3. **master 清单 0-命中跳过警告/留档**：master 无 `#EXTINF`，0 命中必然，警告 + `recordStripMiss` 均为误报噪音。

**验证**：parity 14 样例（含漂移/旋转/4pod=18/量子门控正反/均匀 4.2 不误伤/半包夹不误删）+ vitest 33 用例 + 真实 URL 复跑（2168→2150，恰好删 4 个 pod）。

**教训**：`removed N` 日志大 ≠ 删得对（122 里有 112 段正片）；域族检测器跨域复用必须重验前提不变量；顺序时长签名对变形注入器是猫鼠游戏，块级结构特征（DISC 包夹 + 时长脊柱）才抗漂移。

## 14. 主动发现层：残留哨兵 + 诊断脚本（2026-09-06）

**背景**：广告素材时长每次请求会变（同 URL 多次抓取，pod 的 DISC 切分位置都会微调），枚举式判据永远可能被新形态绕过。被动等用户肉眼发现 → 主动哨兵。

1. **残留哨兵**（`findResidualSuspectBlocks` + `readResidualSuspectLog`，pLoader 内联同步）：strip 全部判据跑完后，幸存的 DISC 内部小块（3~10 段，且清单存在 ≥20 段内容巨块 = 混合块结构）判定为疑似漏网广告，`console.warn` + 环形留档（key `__m3u8_residual_ad_suspect_log__`）。均匀分段形态（feifei-kan，全清单无巨块）与 OP/ED 块（≥20 段）天然不命中，零误报噪音。只记录不删 —— 积累够数据后可升级为自动删（配合码率指纹验证）。
2. **诊断脚本** `node scripts/analyze-m3u8.mjs <url|文件> [--at=HH:MM:SS]`：ad-CDN 判定 / 块结构表 / strip 结果 / 残留可疑块 / 播放时间戳 → 块与段的定位。与 verify-ploader-parity 同款 esbuild bundle 加载 `@zplayer/m3u8-strip` 源码，保证诊断算法 = 线上算法。
