# ZPlayer 推广页面（Landing Site）

**日期**：2026-08-26
**状态**：spec（已设计 → 待用户 review → 出实施 plan）
**目标 URL**：`https://zardlove1991.github.io/zplayer-release/`（GitHub Pages，从 `zardlove1991/zplayer-release` 仓库 gh-pages 分支）

> **范围限定**：本 spec 只覆盖 **MVP 推广页**（5 个 section + 中英双语 + GitHub Pages 部署到 zplayer-release 仓库），不涉及真实截图替换、英文文案校对、自定义域名等后续工作。

---

## 1. 背景

当前 zplayer 仓库（[README.md](../../README.md)）有完整的业务功能（视频/音乐/小说/漫画/直播 + 跨端 monorepo），但**没有任何对外的推广页面**：

- README 偏工程文档视角，没有面向终端用户的"产品介绍"
- 没有 hero 页、没有视觉化的功能展示、没有下载入口
- 用户/贡献者第一次访问仓库时，**只能通过 README 字面描述理解产品**，缺少直观感知

参考 `https://zcode.z.ai/cn` 这类工具型 SaaS 的 marketing site 模板，做一个 MVP 推广页：

1. **产品定位可视化**：让访问者 30 秒内理解「跨端媒体工作台」是什么
2. **下载入口**：移动端 APK / 桌面端 dmg/exe 直链到 GitHub Releases
3. **GitHub 导流**：CTA 引流到主仓库，提升 Star 数
4. **国际化**：中文（默认）+ 英文（GitHub 国际用户）

## 2. 目标 + 范围

### 2.1 目标

1. 在 zplayer monorepo 根下新增 `apps/landing` 包（Astro 静态站点），5 个 section + 中英双语
2. 接入 `turbo.json` 流水线，与现有 mobile/desktop 构建并行
3. 通过 GitHub Actions 自动构建，产物推送到 `zardlove1991/zplayer-release` 仓库的 `gh-pages` 分支，由该仓库的 GitHub Pages 部署
4. 验证 MVP 可访问，作为可扩展基础

### 2.2 在范围内

- 新建 `apps/landing` 包：Astro 4.x + 静态构建 + i18n（zh/en）
- 5 个 section：Hero / Features / Platforms / Screenshots / Footer
- 中英双语（中文默认无前缀，英文 `/en/` 子路径）
- GitHub Actions workflow：push main 触发 → build landing → `peaceiris/actions-gh-pages@v4` 推产物到 `zardlove1991/zplayer-release` 仓库 `gh-pages` 分支
- `zplayer-release` 仓库 GitHub Pages 设置：Source = gh-pages 分支 / / (root)，URL = `https://zardlove1991.github.io/zplayer-release/`
- 占位资源：截图用 SVG 占位框；icon 用内联 SVG；字体走 `@fontsource/inter` 离线打包

### 2.3 不在范围内（留后续工作）

- **真实截图替换**：占位 SVG → 用户后续提供真实截图，存到 `apps/landing/src/assets/screenshots/`
- **英文文案校对**：初版机器翻译 + 用户后续润色
- **自定义域名**：CNAME + DNS 切换（之后要切单独走 spec）
- **SEO/Analytics**：sitemap / robots.txt / Google Analytics 接入
- **暗色模式切换按钮**：当前走 `prefers-color-scheme` 自动，用户手动切换按钮留后续
- **CMS / Strapi 接入**：文案硬编码 TS 对象，后期要 CMS 化走单独 spec

## 3. 现状盘点

### 3.1 仓库结构基线

- **Monorepo**：`turbo.json` + `pnpm-workspace.yaml`（`packages: [apps/*, packages/*]`）
- **现有 apps**：`apps/mobile`（uni-app + Vue 3）、`apps/desktop`（Electron + Vue 3）
- **现有 packages**：`packages/shared`（业务层）、`packages/m3u8-strip`（m3u8 算法）
- **CI/CD**：已有 `.github/workflows/release.yml`（桌面端发布到 `zplayer-release` 仓库的 GitHub Releases），新增 `deploy-landing.yml` 复用同样的 PAT (`secrets.RELEASE_REPO_TOKEN`)
- **仓库可见性（双仓库架构）**：
  - **`zardlove1991/zplayer`**（私有主仓库）：业务代码 + GitHub Actions workflow，不对外公开
  - **`zardlove1991/zplayer-release`**（公开发布仓库）：只放用户需要的发布产物（桌面端 release assets + landing 静态产物）
- **发布仓库**：`zardlove1991/zplayer-release`（公开），landing 产物推到该仓库的 `gh-pages` 分支，桌面端产物推到 GitHub Releases
- **部署平台**：GitHub Pages（`zplayer-release` 仓库的 Pages，公开仓库所以可服务）

### 3.2 Turborepo 现状

`turbo.json` 已有任务：`dev`、`build`、`build:h5`、`build:app`、`build:win`、`build:mac`、`build:shared`、`lint`、`typecheck`、`test`。需要新增 `build:landing`。

### 3.3 双仓库架构

| 仓库 | 可见性 | 角色 | 内容 |
|------|--------|------|------|
| `zardlove1991/zplayer` | **私有** | 主开发仓库 | mobile / desktop / shared / m3u8-strip / landing 源文件 + GitHub Actions workflow |
| `zardlove1991/zplayer-release` | **公开** | 发布产物仓库 | 桌面端 release assets（dmg/exe）+ landing 静态产物（gh-pages 分支）+ GitHub Pages 服务 |

**为什么是双仓库**：
- 业务代码 / 测试 / 内部文档**不公开**（私有主仓）
- 用户需要的产物（安装包 + 推广页面）**公开可访问**（公开发布仓）
- 这是开源项目常见的"私有开发 + 公开发布"模式

**GitHub Actions 跨仓库操作**：
- 私有仓库的 workflow 用 PAT (`secrets.RELEASE_REPO_TOKEN`) 推送到公开仓库的 gh-pages 分支
- PAT 权限要求：`workflow` scope（已有，release.yml 在用说明够用）

## 4. 设计方案

### 4.1 包结构

```
zplayer/
├── apps/
│   ├── mobile/                   # 现有，不动
│   ├── desktop/                  # 现有，不动
│   └── landing/                  # 🆕 新建（Astro 静态站点）
│       ├── astro.config.mjs      # base: '/zplayer/', i18n: zh(default) + en
│       ├── package.json          # name: '@zplayer/landing'
│       ├── tsconfig.json         # extends 根 tsconfig.base.json
│       ├── src/
│       │   ├── pages/
│       │   │   ├── index.astro           # 中文默认页
│       │   │   └── en/index.astro        # 英文版
│       │   ├── components/
│       │   │   ├── Hero.astro
│       │   │   ├── Features.astro
│       │   │   ├── Platforms.astro
│       │   │   ├── Screenshots.astro
│       │   │   └── Footer.astro
│       │   ├── i18n/
│       │   │   ├── zh.ts                 # 中文文案对象
│       │   │   └── en.ts                 # 英文文案对象
│       │   ├── layouts/
│       │   │   └── BaseLayout.astro      # 含 <head>、导航、页脚插槽
│       │   └── styles/
│       │       └── global.css            # CSS 变量 + 全局样式
│       └── public/
│           ├── favicon.svg
│           └── og-image.svg              # 社交分享卡（1280x640）
└── turbo.json                    # 🆕 新增 build:landing 任务
```

### 4.2 i18n 路由

```
/              →  zh（中文，默认）
/en/           →  en（英文）
/404           →  Astro 默认 404
```

`astro.config.mjs` i18n 配置：

```js
i18n: {
  defaultLocale: 'zh',
  locales: ['zh', 'en'],
  routing: { prefixDefaultLocale: false },  // 中文无前缀（SEO 更友好）
}
```

### 4.3 5 个 Section 内容

| # | Section | 内容 | 设计要点 |
|---|---------|------|---------|
| 1 | **Hero** | 一句话口号「跨端媒体工作台」+ 副标题「统一驱动移动端与桌面端」+ 两个 CTA（GitHub Star / 下载 APK） | 大字号 `clamp(2.5rem, 6vw, 4.5rem)` + 渐变背景 + 浮动 logo 动效 |
| 2 | **Features** | 视频/音乐/小说/漫画/直播 5 个特性卡片 | 3×2 网格（移动端 1 列），hover 抬升 |
| 3 | **Platforms** | 移动端 / 桌面端两栏并列，每栏有平台 logo + 状态徽章 + 下载按钮 | 移动端 → GitHub Releases APK；桌面端 → GitHub Releases dmg/exe |
| 4 | **Screenshots** | 4-6 张应用截图横滑轮播（先用 SVG 占位框 + 「移动端主界面」类文字） | 横向滚动 + 自动 5s 切换 + 拖拽手势（移动端） |
| 5 | **Footer** | GitHub 链接 + 文档链接 + License + 版权 | 简洁 4 列布局 |

### 4.4 文案结构

`src/i18n/zh.ts` 和 `en.ts` 用纯对象导出，每节一个 key：

```ts
// zh.ts
export default {
  hero: {
    title: '跨端媒体工作台',
    subtitle: '用一套业务层驱动移动端和桌面端',
    cta_primary: 'GitHub Star',
    cta_secondary: '下载 APK',
  },
  features: {
    title: '核心能力',
    items: [
      { icon: 'video', title: '视频', desc: 'CMS 多源、HLS/FLV/MP4 播放、缓存与广告过滤' },
      { icon: 'music', title: '音乐', desc: '榜单、歌单、歌手、专辑、跨源搜索' },
      { icon: 'book', title: '小说', desc: '规则书源、书架、阅读历史、TXT/EPUB 导出' },
      { icon: 'comic', title: '漫画', desc: '分类、排行、书架、章节级离线缓存' },
      { icon: 'live', title: '直播', desc: 'M3U 订阅、XMLTV 节目单、EPG 定位' },
    ],
  },
  platforms: {
    title: '多端支持',
    mobile: { name: '移动端', os: 'Android', status: 'beta', download: '下载 APK' },
    desktop: { name: '桌面端', os: 'Windows / macOS / Linux', status: 'alpha', download: '下载安装包' },
  },
  screenshots: { title: '界面预览' },
  footer: {
    github: 'GitHub 仓库',
    docs: '使用文档',
    license: '开源协议',
    copyright: '© 2026 ZPlayer',
  },
}
```

英文版用同结构，**初版机器翻译 + 后续用户校对**。

### 4.5 视觉系统

**设计哲学**：zcode.z.ai 是冷色调 + 紫色渐变 + 几何动效。zplayer 是**媒体工具**，调性偏「科技感但温暖」，用 **深色为主 + 单色高亮**，克制不轰炸。

#### 配色（CSS 变量）

```css
:root {
  /* Light mode（默认）*/
  --bg-primary: #ffffff;
  --bg-secondary: #f7f8fa;
  --text-primary: #1a1d23;
  --text-secondary: #5b6471;
  --accent: #6366f1;       /* 靛蓝，与 wot-design-uni 主色对齐 */
  --accent-hover: #4f46e5;
  --border: #e5e7eb;
}

@media (prefers-color-scheme: dark) {
  :root {
    --bg-primary: #0d0f12;
    --bg-secondary: #16191e;
    --text-primary: #f3f4f6;
    --text-secondary: #9ca3af;
    --border: #2a2d33;
  }
}
```

#### 字体

- 主字体：`Inter`（英文）+ `PingFang SC` / `system-ui`（中文），通过 `@fontsource/inter` 离线打包
- Hero 字号：`clamp(2.5rem, 6vw, 4.5rem)`（响应式）
- 正文：`1rem / 1.6 line-height`

#### 动效（克制）

- Hero 入场：标题从下方淡入 + 文字逐字浮现（`IntersectionObserver` + CSS animation）
- Features 卡片：滚动到视口时逐个 fade-up（stagger 80ms）
- Screenshots 轮播：自动 5s 切换 + 拖拽手势（移动端）
- 全局 transition：`200ms cubic-bezier(0.4, 0, 0.2, 1)`

#### 布局

- 桌面端最大宽度：`1200px` 居中
- 移动端断点：`< 768px` 改为单列
- Section 间距：`120px`（桌面）/ `80px`（移动）
- 圆角统一：`12px`

#### 技术选型

- **不用 UI 框架**（不引 Element Plus / Naive UI / Tailwind）
- **不用 Tailwind**：landing 包**不引入**项目 Tailwind，避免 monorepo 包级污染
- **少量 JS**：动效用原生 IntersectionObserver + CSS animation class toggle
- **Icon**：内联 SVG（按需写，不引图标库）

### 4.6 部署链路（GitHub Actions → zplayer-release 仓库 gh-pages 分支）

**部署架构**：

- 主仓库 `zardlove1991/zplayer`：源文件 + GitHub Actions workflow
- 发布仓库 `zardlove1991/zplayer-release`：landing 产物 + GitHub Pages 服务
- 触发：主仓库 `main` 分支 push（`apps/landing/**` 变更时）
- 流程：build landing → peaceiris/actions-gh-pages@v4 推产物到 `zplayer-release` 仓库的 `gh-pages` 分支 → GitHub Pages 服务 gh-pages 分支

**复用现有 release.yml 模式**：

- 用同一个 PAT `secrets.RELEASE_REPO_TOKEN`（已有，跨仓库操作权限）
- 部署到 `zardlove1991/zplayer-release` 仓库（与桌面端发布同目标仓库，分支不冲突：桌面端用 GitHub Releases / landing 用 gh-pages 分支）

#### GitHub Actions workflow

`.github/workflows/deploy-landing.yml`：

```yaml
name: Deploy Landing

on:
  push:
    branches: [main]
    paths:
      - 'apps/landing/**'
      - 'apps/landing/package.json'
      - 'pnpm-lock.yaml'
      - '.github/workflows/deploy-landing.yml'
  workflow_dispatch:

concurrency:
  group: deploy-landing
  cancel-in-progress: true

jobs:
  build-and-deploy:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    permissions:
      contents: write

    steps:
      - name: Checkout
        uses: actions/checkout@v4

      - name: Setup pnpm
        uses: pnpm/action-setup@v4
        with:
          version: 9

      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: 20
          cache: 'pnpm'

      - name: Install dependencies
        run: pnpm install --frozen-lockfile

      - name: Build landing
        working-directory: apps/landing
        run: pnpm build

      - name: Deploy to zplayer-release gh-pages branch
        uses: peaceiris/actions-gh-pages@v4
        with:
          # 复用 release.yml 的 PAT 跨仓库推送到 zardlove1991/zplayer-release
          github_token: ${{ secrets.RELEASE_REPO_TOKEN }}
          # 推送到 zplayer-release 仓库的 gh-pages 分支
          repository: zardlove1991/zplayer-release
          ref: refs/heads/gh-pages
          publish_dir: ./apps/landing/dist
          keep_files: false
          force_orphan: true
```

#### zplayer-release 仓库 GitHub Pages 设置（人工一次）

进入 `zardlove1991/zplayer-release` 仓库 → Settings → Pages：

- Source: `Deploy from a branch`
- Branch: `gh-pages`
- Folder: `/ (root)`
- Custom domain：暂时留空

#### Astro 配置（base path）

`apps/landing/astro.config.mjs`：

```js
import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://zardlove1991.github.io',
  base: '/zplayer-release/',  // GitHub Pages 子路径：<username>.github.io/zplayer-release/
  output: 'static',
  build: {
    assets: '_assets',
  },
  i18n: {
    defaultLocale: 'zh',
    locales: ['zh', 'en'],
    routing: { prefixDefaultLocale: false },
  },
});
```

## 5. Turborepo 集成

`turbo.json` 新增 `build:landing` 任务：

```json
{
  "tasks": {
    "build:landing": {
      "dependsOn": ["^build"],
      "outputs": ["dist/**"]
    }
  }
}
```

根目录 `package.json` scripts 新增：

```json
{
  "scripts": {
    "dev:landing": "pnpm --filter @zplayer/landing dev",
    "build:landing": "turbo run build:landing"
  }
}
```

## 6. 验收标准（DoD）

### 6.1 功能验收

| # | 项 | 验证方式 |
|---|----|---------|
| 1 | 本地 `pnpm dev:landing` 启动，`http://localhost:4321` 看到中文页 | 浏览器/curl |
| 2 | `http://localhost:4321/en/` 切到英文版，所有 UI 文案英文显示 | 浏览器 |
| 3 | Hero / Features / Platforms / Screenshots / Footer 5 个 section 全部渲染，无 404 资源 | DevTools Network |
| 4 | 系统暗色模式下页面自动切换配色 | 系统设置切换 |
| 5 | 移动端宽度（<768px）布局降为单列，无横向滚动条 | DevTools Responsive |
| 6 | `pnpm build:landing` 构建成功，产物在 `apps/landing/dist/` | CLI |

### 6.2 部署验收

| # | 项 | 验证方式 |
|---|----|---------|
| 7 | push 到 main 后 GitHub Actions 触发 `Deploy Landing` workflow | GitHub Actions 列表 |
| 8 | workflow 全绿，`peaceiris/actions-gh-pages` 推 `gh-pages` 分支到 `zardlove1991/zplayer-release` 成功 | Actions logs |
| 9 | `https://zardlove1991.github.io/zplayer-release/` 访问到中文页 | 浏览器 |
| 10 | `https://zardlove1991.github.io/zplayer-release/en/` 访问到英文页 | 浏览器 |
| 11 | `zardlove1991/zplayer-release` 仓库 Settings → Pages：Source = gh-pages 分支 / / (root) | Settings → Pages |

### 6.3 后续可替换（**非本次 DoD**）

- 截图占位 SVG → 用户后续补真实截图（流程：截图存到 `apps/landing/src/assets/screenshots/` → 在 `Screenshots.astro` 替换数组内容）
- 英文文案机器翻译 → 用户校对
- Hero 文案 → 用户调优
- 自定义域名 → 后续单独走

### 6.4 失败回退

- Actions 失败：去 `zardlove1991/zplayer-release` 仓库 gh-pages 分支历史 revert；或重新触发 workflow_dispatch
- base path 写错：`apps/landing/astro.config.mjs` 改 `base` 字段重推
- i18n 路由坏了：保留 `src/pages/index.astro`（中文），加 `src/pages/en/index.astro`（英文），避开 i18n 配置 fallback 到纯文件路由

## 7. 不在范围（明确排除）

| 项 | 原因 |
|----|------|
| 后端服务 / API | landing 是纯静态，不引入 |
| 用户系统 / 评论 | MVP 无 |
| 动态博客 / CMS | 文案硬编码 TS 对象 |
- 真实截图 | 用户后续补充
- 英文文案润色 | 用户后续校对
- 自定义域名 | 后续 spec
- SEO 优化（sitemap/robots/OG meta） | 后续 spec
- Analytics 接入 | 后续 spec

## 8. 风险与缓解

| 风险 | 缓解 |
|------|------|
| `peaceiris/actions-gh-pages` 的 `repository` + `ref` 跨仓库配置不生效 | 优先使用 `repository: owner/repo` + `ref: refs/heads/gh-pages`；若不工作改用 `personal_token` + 手动 `git push` |
| `secrets.RELEASE_REPO_TOKEN` 没 `workflow` 权限导致 push gh-pages 失败 | 确认 PAT 勾选 `workflow` scope（已有 release.yml 在用说明应该够了）；失败时加 `permissions: contents: write` + `pages: write` |
| `zplayer-release` 仓库已有桌面端 release assets（dmg/exe）与 landing gh-pages 分支不冲突 | gh-pages 是独立分支，不影响 GitHub Releases（tag-based）；两者共存 |
| landing 推 gh-pages 与桌面端 release.yml 同时跑导致 `zplayer-release` 仓库并发 push | release.yml 用 GitHub Releases API（不是 git push），不冲突 |
| pnpm-lock.yaml 冲突（landing 新增会让 lock 文件变更大） | 在 PR 中单独提交 lock 文件变更，避免跟其他 PR 冲突 |
| i18n 路由 + Astro 静态资源 base path 互动陷阱 | 验证清单第 6.2 项第 9/10 项重点检查 |

## 9. 实施分阶段（给 writing-plans 参考）

实施时分 4 个阶段：

1. **包骨架**：`apps/landing/` 目录 + `package.json` + `astro.config.mjs` + `tsconfig.json` + `BaseLayout.astro`，跑通 `pnpm dev:landing` 看到空页
2. **Section 实现**：5 个组件 + i18n 文件 + 全局样式，本地验证 6.1 的 1-6 项
3. **Turbo 集成**：根 `package.json` + `turbo.json` 改 `build:landing`，`pnpm build:landing` 跑通
4. **部署**：`.github/workflows/deploy-landing.yml` workflow 文件 + `zplayer-release` 仓库 GitHub Pages 设置（人工一次），验证 6.2 的 7-11 项

---

**待用户确认**：
- 5 个 section 是否覆盖了想展示的内容
- Hero 文案「跨端媒体工作台 / 统一驱动移动端和桌面端」是否需要调整