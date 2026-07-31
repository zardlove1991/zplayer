# 首页样式精修 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 首页 `src/pages/index/index.vue` 减法精修 — 删 MOBILE tag、source pill 减重、icon 白底化、grid/卡片加大圆角间距、empty state 去光晕 + 修 CTA 对比度，零逻辑改动。

**Architecture:** 6 个独立 CSS/模板改动，按 header → pill → icon → grid+card → empty 顺序。每个改动一个 commit，H5 dev 验证。改完用 spec 的 5 步验证 + 8 主题色切换跑一遍。

**Tech Stack:** uni-app + Vue 3 + SCSS + wot-design-uni 1.14.0 + CSS variables（`--zy-accent*`）

**Spec:** `docs/superpowers/specs/2026-07-31-homepage-refinement-design.md`（commit `a0ec1e2`）

**测试策略（重要）：**
- **不加单测**。6 个改动全纯 CSS/模板，uni-app page mount 需要 mock 大量依赖（Pinia、wd-tabs、z-paging、definePage），为 CSS 值写 mock 不划算。
- 验证靠 `pnpm dev` H5 手动看 + 后续真机验（用户流程）。
- 这与项目实际模式一致（CLAUDE.md 记忆："验证用 test+build+真机"，无 ESLint 配置可跑，type-check 期间跳过）。

---

## 涉及文件

| 文件 | 改动类型 |
|---|---|
| `src/pages/index/index.vue` | 模板删 `.brand-tag`；样式改 `.home-header` / `.brand-name` / `.source-pill` / `.source-pill-text` / `.icon-btn` / `.film-grid` / `.skeleton-card` / `.home-empty` / `.empty-icon-wrap` / `.empty-action` |
| `src/components/FilmCard.vue` | 样式 `.film-card` / `.info` / `.name` |

无新文件，无逻辑改动，无类型改动。

---

## Task 0: 准备 — dev server 起基线

**目的:** 改之前先确认 dev 能跑 + 改前页面长什么样（对比基线）

- [ ] **Step 1: 启动 dev server**

```bash
cd /Users/songyu/wlsk/zplayer
pnpm dev
```

预期：H5 在 `http://localhost:5173`（或 vite 打印的实际端口）能打开，首页渲染（如果有数据源）。

- [ ] **Step 2: 截一张基线图（可选但推荐）**

在浏览器开首页，截一张图存到 `docs/superpowers/plans/baseline-before.png`。改完之后做对比。

如果用户已在浏览器里有了 `http://localhost:50906` 的视觉伴侣 mockup，那张图就是基线参考（不需要单独截图）。

- [ ] **Step 3: 不 commit**

这是基线记录，不是代码改动。直接进 Task 1。

---

## Task 1: Header padding + 删 MOBILE tag（⓪ + ①）

**Files:**
- Modify: `src/pages/index/index.vue` (template + style sections)

**目标:** header 容器加呼吸感 + 品牌区去掉冗余的 MOBILE tag，标题稍大稍轻

- [ ] **Step 1: 改模板 — 删 `.brand-tag`**

打开 `src/pages/index/index.vue`，定位到：

```html
<view class="brand">
  <text class="brand-name">zplayer</text>
  <view class="brand-tag">MOBILE</view>
</view>
```

改成：

```html
<view class="brand">
  <text class="brand-name">zplayer</text>
</view>
```

- [ ] **Step 2: 改 `.home-header` padding**

定位 `.home-header` 样式块，现状：

```scss
.home-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12rpx 32rpx 16rpx;
  flex-shrink: 0;
}
```

改成（上下各 +4rpx）：

```scss
.home-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16rpx 32rpx 20rpx;
  flex-shrink: 0;
}
```

- [ ] **Step 3: 改 `.brand-name` + 删 `.brand-tag` 样式**

定位 `.brand-name` 样式块，现状：

```scss
.brand-name {
  font-size: 44rpx;
  font-weight: 800;
  color: var(--zy-text);
  letter-spacing: -0.5px;
}
```

改成：

```scss
.brand-name {
  font-size: 48rpx;
  font-weight: 700;
  color: var(--zy-text);
  letter-spacing: -0.6px;
}
```

然后**整段删除** `.brand-tag` 样式块（从 `@include` 块到闭合 `}`，包含 11 行样式）。

- [ ] **Step 4: H5 验证**

浏览器刷新（dev server HMR 应已自动刷新），看：
- 品牌区只剩 "zplayer" 字标，无 MOBILE 方框
- 标题比之前略大、字重略轻（更克制）
- header 整体上下多了 ~2px 呼吸

- [ ] **Step 5: Commit**

```bash
git add src/pages/index/index.vue
git commit -m "refactor(homepage): 删 MOBILE tag + header padding 微调

- 品牌区只剩 zplayer 字标,字号 44→48rpx,字重 800→700
- .home-header 上下 padding +4rpx
- 删除 .brand-tag 整段样式

headerHeight 动态测算自动跟 sticky offset,无测算逻辑改动"
```

---

## Task 2: Source pill 减重（②）

**Files:**
- Modify: `src/pages/index/index.vue` (style section)

**目标:** pill 边框从灰色改 accent 25%，底色从 10% 降到 6%，字重加 medium

- [ ] **Step 1: 改 `.source-pill` 样式**

定位 `.source-pill` 样式块，现状：

```scss
.source-pill {
  display: flex;
  align-items: center;
  gap: 6rpx;
  padding: 8rpx 20rpx;
  border-radius: 24rpx;
  border: 1rpx solid var(--zy-border);
  background: color-mix(in srgb, var(--zy-accent) 10%, transparent);
}
```

改成：

```scss
.source-pill {
  display: flex;
  align-items: center;
  gap: 6rpx;
  padding: 10rpx 24rpx;
  border-radius: 28rpx;
  border: 1rpx solid color-mix(in srgb, var(--zy-accent) 25%, transparent);
  background: color-mix(in srgb, var(--zy-accent) 6%, transparent);
}
```

- [ ] **Step 2: 改 `.source-pill-text` 样式（加 font-weight: 500）**

定位 `.source-pill-text` 样式块，现状：

```scss
.source-pill-text {
  font-size: 22rpx;
  color: var(--zy-accent);
  max-width: 140rpx;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
```

在 `font-size: 22rpx;` 下面加一行 `font-weight: 500;`（保持其它属性不动）：

```scss
.source-pill-text {
  font-size: 22rpx;
  font-weight: 500;
  color: var(--zy-accent);
  max-width: 140rpx;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
```

- [ ] **Step 3: H5 验证**

刷新浏览器看：
- pill 边框从灰色变 accent 色（绿/红/紫...随主题色变）
- 底色比之前更淡
- 文字更清晰（medium 字重）

切一个主题色（去"我的"页换色再回首页）确认 pill 跟着主题色变。

- [ ] **Step 4: Commit**

```bash
git add src/pages/index/index.vue
git commit -m "refactor(homepage): source pill 减重

- 边框从灰色 border 改 accent 色 25% 透明
- 底色从 10% 降到 6% accent
- padding 8→10rpx 上下、20→24rpx 左右(更大触控区)
- 文字加 font-weight: 500"
```

---

## Task 3: Icon 按钮白底化（③）

**Files:**
- Modify: `src/pages/index/index.vue` (template + style)

**目标:** icon 按钮从灰底圆改白底 + 极淡边框，跟 FilmCard/卡片材质统一；搜索和音乐 icon 尺寸统一

- [ ] **Step 1: 改 template — 统一两个 icon 的 size**

定位 template 里的两个 icon 按钮：

```html
<view v-if="isMusicEnabled" class="icon-btn" @tap="goToMusic">
  <wd-icon name="sound" size="20px" color="var(--zy-text)" />
</view>
<view class="icon-btn" @tap="goToSearch">
  <wd-icon name="search" size="22px" color="var(--zy-text)" />
</view>
```

把 search 的 `size="22px"` 改成 `size="20px"`（跟 music 统一）：

```html
<view v-if="isMusicEnabled" class="icon-btn" @tap="goToMusic">
  <wd-icon name="sound" size="20px" color="var(--zy-text)" />
</view>
<view class="icon-btn" @tap="goToSearch">
  <wd-icon name="search" size="20px" color="var(--zy-text)" />
</view>
```

- [ ] **Step 2: 改 `.icon-btn` 样式**

定位 `.icon-btn` 样式块，现状：

```scss
.icon-btn {
  width: 72rpx;
  height: 72rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: var(--zy-border);
}
```

改成：

```scss
.icon-btn {
  width: 72rpx;
  height: 72rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: var(--zy-bg-card);
  border: 1rpx solid var(--zy-border);
}
```

- [ ] **Step 3: H5 验证**

刷新看：
- 两个 icon 按钮从灰底圆变成白底 + 极淡边框
- 搜索/音乐两个 icon 视觉大小一致
- 跟下面 FilmCard 卡片材质统一（都是白底+边框）

- [ ] **Step 4: Commit**

```bash
git add src/pages/index/index.vue
git commit -m "refactor(homepage): icon 按钮白底化

- background 从 var(--zy-border) 改 var(--zy-bg-card) (灰→白)
- 加 1rpx 极淡边框跟 FilmCard 卡片材质统一
- 搜索/音乐 icon size 统一为 20px"
```

---

## Task 4: Grid + FilmCard + Skeleton 圆角间距（⑤）

**Files:**
- Modify: `src/pages/index/index.vue` (style)
- Modify: `src/components/FilmCard.vue` (style)

**目标:** 卡片圆角 12→16rpx 跟 my 页统一；grid gap/padding 加大；FilmCard 行高加大；skeleton 圆角必须跟真卡同步

- [ ] **Step 1: 改 `.film-grid` 样式（index.vue）**

定位 `.film-grid` 样式块，现状：

```scss
.film-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 16rpx;
  padding: 16rpx 28rpx;
}
```

改成：

```scss
.film-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 20rpx;
  padding: 20rpx 28rpx;
}
```

- [ ] **Step 2: 改 `.skeleton-card` 圆角（index.vue）**

定位 `.skeleton-card` 样式块，现状：

```scss
.skeleton-card {
  display: flex;
  flex-direction: column;
  border-radius: 12rpx;
  overflow: hidden;
  background: var(--zy-bg-card);
}
```

把 `border-radius: 12rpx;` 改成 `border-radius: 16rpx;`：

```scss
.skeleton-card {
  display: flex;
  flex-direction: column;
  border-radius: 16rpx;
  overflow: hidden;
  background: var(--zy-bg-card);
}
```

⚠️ 关键：必须跟 Step 4 的 `.film-card` 圆角同步，否则加载完成瞬间圆角会"跳一下"。

- [ ] **Step 3: 改 FilmCard 三个样式（FilmCard.vue）**

打开 `src/components/FilmCard.vue`，改 3 处：

**.film-card**：定位：

```scss
.film-card {
  display: flex;
  flex-direction: column;
  border-radius: 12rpx;
  overflow: hidden;
  background: var(--zy-bg-card);
  transition: transform 0.15s;
  ...
}
```

`border-radius: 12rpx;` → `border-radius: 16rpx;`

**.info**：定位：

```scss
.info {
  padding: 10rpx 12rpx 14rpx;
}
```

改成：

```scss
.info {
  padding: 12rpx 14rpx 16rpx;
}
```

**.name**：定位：

```scss
.name {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  font-size: 24rpx;
  font-weight: 500;
  color: var(--zy-text);
  line-height: 1.35;
}
```

`line-height: 1.35;` → `line-height: 1.4;`

- [ ] **Step 4: H5 验证**

刷新看：
- 卡片圆角明显变大（更圆，跟 my 页一致）
- 卡片之间间距变大
- 标题两行不挤
- 触发加载（切 tab / 下拉刷新）看 skeleton 圆角跟真卡一致（不"跳"）

- [ ] **Step 5: Commit**

```bash
git add src/pages/index/index.vue src/components/FilmCard.vue
git commit -m "refactor(homepage): 卡片圆角 + grid 间距加大

- .film-card 圆角 12→16rpx(跟 my 页 .section 一致)
- .skeleton-card 圆角 12→16rpx(必须跟 .film-card 同步)
- .film-grid gap 16→20rpx, padding 16→20rpx
- FilmCard .info padding 略加
- FilmCard .name line-height 1.35→1.4(两行不挤)"
```

---

## Task 5: Empty state 去光晕 + 修 CTA 对比度（⑥）

**Files:**
- Modify: `src/pages/index/index.vue` (style)

**目标:** 删 `.empty-icon-wrap::after` 的 blur 光晕（装饰性发光对工具 app 没必要）；empty-action 按钮背景从 `--zy-accent` 改 `--zy-accent-darker` 修 AA 对比度

- [ ] **Step 1: 删 `.empty-icon-wrap::after` 整个块**

定位 `.empty-icon-wrap` 样式块，现状：

```scss
.empty-icon-wrap {
  position: relative;
  margin-bottom: 32rpx;

  &::after {
    content: '';
    position: absolute;
    inset: -20rpx;
    border-radius: 50%;
    background: color-mix(in srgb, var(--zy-accent) 15%, transparent);
    filter: blur(20rpx);
  }
}
```

整段改成（只保留 position + margin）：

```scss
.empty-icon-wrap {
  position: relative;
  margin-bottom: 32rpx;
}
```

- [ ] **Step 2: 改 `.empty-action` 背景色**

定位 `.empty-action` 样式块，现状：

```scss
.empty-action {
  padding: 20rpx 64rpx;
  background: var(--zy-accent);
  border-radius: 48rpx;
}
```

`background: var(--zy-accent);` → `background: var(--zy-accent-darker);`：

```scss
.empty-action {
  padding: 20rpx 64rpx;
  background: var(--zy-accent-darker);
  border-radius: 48rpx;
}
```

⚠️ 理由：原配色 `#f5f5f5` 字 on `#10b981` 底 = **2.33:1**（WCAG AA 4.5:1 不达标），改 darker 后 = **5.68:1** ✓。对全部 8 主题色都达标（`* 0.6` 暗化后 #f5f5f5 字对比度都 ≥ 4.8:1）。

- [ ] **Step 3: H5 验证**

**先验证有数据源时的首页不显示 empty state**（改的是 `.home-empty`，只在无数据源时显示）。

要测 empty state：去"我的"页删掉所有数据源（或临时改 store）→ 回首页。

看：
- 主页空状态：icon 周围没那个模糊光晕了，干净
- "去配置"按钮背景比之前深一档（dark green 不是亮 green），文字更清晰

**测完恢复数据源**（把 store 改回去或重新添加）。

- [ ] **Step 4: Commit**

```bash
git add src/pages/index/index.vue
git commit -m "refactor(homepage): empty state 去光晕 + 修 CTA 对比度

- 删 .empty-icon-wrap::after 的 blur(20rpx) 光晕
- .empty-action 背景从 --zy-accent 改 --zy-accent-darker
  原因: 原 #f5f5f5 字 on #10b981 底 = 2.33:1 不达 WCAG AA
  改后 = 5.68:1 达标,8 主题色 * 0.6 暗化后都 >= 4.8:1"
```

---

## Task 6: 最终验证

**目的:** 跑 spec 的 5 步验证清单 + 8 主题色全切一遍 + 真机验

- [ ] **Step 1: H5 全清单验证**

打开首页，逐条对照：

- [ ] header padding 上下多了 ~2px 呼吸感
- [ ] 品牌区只剩 "zplayer"（无 MOBILE tag）
- [ ] Source pill 边框/底色都是 accent 色
- [ ] 两个 icon 按钮白底 + 极淡边框
- [ ] 卡片圆角明显比之前大
- [ ] 卡片间距比之前宽
- [ ] 标题两行不挤
- [ ] skeleton 圆角跟真卡一致（切 tab 触加载时验证）
- [ ] empty state 无光晕、按钮底色更深

- [ ] **Step 2: 8 主题色全切一遍**

去"我的"页 → 主题色 → 依次选 8 个色（amber/blue/green/orange/pink/purple/red/teal），回首页看：

- [ ] Source pill 边框/底色跟着主题色变
- [ ] tabs 下划线跟着主题色变
- [ ] empty-action 按钮背景跟着主题色变（且文字仍清晰）

任一项不变色 = 主题色绑定断了，需排查（极小概率，但验一下）。

- [ ] **Step 3: 检查 z-paging 高度**

- [ ] 上下滚动首页列表，列表区不溢出（没把原生 tabBar 顶穿）
- [ ] sticky tabs 紧贴 header 下方（`headerHeight` 动态测算对）
- [ ] 切不同 tab，海报正常加载、刷新正常

- [ ] **Step 4: 不在浏览器验的范围（提醒用户做）**

以下需要真机：
- APP-VUE 真机看 icon 白底 + source pill accent 边框渲染正常（`color-mix` 在老 webview 兼容性）
- APP-VUE 真机看 sticky tabs 在 native 滚动下的行为

用户在 HBuilderX 真机跑一遍确认无异常。

- [ ] **Step 5: 不 commit**

最终验证不产生代码改动。如果 Step 1-3 发现问题，回到对应 Task 修，单独 commit。

---

## 总结

| 任务 | 改动 | commit |
|---|---|---|
| Task 0 | (基线) | 不 commit |
| Task 1 | ⓪+① header padding + 删 MOBILE | 1 commit |
| Task 2 | ② source pill 减重 | 1 commit |
| Task 3 | ③ icon 白底 + 尺寸统一 | 1 commit |
| Task 4 | ⑤ grid + FilmCard + skeleton 圆角间距 | 1 commit |
| Task 5 | ⑥ empty 去光晕 + 修 CTA 对比度 | 1 commit |
| Task 6 | 最终验证 | 不 commit |

**共 5 个 commit，每个独立可 revert。**

如果任何 Task 的 H5 验证发现问题，先在该 Task 修完再 commit，不要把坏 commit 留下。
