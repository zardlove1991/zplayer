# ZPlayer 设计系统

> **真源纪律**：本文件是 zplayer 设计规范的单一真源。下列 token 全部来自仓库既有 CSS 变量，不是新提案；默认值只补缺、不覆盖已定项。改已定项须用户确认，缺口只增列到「附录 B 待补」，不擅改。
>
> 生成方式：OD 设计管线 ⓪ 规范 bootstrap，按 OpenDesign `design-brief` Section 1–5 执行（插件 vendored 源，锁定 f1a0b60）。

**产品形态**：个人向跨端媒体工作台 —— 移动端 uni-app（H5/App）、桌面端 Electron（另有 Tauri/TV 壳复用同一渲染层）、推广页 Astro。聚合用户自配的视频 / 音乐 / 小说 / 漫画 / 直播源。

---

## 0. Brief 解析（I-Lang 8 维）

| # | 维度 | 解析值 | 依据 |
|---|------|--------|------|
| 1 | `palette` | `monochrome_dark`（深色为主态，浅色为伴随态） | 桌面 `tokens.css` 深底 `#0c0e12`；移动深色 `#141414`；两者都接近 `monochrome_dark` 符号值 |
| 2 | `accent` | `emerald`（#10B981） | 项目默认强调色正是 `#10b981`，与 `accent=emerald` 符号值完全一致；另有 9 预设运行时可换 |
| 3 | `typography` | **项目既有**：桌面 Plus Jakarta Sans / 移动系统栈 | design-brief vocab 无可用值（`inter` 不覆盖项目字体），按⓪.3「既有 token 为真源」处理 |
| 4 | `display` | **项目既有**：桌面 Outfit 600；移动与正文同族 | 同上，非 vocab 值 |
| 5 | `layout` | 桌面 `two_column`（侧栏 + 内容）；移动 `single_column`；推广 `single_column` + `max-width 1240` | 实测结构 |
| 6 | `mood` | `editorial`（电影感 / 海报墙 / 期刊式分栏） | 桌面自述 "Cinematic Media Center" + 海报浏览 + `rz-group-label` 期刊式原语 |
| 7 | `density` | `compact`（13px 基准、4–28px 间距阶） | 实测 token |
| 8 | `exclude` | 无（渐变与动效不禁用，但受 token 约束） | 项目既有渐变 CTA、View Transitions |

> `mood=editorial` 的默认规则本会推出 `palette=light_clean` / `display=playfair`，但项目已有成套 token，按⓪.3 **不套用默认规则**。Section 5 补位报告见附录 C。

---

## 1. 视觉主题与氛围

- **Mood**：`editorial` —— 海报优先、分栏克制、信息密度高但不吵。
- **Feel**：深色影院感。内容（封面 / 剧照 / 专辑图）是唯一高饱和来源，UI 本体退后；强调色只做"指路"，不做装饰。
- **三轨定位**：

| 轨 | 场景 | 气质 |
|---|---|---|
| 移动端 | 随手看、单手操作、通勤 | 紧凑、圆润、以列表与卡片为主 |
| 桌面端 | 沉浸观影台、大屏浏览 | 电影感、海报墙、期刊式横向 rail |
| 推广页 | 对外介绍与下载入口 | 霓虹紫的营销张力，允许比产品端张扬 |

- **参考**：流媒体海报墙（横向 rail + 继续观看 hero）、期刊网格（分组小标题 + 等宽编号）、播放器全屏暗场。
- **不要**：玻璃拟态泛滥、纯黑背景、彩色阴影、发光边框堆叠。

---

## 2. 色彩与角色

### 2.1 强调色（跨轨共享，运行时可变）

定义于 `packages/shared/src/video/stores/setting.ts::themeColorOptions`。**`onPrimary` 必须随 `primary` 一起下发**，禁止运行时再算对比度。

| name | value | primary | onPrimary | 备注 |
|---|---|---|---|---|
| 薄荷绿 | `green` | `#10b981` | `#1a1d23` | **默认** |
| 琥珀金 | `amber` | `#e8a838` | `#1a1d23` | |
| 天空蓝 | `blue` | `#536dfe` | `#ffffff` | |
| 活力橙 | `orange` | `#f97316` | `#1a1d23` | |
| 樱花粉 | `pink` | `#ec4899` | `#1a1d23` | |
| 紫罗兰 | `purple` | `#8b5cf6` | `#ffffff` | |
| 烈焰红 | `red` | `#ef4444` | `#1a1d23` | |
| 青碧色 | `teal` | `#14b8a6` | `#1a1d23` | |
| 蓝紫 | `blue-violet` | `#4F7CFF` | `#080B14` | 唯一双色主题：`secondary = #8A5CFF`，用于 `--accent-gradient` |

派生变量（桌面 `tokens.css`，由 `useThemeColor` 按所选色注入）：

```css
--accent: <primary>
--accent-secondary: <secondary 或 primary>
--accent-gradient: linear-gradient(90deg, var(--accent), var(--accent-secondary))
--accent-text: var(--accent)            /* 浅色下自动压深，保对比度 */
--accent-hover: color-mix(in oklab, var(--accent) 92%, white)
--accent-pressed: color-mix(in oklab, var(--accent) 88%, black)
--accent-glow: color-mix(in oklab, var(--accent) 35%, transparent)
--accent-bg: color-mix(in oklab, var(--accent) 12%, transparent)
```

移动端同步注入 `--zy-accent` / `--zy-accent-rgb` / `--zy-accent-dark`（0.8× 亮度）/ `--zy-accent-darker`（0.6× 亮度）/ `--wot-color-theme` / `--wot-color-theme-rgb`。

**用色纪律**

1. 强调色只做「强调」：主 CTA、选中态、进度、链接、状态点。
2. 每屏 accent **实色**出现 ≤ 3 处。计数口径：只数 `background` / `color` 直接取 `var(--accent)` 的实色元素；`--accent-bg` / `--accent-text` 的 tint 不计入；渐变 CTA 整体计 1。
3. 弱化一律用 `color-mix(in oklab, var(--accent) N%, transparent)`，禁止手写十六进制 tint。
4. 新增主题色必须同时提供 `onPrimary`；深色底色的主题配白字，浅色底色的主题配深字，否则不满足 WCAG AA。
5. **双色主题仅桌面生效**：蓝紫（`blue-violet`）的 `secondary = #8A5CFF` 只参与桌面 `--accent-gradient`；移动端 `syncAccentColor()` 仅注入 `--zy-accent` / `-rgb` / `-dark` / `-darker` 与 wot 变量，**双色在移动端退化为单色**。移动端不要画双色渐变。

### 2.2 移动端基底（`apps/mobile/src/App.vue`）

| token | 浅色 | 深色 |
|---|---|---|
| `--zy-bg` | `#f5f5f5` | `#141414` |
| `--zy-bg-card` | `#ffffff` | `#1e1e1e` |
| `--zy-bg-card-hover` | `#f0f0f0` | `#262626` |
| `--zy-text` | `#1a1a2e` | `#f0f0f2` |
| `--zy-text-secondary` | `#6b6878` | `#9aa0a8` |
| `--zy-text-dim` | `#999999` | `#707070` |
| `--zy-border` | `rgba(0,0,0,.06)` | `rgba(255,255,255,.08)` |

深色由 `:root[data-theme='dark']` 覆盖，并同时作用在 `page` / `uni-page-body` 上（uni-app 原生节点不继承）。

### 2.3 桌面端基底（`packages/app-core/src/styles/tokens.css`）

| token | 深色（默认） | 浅色 |
|---|---|---|
| `--bg-base` | `#0c0e12` | `#f5f6f8` |
| `--bg-surface` | `#14171c` | `#ffffff` |
| `--bg-elevated` | `#1b1f26` | `#ffffff` |
| `--bg-hover` | `#22272f` | `#eef1f5` |
| `--bg-active` | `#2a3038` | `#e3e7ed` |
| `--text-primary` | `#f0f2f5` | `#1a1d23` |
| `--text-secondary` | `#9aa3b2` | `#57606f` |
| `--text-muted` | `#5e6773` | `#8a93a2` |
| `--text-disabled` | `#3a414b` | `#b8bfc9` |
| `--border` | `rgba(255,255,255,.06)` | `rgba(15,23,42,.08)` |
| `--border-hover` | `rgba(255,255,255,.12)` | `rgba(15,23,42,.14)` |
| `--border-active` | `rgba(255,255,255,.18)` | `rgba(15,23,42,.2)` |

深色基底是**暖调深蓝黑，不是纯黑**（`#0c0e12`），浅色基底是**冷灰白**（`#f5f6f8`），两张皮互补。

### 2.4 推广页基底「Violet Void」（`apps/landing/src/styles/global.css`）

| token | 值 | 角色 |
|---|---|---|
| `--page` | `#0a0a0f` | 页底 |
| `--surface` / `--surface-2` | `#101019` / `#171722` | 面板 |
| `--surface-glass` | `rgba(10,10,15,.72)` | 顶栏玻璃 |
| `--ink` / `--ink-dim` / `--muted` / `--faint` | `#f2f2f8` / `#c9c9da` / `#a2a2b8` / `#6e6e85` | 文字四级 |
| `--border` / `--border-strong` | `#23233a` / `#34344f` | 边框 |
| `--accent` / `--accent-2` / `--accent-3` | `#582cff` / `#bf40ff` / `#00f2ff` | 霓虹紫 / 品红 / 青 |
| `--mod-video` / `--mod-music` / `--mod-book` / `--mod-comic` / `--mod-live` | `#582cff` / `#bf40ff` / `#00f2ff` / `#a85cff` / `#33e6d9` | 五模块色 |

推广页是**独立色板**，不共享产品强调色体系；只共享 spacing / 圆角 / 动效 / 五态 / 文案纪律。

### 2.5 语义色（跨轨共享）

| 语义 | token | 值 |
|---|---|---|
| 危险 | `--danger` | `#ef4444` |
| 警告 | `--warning` | `#f59e0b` |
| 成功 | `--success` | `#22c55e` |
| 评分 | `--rating` | `#ffc94d` |
| 健康-正常 | `--health-ok` | `#4caf50` |
| 健康-限速 | `--health-warn` | `#ffa726` |
| 健康-失效 | `--health-bad` | `#f44336` |

桌面另有警告组（浅色下压深）：`--warning-fg` 深 `#e53935` / 浅 `#b3261e`，背景 `rgba(229,57,53,.08)`。

### 2.6 跨轨用色纪律

1. **三轨深底互不相同**：移动 `#141414`（中性）、桌面 `#0c0e12`（冷蓝黑）、推广 `#0a0a0f`（紫黑）。这是平台观感差异，**维持现状**；禁止再引入第四种深底。
2. **深浅成对**：新增任何基底/文字 token 必须同时给深色与浅色两个值，缺一不可。
3. **对比度分档**：`--text-primary` 深底约 16:1、`--text-secondary` 约 7:1（正文与必要信息可用）；`--text-muted` 约 3:1，**只允许装饰性小字**（分组编号、页脚、无信息价值的标签），不得承载操作必需信息。低于 4.5:1 的文本不得承载关键内容。
4. **边框不用纯灰实色**：一律用文字色的 6%–14% alpha。
4. **禁止板外色**：组件里只允许引用变量，不接受任何十六进制字面量（推广页色板内的变量同理）。

---

## 3. 字体规则

### 3.1 桌面端

```css
--font-display: 'Outfit', 'Noto Sans SC', system-ui, sans-serif;
--font-body: 'Plus Jakarta Sans', 'Noto Sans SC', system-ui, sans-serif;
```

> **落地事实**：`Outfit` / `Plus Jakarta Sans` 目前**未随包分发**——仓库内没有 `@font-face`、`@fontsource` 依赖或 woff2/woff/ttf 文件，只有 `packages/desktop-ui/src/style.css` 的两行声明。实际渲染回退到 `Noto Sans SC → system-ui`。
> 因此：高保真预览若加载了 Outfit，会与落地观感不一致（字宽、气质都不同）。规范把这两个名字记为**首选声明**，不是已交付字体；要还原气质需补字体包（见附录 B）。

| 层级 | 字号 | 字重 | 备注 |
|---|---|---|---|
| h1 | 32px | 600 | `--tracking-tighter: -0.02em` |
| h2 | 24px | 600 | |
| h3 | 18px | 600 | |
| 正文 | 13px / 1.5 | 400 | `body` 基准 |
| 次要 | 12px / 12.5px | 400 | 行卡、辅助说明 |
| 微型 | 10.5px / 11px | 400–600 | 徽标、分组标签（`letter-spacing: 1.5px`） |
| 面板标题 | 21px | 700 | `.rz-panel-title`，`margin-bottom: 24px` |

中文走系统回退（Noto Sans SC → system-ui），**不加载远程字体**，避免阻塞首屏。

### 3.2 移动端

```css
-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Segoe UI', system-ui, sans-serif
```

rpx 基准 750 设计宽（375 视口下 1rpx = 0.5px）：

| rpx | ≈375px | 用途 |
|---|---|---|
| 20rpx | 10px | 徽标、极次要 |
| 22rpx | 11px | 辅助说明 |
| 24rpx | 12px | **正文基准** |
| 26rpx | 13px | 卡片副标题 |
| 28rpx | 14px | 小标题 |
| 32rpx | 16px | 区块标题 |
| 40–56rpx | 20–28px | 页面大标题 / 数字 |

正文行高 ≥ 1.4；可点区域 ≥ 88rpx（44px）。**字号下限**：正文与说明文字 ≥ 22rpx（11px）；20rpx（10px）只允许用于徽标、角标、极次要标签。

### 3.3 阅读器（小说）

```css
'Songti SC', 'Noto Serif SC', 'SimSun', serif
```

字号由 `novel-setting` store 的用户选项驱动（`FONT_SIZE_OPTIONS`），**不得写死**。阅读器是唯一允许衬线正文的场景。

### 3.4 推广页

```css
--font-display: 'Chakra Petch', 'PingFang SC', 'Microsoft YaHei', sans-serif;
--font-body: 'Instrument Sans', 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif;
--font-mono: 'Fragment Mono', 'PingFang SC', 'Microsoft YaHei', monospace;
```

### 3.5 字体纪律

1. 每轨最多 **2 个展示/正文字体族 + 1 个等宽工具字体**（等宽不计入上限）。
2. 中文不引入远程字体；拉丁展示字体允许本地 woff2（推广页走 `@fontsource`）。
3. 数字、时长、编号、代码用等宽：播放器 `'SF Mono', monospace`；推广页 `Fragment Mono`。
4. 标题字距收紧（-0.01em ~ -0.02em），正文不收紧。

---

## 4. 组件形态

### 4.1 移动端（wot-design-uni，`wd-*`）

- **所有交互控件走 wd-***（button / input / popup / toast / message / notify / progress / tabs …），不手写原生等价控件。
- 主题色只经 `--wot-color-theme` / `--wot-color-theme-rgb` 注入；`wd-config-provider :theme-vars` 在 `layouts/tabbar.vue` 统一挂载。
- 弹层限宽：`.app-shell-dock` / `.wd-popup--bottom|top` 480px 居中；沉浸页容器 `.app-shell-fixed`。
- **禁止在 `wd-*` 上直接 `@tap.stop`**：uni-app 自定义组件的 emit 树 ≠ DOM 树，冒泡拦不住，必须包一层原生 `<view>` 再 stop。
- 页面必须覆盖 safe-area（底部 `env(safe-area-inset-bottom)`，仓库内 23 处已用）。
- **原生 tabBar 背景必须同步**：APP 端靠 `uni.setTabBarStyle({ backgroundColor })` 跟随主题（浅 `#f5f5f5` / 深 `#141414`），漏了会出现原生白色横条。
- **暗色必须双开关**：同时设 `html[data-theme='dark']` 与 `html.classList.add('wot-theme-dark')`。只设前者时，**teleport 到 body 的 wd 弹层**（popup / toast / action-sheet）不跟随暗色。
- 图标走 wd-icon / 现有字体图标，不引入第二套图标库。

### 4.2 桌面端（`rz-*` 设计语言原语，`packages/desktop-ui/src/styles/redesign.css`）

| 原语 | 用途 | 关键形态 |
|---|---|---|
| `.rz-cta` | 主推进动作 | 渐变底 `--accent-gradient`、白字、radius 10、padding 9/18、13px 600 |
| `.rz-ghost` | 次级动作（刷新/分享/中性清空） | 1px border + `--bg-surface`，hover 提亮 |
| `.rz-danger` | 破坏性动作 | `--danger` 8% tint 底 + 20% 边框 |
| `.rz-badge` / `.rz-badge.neutral` | tint 徽标 | accent-bg / bg-elevated，radius 6，10.5px |
| `.rz-badge--solid` | 「当前」实心 pill | 渐变底，999 圆角，700 |
| `.rz-group-label` | 分组小标题 | 10.5px，`letter-spacing: 1.5px`，`--text-muted` |
| `.rz-hero` | 继续观看/阅读头卡 | 顶部 accent 16% 渐变 + surface，radius-lg |
| `.rz-panel-title` | 设置分区标题 | 21px / 700 |
| `.rz-row` | 横向行卡 | border + `--bg-elevated`，radius 12，padding 10/16 |
| `.rz-chip` | 分类/筛选 chip | 999 圆角，border + surface |
| `.rz-dot` | 状态点 | 6px，ok/bad/warn 三色 |
| `.rz-toggle` | 开关 | 36×20，on = 渐变底 |

纪律：**渐变 CTA 每屏最多 1 个**（主推进动作），次级一律 ghost；实心 badge 只用于「当前」。

### 4.3 五态定义（强制，三轨一致）

| 态 | 视觉 | 实现要点 |
|---|---|---|
| 默认 | 按组件形态 | 只引用 token |
| 悬停 | border → `--border-hover`；背景 → `--bg-elevated`；CTA `filter: brightness(1.08)` | `transition: 150ms var(--ease-out)` |
| 按下 | `--accent-pressed` / `--bg-active`；不缩放 > 0.98 | |
| 禁用 | `opacity: .5` + `cursor: default` + `pointer-events: none` | 仍要可读 |
| 加载 | 桌面：骨架 `--skeleton-bg`；移动端：`wd-loading` / `wd-skeleton`（移动端**没有** `--skeleton-bg`，骨架 token 待补）；按钮内 spinner 保持原宽度 | 不跳位 |
| 空态 | 桌面空结果插画：`--empty-ink` + `--empty-glow`（浅色 `--empty-glow: none`） | 一律带引导文案 |
| 错误 | `--danger` 前景 + `--warning-bg` 底 | 文案说清「怎么修」 |

**焦点环**：所有可交互元素必须有 `:focus-visible` outline（TV / 键盘操作依赖），不得全局 `outline: none`。

### 4.4 圆角

| 轨 | 阶 | 备注 |
|---|---|---|
| 桌面 | `--radius-xs 4` / `sm 6` / `md 10` / `lg 14` / `xl 20` + `999` | 卡片 10–12，弹层 14–20，pill 999 |
| 移动 | 8 / 12 / 16 / 24 / 32 / 40rpx + 999rpx | 小控件 8–12rpx，卡片 16–24rpx |
| 推广页 | 4 / 6 / 8px | 更硬朗，服务霓虹气质 |

### 4.5 间距

桌面 `--space-1..7` = 4 / 8 / 12 / 16 / 20 / 24 / 28px。移动用 rpx 的 8 倍数（8/16/24/32/40rpx）。**所有间距必须落在阶上**，不写 13px 这类非阶值。

### 4.6 动效

```css
--duration-fast: 150ms;
--duration-base: 250ms;
--ease-out: cubic-bezier(0.2, 0.7, 0.2, 1);
```

- 主题切换：View Transitions 圆扩散 500ms（`--vt-x/--vt-y` 在 pointerdown 写入）。
- `@media (prefers-reduced-motion: reduce)` 必须跳过过渡（JS + CSS 双保险）。

---

## 5. 布局原则

### 5.1 桌面端

- 两栏：左侧导航侧栏 + 右侧内容区（`layout=two_column`）。
- 默认窗口 1200×800，`minWidth 900 / minHeight 600`；小说阅读器浮窗 1080×820，`minWidth 560 / minHeight 480`。
- **有组件级窄窗断点**（实测，不是"无断点"）：1240（缓存概览列数）、1200（顶栏副标题隐藏）、1100（音乐搜索）、1024（歌曲网格列数）、1000（顶栏续播文字收起）、720（小说卡片）。纪律是"整页不固定宽高 + 表格区拉伸"，但**每级收缩必须显式声明**，不许靠挤变形兜底。
- 网格用 `auto-fill` 控制列数。
- 横向 rail 用于「继续收听/最近在听/排行榜」；分组标题用 `.rz-group-label`。

### 5.2 移动端

- 单列（`layout=single_column`）；`--app-shell-max: 480px`。
- 平板 / 宽屏：rpx 计算封顶 480px（控件不随屏放大），内容区放开铺满；列表网格 `auto-fill`。
- 沉浸页（阅读器 / 播放页）保持 480 居中限宽。

### 5.3 推广页

- `--max-width: 1240px`，`--section-gap: 112px`。
- 断点：1024 / 768 / 480（组件内另有 900 / 860 / 640 / 560 局部断点）。

---

## 6. 深度与阴影

| 轨 | token | 值 |
|---|---|---|
| 桌面深色 | `--shadow-sm` / `md` / `lg` | `0 1px 3px rgba(0,0,0,.3)` / `0 4px 16px rgba(0,0,0,.4)` / `0 8px 32px rgba(0,0,0,.5)` |
| 桌面浅色 | 同上 | `rgba(15,23,42,.08/.1/.14)` |
| 辉光 | `--shadow-glow` | `0 0 24px var(--accent-glow)`（仅主 CTA / 当前项） |
| 推广页 | `--shadow-sm` / `lg` / `window` | 大幅扩散，`0 24px 90px rgba(0,0,0,.5)` |

**纪律**：阴影只用于浮层、弹窗与「当前」抬升；**普通卡片不加阴影**，用 1px border + `--bg-elevated` 分层。壁纸模式下半透明面板（`--bg-*` 转 rgba）自然形成玻璃感，不再叠加阴影。

---

## 7. Do's and Don'ts

**DO**

- 只引用本文声明的 token。
- 深色与浅色成对定义。
- 所有文本满足 WCAG AA（4.5:1 正文 / 3:1 大字）。
- 五态齐全，空态与错误态都有引导文案。
- 数字与时长用等宽。
- 中文文案全角标点，无英文装饰后缀。

**DON'T**

- 不发明板外颜色（包括"看起来差不多的"十六进制）。
- 不用纯黑 `#000` 当背景。
- 不引入第三个展示/正文字体族。
- 不给普通卡片加阴影。
- 不让强调色实色在一屏超过 3 处。
- 不在移动端绕开 wot-ui 手写控件。
- 不全局 `outline: none`。
- 推广页的霓虹紫不得溢出到产品端（移动/桌面）。

---

## 8. 响应式与断点

| 轨 | 必测档位 | 规则 |
|---|---|---|
| 移动端 | 375 / 390 手机壳单点（+ 480 封顶校验） | rpx 自动缩放；控件不随宽屏放大 |
| 桌面端 | 1200×800 默认；900×600 最小；窄窗组件级断点 **1240 / 1200 / 1100 / 1024 / 1000 / 720** | `auto-fill` 网格，表格区拉伸，整页不固定宽高；每级断点显式声明收缩对象 |
| 推广页 | **375 / 768 / 1440 三档** | 单列堆叠 → 两列 → 完整布局 |

主题切换与动效在 `prefers-reduced-motion` 下必须退化。

---

## 9. Agent Prompt Guide

生成 / 修改任何界面时必须满足：

1. **禁止板外颜色**。只允许本文 token 与 `color-mix` 派生。
2. **禁止未经许可的阴影**：普通卡片不加；浮层用 `--shadow-md` / `lg`。
3. **accent 实色每屏 ≤ 3 处**；tint 徽标用 `--accent-bg` + `--accent-text`。
4. **所有交互元素 `:focus-visible`**。
5. **五态齐全**：默认 / 悬停 / 按下 / 禁用 / 加载 + 空态 + 错误态。
6. **移动端**必须 wd-* + safe-area + 480 限宽；不得 `@tap.stop` 挂自定义组件上。
7. **桌面端**走 `rz-*` 原语；渐变 CTA 每屏 ≤ 1。
8. **推广页**允许霓虹紫，但 spacing / 圆角 / 五态纪律与产品端一致。
9. **文案**：中文，逐字对齐现有页面，不做同义替换。
10. **深色优先**：所有新增样式先验深色，再补浅色。

---

## 附录 A：token 速查

```text
# 跨轨强调色
--accent / --accent-secondary / --accent-gradient / --accent-text
--accent-hover / --accent-pressed / --accent-glow / --accent-bg

# 语义
--danger #ef4444  --warning #f59e0b  --success #22c55e  --rating #ffc94d
--health-ok #4caf50  --health-warn #ffa726  --health-bad #f44336

# 桌面基底
--bg-base --bg-surface --bg-elevated --bg-hover --bg-active
--text-primary --text-secondary --text-muted --text-disabled
--border --border-hover --border-active

# 移动基底
--zy-bg --zy-bg-card --zy-bg-card-hover --zy-text --zy-text-secondary --zy-text-dim --zy-border
--zy-accent --zy-accent-rgb --zy-accent-dark --zy-accent-darker
--wot-color-theme --wot-color-theme-rgb

# 形状 / 间距 / 动效
--radius-xs|sm|md|lg|xl   --space-1..7
--duration-fast 150ms  --duration-base 250ms  --ease-out cubic-bezier(.2,.7,.2,1)
--shadow-sm|md|lg|glow   --skeleton-bg   --empty-ink / --empty-glow
```

---

## 附录 B：待补清单

以下配套规范尚未抽取，**不要伪造内容**，由后续高保真 / 评阶段按需补齐：

| 文件 | 内容 | 现状 |
|---|---|---|
| `brand-ci/system/mini-components.md` | 移动端组件形态参照（卡片、列表、弹层布局） | 待补 |
| `brand-ci/system/wot-ui-forms.md` | wot-ui 表单控件映射与校验态 | 待补 |
| `brand-ci/system/kit.html` | 桌面/Web 组件套件（按钮、输入、标签、表格、导航） | 待补 |
| `brand-ci/wot-ui-theme.md` | 90 变量映射（当前仅覆盖 `--wot-color-theme(-rgb)`） | 待补 |
| 图标体系 | 图标库来源、尺寸阶、stroke 规范 | 待补 |
| 桌面浮窗规范 | 小说阅读器浮窗（1080×820）的组件缩略规则 | 待补 |
| 推广页共享边界 | 推广页与产品端共享哪些 token 的正式清单 | 待补 |
| 桌面展示字体分发 | `Outfit` / `Plus Jakarta Sans` 目前只有声明、未随包分发；补字体包或把声明改成系统栈 | 待补（阻塞 ② 视觉一致） |
| 移动端骨架 token | 移动端没有 `--skeleton-bg`，加载态只有 `wd-loading`；骨架屏 token 未定义 | 待补 |
| 桌面组件级断点表 | 1240/1200/1100/1024/1000/720 每级收缩对象的完整清单 | 待补 |

---

## 附录 C：默认补位报告（design-brief Section 5）

本次**没有**套用 design-brief 的 mood → token 默认规则，因为项目已有成套 token。仅以下维度按规则解析：

```text
Dimensions resolved from defaults / symbolic mapping:
- palette: "monochrome_dark"（符号映射；实际色值取项目 token，未采用 §2.1 的 #09090B/#18181B）
- accent: "emerald"（符号值 #10B981 与项目默认 green 完全一致，无偏差）
- typography / display: 无 vocab 对应值 → 按⓪.3 以项目既有字体为真源
- layout: 桌面 two_column / 移动 single_column（按实测结构，非默认 single_column）
- mood: "editorial"（按产品自述 "Cinematic Media Center" + 海报浏览形态）
- density: "compact"（按实测 13px 基准与 4–28px 间距阶）
- exclude: none（项目使用渐变与动效，未禁用）
```

**未落地的 design-brief 默认值**（供审计）：`palette=light_clean`、`accent=electric_blue`、`typography=inter`、`display=same_as_body`、`density=balanced`、阴影 `none`。这些默认与项目既有品牌资产冲突，按⓪.3 全部让位。
