# 首页样式精修

**日期**：2026-07-31
**状态**：设计已确认，待写实施计划
**复杂度**：~80 行（纯样式，零逻辑改动）

## 背景

首页 `src/pages/index/index.vue` 当前功能完整（品牌 header + source pill + 分类 tabs + 3 列海报网格），但视觉上几个细节让整体显得"堆砌"而非"克制"：

- 品牌区 `zplayer` 旁挂一个 `MOBILE` 方框 tag，跟移动端 app 语境重复且抢视觉
- Source pill 灰边框 + accent 底，跟 header 其他元素（灰底圆 icon 按钮）材质不统一
- Icon 按钮用 `--zy-border`（半透明黑）做底色，在 `--zy-bg`（#f5f5f5）上显灰，跟白色卡片系统割裂
- Grid gap 偏紧（16rpx），卡片圆角偏小（12rpx），跟 `my` 页的 16rpx 卡片圆角不一致
- 空状态 `.empty-icon-wrap::after` 有 `blur(20rpx)` 光晕，是"装饰性发光"——工具类 app 不需要

## 目标

对首页做**减法 + 呼吸感**精修，不动信息架构、不动数据流、不动交互逻辑。视觉跟 `my` 页的卡片系统对齐，整体更干净更克制。

## 非目标

- **不改 3 列网格**（用户已确认保持）
- **不改 wd-tabs 彩色下划线动效**（用户已确认保持；查源码发现 active 字重/均分间距组件已自带，详见改动 ④）
- **不改 source pill 点击行为**（继续跳"我的"页，不做成 action sheet）
- **不改 light 模式 + 8 主题色 CSS 变量系统**
- **不改 FilmCard 用 `background-image` 渲染**（跨平台一致性约定）
- **不改 z-paging 内部滚动 + sticky tabs 机制**
- **不做暗色模式**（当前全站 light，暗色模式是另一个独立议题）
- **不做响应式列数**（固定 3 列）

## Scope 决策

| 决策点 | 选项 | 选定 | 理由 |
|---|---|---|---|
| 整体方向 | 杂志风 / Bento+暗色 / 精修现状 | **精修现状** | 工具类 app，用户要"30 秒找到片"不是"被打动"；改动小、风险低、收益高 |
| 网格列数 | 2 / 2.5 / 3 | **3** | 一屏 9 张，信息密度是工具类 app 核心 |
| Header 简化 | 强减法 / 重组下沉 / 全收抽屉 | **强减法** | 删 MOBILE tag + source pill 减重 + icon 白底化，视觉立刻干净 |
| Tabs 风格 | 彩色下划线 / 色块填充 / 纯文本点 | **彩色下划线**（现状） | 保持 wd-tabs 现有动效；查源码发现 active 字重 600 + flex 均分组件已自带，不需要额外调 |
| Source 切换 | 跳"我的" / ActionSheet 下拉 | **跳"我的"**（现状） | 逻辑清楚，不引入新交互组件 |

## 详细改动

### ⓪ Header 容器：上下 padding 微调

**现状**：`.home-header { padding: 12rpx 32rpx 16rpx; }`（另有 inline `paddingTop: statusBarHeight + 12px`）

**精修后**：`.home-header { padding: 16rpx 32rpx 20rpx; }`（上下各 +4rpx）

4rpx（≈2px）的呼吸感补偿。`headerHeight` 通过 `boundingClientRect` 动态测算，sticky offset 自动跟，不需要改测算逻辑。`pagingStyle.height` 是 `windowHeight` 全屏值，不受影响。

### ① 品牌区：删 MOBILE tag

**文件**：`src/pages/index/index.vue`

模板删除 `<view class="brand-tag">MOBILE</view>`，`.brand` 容器只剩 `.brand-name`。

`.brand-name` 字号微调：`44rpx` → `48rpx`，字重 `800` → `700`（删 tag 后标题可以稍大稍轻，更克制）。

删除 `.brand-tag` 整段样式。

### ② Source pill：减重

**现状**：
```scss
.source-pill {
  border: 1rpx solid var(--zy-border);
  background: color-mix(in srgb, var(--zy-accent) 10%, transparent);
}
.source-pill-text { font-size: 22rpx; color: var(--zy-accent); }
```

**精修后**：
```scss
.source-pill {
  padding: 10rpx 24rpx;   /* 8rpx 20rpx → 略大触控区 */
  border-radius: 28rpx;   /* 24rpx → 更胶囊 */
  border: 1rpx solid color-mix(in srgb, var(--zy-accent) 25%, transparent);
  background: color-mix(in srgb, var(--zy-accent) 6%, transparent);
}
.source-pill-text {
  font-size: 22rpx;
  font-weight: 500;       /* 加 medium 字重，视觉清晰但不重 */
  color: var(--zy-accent);
}
```

边框从灰色 `--zy-border` 改成 accent 色 25% 透明，让 pill 跟主题色系统绑定；底色从 10% 降到 6%，更轻。

### ③ Icon 按钮：白底化

**现状**：
```scss
.icon-btn {
  width: 72rpx; height: 72rpx;
  border-radius: 50%;
  background: var(--zy-border);   /* rgba(0,0,0,0.06) 灰 */
}
```

**精修后**：
```scss
.icon-btn {
  width: 72rpx; height: 72rpx;
  border-radius: 50%;
  background: var(--zy-bg-card);              /* #ffffff 白 */
  border: 1rpx solid var(--zy-border);        /* 极淡边框 */
}
```

白底 + 极淡边框，跟 FilmCard、`my` 页 `.section` 卡片材质一致。两个 icon（搜索 22px、音乐 20px）尺寸统一为 `20px`。

### ④ Tabs：保持组件默认，基本不动

已查证 wd-tabs（wot-design-uni 1.14.0）源码 `wd-tabs/index.scss`：

- **active 态组件自带 `font-weight: 600`**（`@include when(active)`，line 114-116）
- inactive 默认字重 400
- `.wd-tabs__nav-item` 用 `flex: 1` 均分容器宽度，间距自适应（tab ≤5 个时自动撑开，>5 个走横向滚动）
- class 名：`.wd-tabs__nav-item` + `.is-active` 修饰

**结论：tabs 不需要字重/间距改动**。原来设想"active 600 / inactive 500"是错的——组件 active 已 600，把 inactive 提到 500 反而**降低对比**，跟"加强层级"目标相反。

唯一可选调整：默认字号 `$-tabs-nav-fs` 偏小，可在 dev 服务器上看一眼，必要时用 `:deep(.wd-tabs__nav-item) { font-size: 28rpx; }` 略加大。**不确定就跳过**——不引入会降低对比度的改动，比硬塞好。

下划线颜色 + active/inactive 文本色保持现有 prop（`:color` / `inactive-color`）不动。

### ⑤ Grid + FilmCard：圆角 + 间距

**`index.vue` 的 `.film-grid` + `.skeleton-card`**：
```scss
.film-grid {
  grid-template-columns: repeat(3, 1fr);
  gap: 20rpx;              /* 16rpx → 20rpx */
  padding: 20rpx 28rpx;    /* 16rpx → 20rpx 上下 */
}
.skeleton-card { border-radius: 16rpx; }  /* 12rpx → 16rpx，必须跟 .film-card 同步，否则加载完圆角跳变 */
```

**`src/components/FilmCard.vue`**：
```scss
.film-card { border-radius: 16rpx; }   /* 12rpx → 16rpx，跟 my 页 .section 一致 */
.info { padding: 12rpx 14rpx 16rpx; }  /* 10rpx 12rpx 14rpx → 略加 */
.name {
  font-size: 24rpx;
  line-height: 1.4;       /* 1.35 → 1.4，两行标题不挤 */
}
```

`.poster-fade`（底部渐变遮罩）的 `rgba(245,245,245,0.5)` 保持——它跟 `--zy-bg` 绑定，light 模式下是对的。

### ⑥ 空状态：去光晕

两个空状态：

**`.home-empty`（无数据源，主 CTA 场景）**——删 `.empty-icon-wrap::after` 的 `blur(20rpx)` 光晕，保留 icon 本身。`.empty-action` 按钮背景从 `var(--zy-accent)` 改 `var(--zy-accent-darker)`：现状 `#f5f5f5` 字 on `#10b981` 底对比度只有 **2.33:1**（WCAG AA 要求 4.5:1），换 darker 变体后 **5.68:1 达标**。文字色 `var(--zy-bg)` 不变。

**`.empty-state`（tab 无数据）**——保持现状（icon + 文案），已经很克制。

## 涉及文件

| 文件 | 改动 |
|---|---|
| `src/pages/index/index.vue` | 模板删 `.brand-tag`；样式改 `.home-header` / `.brand-name` / `.source-pill` / `.icon-btn` / `.film-grid` / `.skeleton-card` / `.home-empty` |
| `src/components/FilmCard.vue` | `.film-card` 圆角、`.info` padding、`.name` 行高 |

## 不在本次范围

- 暗色模式（独立议题）
- 响应式列数 / 大屏适配
- wd-tabs 组件替换或大幅定制
- header 高度测算逻辑（`headerHeight` / `pagingStyle` 计算）——只动 padding，不动测算代码
- `my` / `favorites` / `live` 页样式（本次只做首页；如果精修方向验证 OK，后续可复用到其他 tab 页）

## 验证

1. **H5 dev 跑起来看首页**：`pnpm dev`，确认各处改动（header padding / 删 MOBILE tag / pill / icon / grid / empty）视觉到位
2. **切换 8 种主题色**：在"我的"页换主题色，回首页确认 source pill 边框、tab 下划线、icon 都跟着主题色变（验证 accent 色绑定没断）
3. **APP-VUE 真机看一遍**：重点看 icon 白底 + 边框、source pill accent 边框在 APP webview 渲染正常（`color-mix` 在老 webview 兼容性需验，不兼容则退回 `rgba(var(--zy-accent-rgb), 0.25)` 写法）
4. **空状态**：删掉所有数据源看 `.home-empty`（光晕已去）；切到无数据的分类看 `.empty-state`
5. **z-paging 高度**：改了 header padding 后，`pagingStyle.height`（全屏 windowHeight）和 `headerHeight`（sticky offset，动态测算）还算得对，列表区不溢出不塌陷
