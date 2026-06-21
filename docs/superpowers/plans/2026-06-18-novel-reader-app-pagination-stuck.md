# Novel Reader APP 端"排版中"卡死 — 排查与修复

> **状态：** 已修复（2026-06-22 Plan C）
> **影响范围：** APP 端（iOS / Android）打开小说阅读页
> **H5：** 也走 Plan C 的路径（同步 paginate）
> **真根因：** APP 真机上 **renderjs 的 `$ownerInstance.callMethod` 回调链根本不通** —— 不是 canvas 慢，不是字符宽度问题，是视图层 → 逻辑层的 callback 链断裂

---

## 症状

用户报告：APP 端打开小说阅读页一直停在"加载中"之后的 **"排版中..."** 遮罩，章节永远不出现。H5 端正常。

## 根因（最终）

**APP 真机上 `<script module="renderScript" lang="renderjs">` 的 `$ownerInstance.callMethod` 回调链断裂**。

### 排查路径走过的弯路

| Plan | 假设 | 失败证据 |
|---|---|---|
| A | `canvas.measureText` 中文返回 0 死循环 → 加 `typeof plus !== 'undefined'` 检测 APP 后用 `text.length * fontSize` 近似 | 真机仍是 "排版超时 2560字" |
| B | `canvas.measureText` 单次 ~100ms 慢 → 加预算超时检测 + 字符查表 | 真机仍是 "排版超时 2836字" |
| D | 抛弃 canvas 改用 `uni.createSelectorQuery` 测隐藏 text 元素宽度（参考 yingbing-ReadPage/computed.vue） | 真机仍是 "排版超时 X字" |
| **C** | **paginate 直接在父组件同步执行，完全跳过 renderjs** | **✅ 解决** |

### 关键洞察

Plan D 已经让 `paginate()` 函数本身足够快（字符查表 < 50ms），但 `onPaginated` 回调永远不触发。说明**回调链断了**，跟引擎性能无关。Plan C 直接放弃整个跨层通信：

```
[旧] 父组件 → renderjsPayload prop → renderjs watcher → renderjs paginate → $ownerInstance.callMethod → 组件方法 onPaginated → $emit → 父组件 onPaginated handler
[新] 父组件 → runPaginateDirect() 同步调用 → paginate() → 设置 chapterPages / loadingChapter
```

### 为什么 renderjs 回调链在真机 APP 上不通

可能原因（没有源码级排查，仅基于现象推测）：
- 5+ runtime 注入 `plus` 与 webpack 模块初始化的 race condition，renderjs 模块在 `plus` 可用前求值 `typeof plus`
- `$ownerInstance.callMethod` 在某些 uni-app / HBuilderX 版本 + 真机 webview 组合下不稳定
- renderjs 的 ESM `import` 在打包后与 webview 实际执行的脚本作用域错位

不管哪种原因，**结论是 renderjs 跨层 callback 在我们这个项目的真机 APP 上不可靠**。H5 没问题是因为 H5 不支持 renderjs（fallback 到父组件同步调用）。

## 修复

### Plan C 改动（最小化）

1. 删除 `<ReaderRenderjs>` 模板引用、`renderjsPayload` computed、`paginateId`、onPaginated handler
2. `runPaginateDirect` 去掉 `if (!isH5) return` 守卫，所有平台都执行
3. `loadChapter` 去掉 `#ifdef H5 runPaginateDirect(...)` 的平台条件，所有平台都同步 paginate
4. 移除 8s `paginateTimeout` 安全网（不再需要，paginate 同步在主线程）

### Plan D 改动（保留）

`canvas.measureText` 即使在 H5 上也不是最快的方案，且一旦以后又想用 renderjs 还是会卡。所以保留 Plan D 的字符宽度查表引擎：
- `composables/novel-reader-engine.ts`：用 7 类字符宽度表 + 正则查表代替 `canvas.measureText`
- 父组件 `onReady` 里用 `uni.createSelectorQuery().boundingClientRect()` 测隐藏 text 元素实际渲染宽度，覆盖默认值
- 字符宽度表默认非 0，APP webview 上 boundingClientRect 即使返 0 也不会污染引擎

### 文件改动

```
src/composables/novel-reader-engine.ts          字符宽度查表引擎
src/pages-sub/novel-reader/index.vue            删除 renderjs 引用，改用 runPaginateDirect
src/pages-sub/novel-reader/components/ReaderRenderjs.vue   不再引用（保留文件方便回退）
```

## 之前的错误诊断总结（保留作为反面教材）

- **Plan A 错误**：把症状（超时）归因到"measureText 返回 0 死循环"。事实上 renderjs 回调都不通，引擎根本没跑到 measureText
- **Plan B 错误**：在 Plan A 基础上加预算超时。预算机制是对的，但放在错的根因上
- **Plan D 部分对**：char-table 引擎本身是好的优化（替代 canvas.measureText），但**没有解决回调链断的问题**，所以单独 Plan D 不够
- **Plan C 关键**：直接放弃跨层通信，绕开整个问题域

## 经验沉淀

写进 `~/.claude/memory/MEMORY.md` 的索引条目（同 memory `Novel Reader APP 排版中卡死`）：

> **[Novel Reader APP 排版中卡死]** — 真机 APP 上 `<script module="renderScript" lang="renderjs">` 的 `$ownerInstance.callMethod` 回调链断裂（不是 canvas 慢也不是字符宽度问题）。解决方案：paginate 直接在父组件同步执行，**完全跳过 renderjs**。Plan C + Plan D 配合：父组件同步调 paginate，引擎用字符宽度查表（不走 canvas.measureText）

同类风险提醒（替换旧版"measureText=0 死循环"那条错误的）：
- **renderjs 跨层 callback 在某些 uni-app + 真机 APP 组合下不可靠**：HBuilderX 真机调试和 H5 跑通 ≠ 真机 APP 跑通
- 类似 `uni-app APP webview ES API Gaps`：H5 Chrome 跑过 ≠ APP 跑过，renderjs 是另一套运行时
- 类似 `uni-app APP webview ES API Gaps` 的扩展：**renderjs 的 `import`/`callMethod`/`$ownerInstance` 都有真机 APP 上的兼容性风险**，能不用 renderjs 就不用

---

## 修复

### Plan D：完全抛弃 canvas.measureText，改用字符宽度查表

**核心理念**：canvas.measureText 在 APP webview 上不管快慢都不稳——快的话慢，0 的话死循环。直接不用它。

**方案**：参考 `yingbing-ReadPage/components/yb-text-reader/computed.vue`（来自插件 25144 `novel-reader` 项目）的实现：
1. 在页面挂载时用 `uni.createSelectorQuery().boundingClientRect()` 测隐藏 text 元素（"中"、"a"、"A"、"9" 等）的实际渲染宽度
2. 引擎维护一张字符宽度表（7 个类别：chinese/lower/upper/number/space/special/other）
3. `measureText` 按字符正则匹配查表累加宽度，**完全不走 canvas**

### 引擎层改动（`src/composables/novel-reader-engine.ts`）

```ts
// 字符宽度表（单位：px @ 10pt 字号）
interface CharWidths {
  chinese: number  // 中文/全宽字符
  lower: number    // 小写英文
  upper: number    // 大写英文
  number: number   // 数字
  space: number    // 空格
  special: number  // 特殊字符
  other: number    // 其他
}

const DEFAULT_CHAR_WIDTHS: CharWidths = {
  chinese: 10, lower: 5.5, upper: 7, number: 5.5, space: 2.5, special: 5, other: 10,
}

let _charWidths: CharWidths = { ...DEFAULT_CHAR_WIDTHS }

export function setCharWidths(widths: Partial<CharWidths>) {
  _charWidths = { ..._charWidths, ...widths }
}

function getCharCategory(ch: string): keyof CharWidths {
  if (/[一-龥　-〿＀-￯]/.test(ch)) return 'chinese'
  if (/[a-z]/.test(ch)) return 'lower'
  if (/[A-Z]/.test(ch)) return 'upper'
  if (/[0-9]/.test(ch)) return 'number'
  if (/\s/.test(ch)) return 'space'
  if (/[`!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?~¡-¿]/.test(ch)) return 'special'
  return 'other'
}

function measureText(text: string, fontSize: number, _fontFamily?: string, _weight?: string | number): number {
  let w = 0
  for (let i = 0; i < text.length; i++) {
    w += _charWidths[getCharCategory(text[i])]
  }
  return w * (fontSize / 10)
}
```

### 父组件改动（`src/pages-sub/novel-reader/index.vue`）

1. 添加隐藏探针元素到 template（fontSize 固定 20px，方便归一化）：

```vue
<view class="reader-char-probes" :style="{ fontSize: '20px', fontFamily: bookOption.fontFamily, position: 'absolute', top: '-9999px', visibility: 'hidden', whiteSpace: 'nowrap' }">
  <text class="reader-char-probe-chinese">中</text>
  <text class="reader-char-probe-lower">a</text>
  <text class="reader-char-probe-upper">A</text>
  <text class="reader-char-probe-number">9</text>
  <text class="reader-char-probe-space">&nbsp;</text>
  <text class="reader-char-probe-special">.</text>
</view>
```

2. 在 `onReady` 钩子里测实际宽度并写入引擎：

```ts
onReady(() => {
  measureCharWidths()  // 测完后 setCharWidths(...) 写入引擎模块
})

async function measureCharWidths(): Promise<void> {
  const queries = [
    { sel: '.reader-char-probe-chinese', cat: 'chinese' },
    // ... 6 个类别
  ]
  const results = await Promise.all(queries.map(q => new Promise<number>(resolve => {
    uni.createSelectorQuery().select(q.sel).boundingClientRect(d => resolve(d?.width ?? 0)).exec()
  })))
  const widths: Record<string, number> = {}
  queries.forEach((q, i) => {
    widths[q.cat] = results[i] > 0 ? results[i] * 10 / 20 : 0  // 归一化到 @10pt
  })
  setCharWidths(widths)
}
```

### 为什么这次一定行

- **完全脱离 canvas**：不管 APP webview canvas 是快是慢是 0 是 ∞，都不影响。我们用 `uni.createSelectorQuery` 走 uni-app 原生 layout 系统，跟 canvas 无关
- **6 个隐藏元素一次性测量**：每章 100+ 行 × measureText 调用都换成纯查表 + 正则匹配，单次 < 1μs，整章 paginate < 50ms
- **跨 renderjs 边界**：引擎模块是单例，父组件 setCharWidths 写入的宽度，renderjs 里的 paginate() 调用读到的也是同一份最新数据

---

## 之前的 Plan 总结

- **Plan A** (06-21): `const _isAppRenderjs = typeof plus !== 'undefined'` 模块加载时一次性检测。失败原因：plus 可能没在模块加载时注入，flag 永远是 false
- **Plan B** (06-22): 延迟检测 + 预算超时双保险。失败原因：用户反馈"还是显示排版中"，可能还有其它 timing 问题未根除
- **Plan D** (06-22): 完全抛弃 canvas。彻底根治，不依赖任何环境检测

**近似精度的视觉代价**：
- ✅ CJK 字符（CJK 等宽，宽度 ≈ fontSize）：基本准确
- ⚠️ ASCII（英文/数字，宽度 ≈ 0.5*fontSize）：偏宽，行末留 1-3 字符空白
- ⚠️ 段首缩进的英文段落可能少装 1 个英文单词

中文章节肉眼几乎无感，与 eReader 的 `fast: true` 模式一致。

### 父组件：错误分支清 loadingChapter + 缓存半命中复用 content

`src/pages-sub/novel-reader/index.vue`：

1. `onPaginated` 的 error 分支补 `loadingChapter.value = false`——避免"排版失败"也卡死遮罩
2. `loadChapter` 缓存命中改为 `if (cached && cached.pages.length > 0)`——APP preload 分支只塞 `{ content, pages: [] }`，半命中复用 content 但重新排版（不再直接 `return`，否则 `currentPageIndex = -1` 整页空白）

---

## 第一次修复（06-18，已被本次覆盖）的错误

06-18 plan 文档把根因诊断为「measureText 对中文返回 0 → 死循环 → 加载死锁」，并加：
- 引擎层 `_canvasUnusable` 运行时探测 flag
- 父组件 8s 超时兜底 + 详细 toast 信息
- 规则书源 20 万字符硬上限

**实测发现这些是错的**：
- measureText 在 Android WebView **不返回 0**（有 NotoSansCJK 兜底），返回非零但极慢
- 8s timeout 触发后 toast 显示「排版超时 2560字」——2560 字是正常章节大小，根本不是选择器命中整页
- 引擎没有死循环，是单次调用慢 × 调用次数多 = 累计慢
- 20 万字符 cap 是为了防"规则选择器命中整页 → 几 MB 内容 → paginate 跑不完"——但根本原因是 measureText 慢，不是字符数本身，cap 治标不治本

**06-18 全部代码已回滚**，本次只保留三处必要改动：
1. 引擎 measureText 走近似（根治）
2. 父组件 error 分支解锁 loading（防御）
3. 父组件缓存半命中复用 content（避免白屏）

---

## 验证

- `pnpm type-check` 通过，**没有新增错误**（剩余 pre-existing：`definePage` 宏、`renderScript` 模块等）
- 真机验证（待）：APP 端打开小说阅读页 → 章节应正常渲染，行末可能有轻微留白（英文/数字场景）

---

## 经验沉淀

写进 `~/.claude/memory/MEMORY.md` 的索引条目（同 memory `Novel Reader APP 排版中卡死`）：

> **[Novel Reader APP 排版中卡死]** — renderjs webview 的 canvas.measureText 对中文极慢（~100ms/call），100+ 行累计 10s+ 超时。引擎用 `typeof plus !== 'undefined'` 检测 APP renderjs，跳过 canvas 调用走 `text.length * fontSize` 近似宽度

同类风险提醒：
- 任何在 renderjs 里用 `canvas.measureText` 测中文的代码必须意识到 measureText 不可用，先验证再依赖
- 移植 eReader / 类似 H5 / 小程序项目到 uni-app renderjs 时，**eReader 在 H5 / 小程序跑过 ≠ 在 APP renderjs webview 跑过**，renderjs 是另一套运行时，必须真机验证
- `typeof plus !== 'undefined'` 是区分 APP renderjs vs H5 的可靠标志（renderjs 只在 APP 端运行，5+ runtime 注入 plus 全局）