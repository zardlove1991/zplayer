# ZPlayer 推广页面（Landing Site）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 zplayer monorepo 新增 `apps/landing` 包（Astro 静态站点），5 个 section 中英双语，通过 GitHub Actions 构建后产物推到 `zardlove1991/zplayer-release` 仓库的 `gh-pages` 分支，由该仓库的 GitHub Pages 部署。

**Architecture:** 单包静态构建（Astro 4.x + 原生 CSS），不引入任何项目共享依赖（landing 不引 `@zplayer/shared`）；base path `/zplayer-release/`（部署到 `<username>.github.io/zplayer-release/`）+ peaceiris/actions-gh-pages@v4 跨仓库推送产物到 `zardlove1991/zplayer-release` 仓库的 `gh-pages` 分支。

> **双仓库架构**：私有主仓库 `zardlove1991/zplayer`（业务代码 + workflow）→ 公开发布仓库 `zardlove1991/zplayer-release`（landing 静态 + 桌面端 release）。PAT 跨仓库操作复用 release.yml 已有的 `secrets.RELEASE_REPO_TOKEN`。

**Tech Stack:** Astro 4.x, @astrojs/check（typescript 校验）, @fontsource/inter（字体）, peaceiris/actions-gh-pages@v4（跨仓库推 gh-pages）

**Spec:** [`docs/superpowers/specs/2026-08-26-zplayer-landing-design.md`](../specs/2026-08-26-zplayer-landing-design.md)

---

## 文件结构总览

```
zplayer/
├── apps/landing/                           # 🆕 本计划创建
│   ├── package.json                        # Task 1
│   ├── astro.config.mjs                    # Task 1
│   ├── tsconfig.json                       # Task 1
│   ├── .gitignore                          # Task 1
│   ├── README.md                           # Task 12
│   ├── public/
│   │   ├── favicon.svg                     # Task 1
│   │   └── og-image.svg                    # Task 11
│   ├── src/
│   │   ├── env.d.ts                        # Task 1
│   │   ├── styles/global.css               # Task 2
│   │   ├── i18n/types.ts                   # Task 3
│   │   ├── i18n/zh.ts                      # Task 3
│   │   ├── i18n/en.ts                      # Task 3
│   │   ├── layouts/BaseLayout.astro        # Task 2
│   │   ├── components/Hero.astro           # Task 4
│   │   ├── components/Features.astro       # Task 5
│   │   ├── components/Platforms.astro      # Task 6
│   │   ├── components/Screenshots.astro    # Task 7
│   │   ├── components/Footer.astro         # Task 8
│   │   ├── components/icons/               # Task 4-8 沿途创建
│   │   │   ├── IconVideo.astro
│   │   │   ├── IconMusic.astro
│   │   │   ├── IconBook.astro
│   │   │   ├── IconComic.astro
│   │   │   └── IconLive.astro
│   │   └── pages/
│   │       ├── index.astro                 # Task 9（中文默认）
│   │       └── en/index.astro              # Task 9（英文）
├── .github/workflows/
│   └── deploy-landing.yml                  # Task 11
├── turbo.json                              # Task 10
└── package.json                            # Task 10
```

**12 个 Task 分 4 阶段：**
- 阶段 1（Task 1-2）：包骨架 + 基础样式
- 阶段 2（Task 3-9）：i18n + 5 个 section + 路由
- 阶段 3（Task 10）：Turbo 集成
- 阶段 4（Task 11-12）：GitHub Actions workflow + README

---

## Task 1: 包骨架 + 最小可运行

**Files:**
- Create: `apps/landing/package.json`
- Create: `apps/landing/astro.config.mjs`
- Create: `apps/landing/tsconfig.json`
- Create: `apps/landing/.gitignore`
- Create: `apps/landing/src/env.d.ts`
- Create: `apps/landing/public/favicon.svg`
- Create: `apps/landing/src/pages/index.astro`（最小占位）

- [ ] **Step 1: 创建 `apps/landing/package.json`**

```json
{
  "name": "@zplayer/landing",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "astro dev",
    "start": "astro dev",
    "build": "astro check && astro build",
    "preview": "astro preview",
    "astro": "astro"
  },
  "dependencies": {
    "astro": "^4.16.0",
    "@fontsource/inter": "^5.1.0"
  },
  "devDependencies": {
    "@astrojs/check": "^0.9.4",
    "typescript": "^5.6.0"
  }
}
```

- [ ] **Step 2: 创建 `apps/landing/astro.config.mjs`**

> ⚠️ **重要**：把 `zardlove1991` 占位符替换为实际 GitHub 用户名。在 Task 12 之前务必从用户获取。

```js
// @ts-check
import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://zardlove1991.github.io',
  base: '/zplayer-release/',  // GitHub Pages 子路径: zardlove1991.github.io/zplayer-release/
  output: 'static',
  build: {
    assets: '_assets',
  },
  i18n: {
    defaultLocale: 'zh',
    locales: ['zh', 'en'],
    routing: { prefixDefaultLocale: false },
  },
  server: {
    port: 4321,
    host: true,
  },
});
```

- [ ] **Step 3: 创建 `apps/landing/tsconfig.json`**

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "baseUrl": ".",
    "paths": {
      "@/*": ["src/*"],
      "@components/*": ["src/components/*"],
      "@i18n/*": ["src/i18n/*"],
      "@layouts/*": ["src/layouts/*"]
    }
  },
  "include": ["src/**/*", "src/env.d.ts"],
  "exclude": ["dist", "node_modules"]
}
```

- [ ] **Step 4: 创建 `apps/landing/.gitignore`**

```
dist/
.astro/
node_modules/
.DS_Store
*.log
.env
.env.local
```

- [ ] **Step 5: 创建 `apps/landing/src/env.d.ts`**

```typescript
/// <reference path="../.astro/types.d.ts" />
/// <reference types="astro/client" />
```

- [ ] **Step 6: 创建 `apps/landing/public/favicon.svg`**

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <rect width="32" height="32" rx="8" fill="#6366f1"/>
  <path d="M11 9 L23 16 L11 23 Z" fill="#fff"/>
</svg>
```

- [ ] **Step 7: 创建 `apps/landing/src/pages/index.astro`（最小占位）**

```astro
---
// 中文默认页占位（Task 9 替换为完整实现）
---

<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <title>ZPlayer</title>
  </head>
  <body>
    <main>
      <h1>ZPlayer</h1>
      <p>跨端媒体工作台</p>
    </main>
  </body>
</html>
```

- [ ] **Step 8: 安装依赖并启动 dev server 验证**

```bash
pnpm install
pnpm --filter @zplayer/landing dev
```

Expected: dev server 起在 `http://localhost:4321/zplayer-release/`，浏览器看到 "ZPlayer / 跨端媒体工作台"。

> ⚠️ Astro 在 `base: '/zplayer-release/'` 配置下 dev server 也会带上 base path，所以访问 `http://localhost:4321/zplayer-release/`，不是 `http://localhost:4321/`。

- [ ] **Step 9: 验证 build 命令可跑**

```bash
pnpm --filter @zplayer/landing build
```

Expected: 在 `apps/landing/dist/` 生成静态文件，无错误。

- [ ] **Step 10: 提交**

```bash
git add apps/landing/
git commit -m "feat(landing): 新增 @zplayer/landing 包骨架（Astro 静态构建）"
```

---

## Task 2: 全局样式 + BaseLayout

**Files:**
- Create: `apps/landing/src/styles/global.css`
- Create: `apps/landing/src/layouts/BaseLayout.astro`

- [ ] **Step 1: 创建 `apps/landing/src/styles/global.css`**

```css
/* Fontsource Inter */
@import '@fontsource/inter/400.css';
@import '@fontsource/inter/500.css';
@import '@fontsource/inter/600.css';
@import '@fontsource/inter/700.css';
@import '@fontsource/inter/900.css';

/* CSS 变量 */
:root {
  --bg-primary: #ffffff;
  --bg-secondary: #f7f8fa;
  --text-primary: #1a1d23;
  --text-secondary: #5b6471;
  --accent: #6366f1;
  --accent-hover: #4f46e5;
  --border: #e5e7eb;
  --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.05);
  --shadow-md: 0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -2px rgba(0, 0, 0, 0.1);
  --shadow-lg: 0 10px 15px -3px rgba(0, 0, 0, 0.1), 0 4px 6px -4px rgba(0, 0, 0, 0.1);
  --radius: 12px;
  --transition: 200ms cubic-bezier(0.4, 0, 0.2, 1);
  --max-width: 1200px;
  --section-spacing: 120px;
}

@media (prefers-color-scheme: dark) {
  :root {
    --bg-primary: #0d0f12;
    --bg-secondary: #16191e;
    --text-primary: #f3f4f6;
    --text-secondary: #9ca3af;
    --border: #2a2d33;
    --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.3);
    --shadow-md: 0 4px 6px -1px rgba(0, 0, 0, 0.4), 0 2px 4px -2px rgba(0, 0, 0, 0.4);
    --shadow-lg: 0 10px 15px -3px rgba(0, 0, 0, 0.5), 0 4px 6px -4px rgba(0, 0, 0, 0.5);
  }
}

/* Reset */
*, *::before, *::after {
  box-sizing: border-box;
  margin: 0;
  padding: 0;
}

html {
  font-family: 'Inter', 'PingFang SC', system-ui, -apple-system, sans-serif;
  font-size: 16px;
  line-height: 1.6;
  scroll-behavior: smooth;
  -webkit-text-size-adjust: 100%;
}

body {
  background-color: var(--bg-primary);
  color: var(--text-primary);
  transition: background-color var(--transition), color var(--transition);
  min-height: 100vh;
}

img, svg {
  display: block;
  max-width: 100%;
}

a {
  color: var(--accent);
  text-decoration: none;
  transition: color var(--transition);
}

a:hover {
  color: var(--accent-hover);
}

button {
  cursor: pointer;
  font-family: inherit;
}

/* Container */
.container {
  max-width: var(--max-width);
  margin: 0 auto;
  padding: 0 24px;
}

/* Section spacing */
.section {
  padding: var(--section-spacing) 0;
}

@media (max-width: 768px) {
  :root {
    --section-spacing: 80px;
  }
  .container {
    padding: 0 16px;
  }
}

/* 滚动入场动效 */
.fade-up {
  opacity: 0;
  transform: translateY(20px);
  transition: opacity 600ms var(--transition), transform 600ms var(--transition);
}

.fade-up.is-visible {
  opacity: 1;
  transform: translateY(0);
}
```

- [ ] **Step 2: 创建 `apps/landing/src/layouts/BaseLayout.astro`**

```astro
---
import '../styles/global.css';

interface Props {
  title: string;
  description: string;
  lang: 'zh' | 'en';
}

const { title, description, lang } = Astro.props;
const baseUrl = import.meta.env.BASE_URL;
---

<!doctype html>
<html lang={lang === 'zh' ? 'zh-CN' : 'en'}>
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="description" content={description} />
    <meta property="og:title" content={title} />
    <meta property="og:description" content={description} />
    <meta property="og:type" content="website" />
    <link rel="icon" type="image/svg+xml" href={`${baseUrl}favicon.svg`} />
    <title>{title}</title>
    <!-- 滚动入场 IntersectionObserver -->
    <script is:inline>
      document.addEventListener('DOMContentLoaded', () => {
        const observer = new IntersectionObserver(
          (entries) => {
            entries.forEach((entry) => {
              if (entry.isIntersecting) {
                entry.target.classList.add('is-visible');
                observer.unobserve(entry.target);
              }
            });
          },
          { threshold: 0.1, rootMargin: '0px 0px -50px 0px' }
        );
        document.querySelectorAll('.fade-up').forEach((el) => observer.observe(el));
      });
    </script>
  </head>
  <body>
    <slot />
  </body>
</html>
```

- [ ] **Step 3: 修改 `apps/landing/src/pages/index.astro` 验证布局**

```astro
---
import BaseLayout from '../layouts/BaseLayout.astro';
---

<BaseLayout title="ZPlayer - 跨端媒体工作台" description="ZPlayer 是一个跨端媒体工作台，聚合视频、音乐、小说、漫画、直播源。" lang="zh">
  <main class="section">
    <div class="container">
      <h1>ZPlayer</h1>
      <p class="fade-up">测试 BaseLayout + 全局样式</p>
    </div>
  </main>
</BaseLayout>
```

- [ ] **Step 4: 启动 dev 验证**

```bash
pnpm --filter @zplayer/landing dev
```

Expected:
- `http://localhost:4321/zplayer-release/` 看到 h1 + 段落
- 暗色模式（系统切深色）背景变深灰
- 滚动到段落时 fade-up 入场

- [ ] **Step 5: 提交**

```bash
git add apps/landing/src/styles/ apps/landing/src/layouts/ apps/landing/src/pages/index.astro
git commit -m "feat(landing): 新增全局样式 + BaseLayout 组件"
```

---

## Task 3: i18n 文件 + 类型定义

**Files:**
- Create: `apps/landing/src/i18n/types.ts`
- Create: `apps/landing/src/i18n/zh.ts`
- Create: `apps/landing/src/i18n/en.ts`

- [ ] **Step 1: 创建 `apps/landing/src/i18n/types.ts`**

```typescript
export interface HeroContent {
  title: string;
  subtitle: string;
  cta_primary: string;
  cta_secondary: string;
}

export interface FeatureItem {
  icon: 'video' | 'music' | 'book' | 'comic' | 'live';
  title: string;
  desc: string;
}

export interface FeaturesContent {
  title: string;
  items: FeatureItem[];
}

export interface PlatformInfo {
  name: string;
  os: string;
  status: 'beta' | 'alpha' | 'stable';
  download: string;
}

export interface PlatformsContent {
  title: string;
  mobile: PlatformInfo;
  desktop: PlatformInfo;
}

export interface ScreenshotsContent {
  title: string;
}

export interface FooterContent {
  github: string;
  docs: string;
  license: string;
  copyright: string;
}

export interface I18nContent {
  hero: HeroContent;
  features: FeaturesContent;
  platforms: PlatformsContent;
  screenshots: ScreenshotsContent;
  footer: FooterContent;
}

export type Locale = 'zh' | 'en';
```

- [ ] **Step 2: 创建 `apps/landing/src/i18n/zh.ts`**

```typescript
import type { I18nContent } from './types';

const zh: I18nContent = {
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
    license: 'MIT License',
    copyright: '© 2026 ZPlayer',
  },
};

export default zh;
```

- [ ] **Step 3: 创建 `apps/landing/src/i18n/en.ts`**

```typescript
import type { I18nContent } from './types';

const en: I18nContent = {
  hero: {
    title: 'Cross-platform Media Workbench',
    subtitle: 'Unified business layer for mobile and desktop',
    cta_primary: 'Star on GitHub',
    cta_secondary: 'Download APK',
  },
  features: {
    title: 'Core Capabilities',
    items: [
      { icon: 'video', title: 'Video', desc: 'Multi-source CMS, HLS/FLV/MP4 playback, caching & ad filtering' },
      { icon: 'music', title: 'Music', desc: 'Charts, playlists, artists, albums, cross-source search' },
      { icon: 'book', title: 'Novel', desc: 'Rule-based sources, bookshelf, history, TXT/EPUB export' },
      { icon: 'comic', title: 'Comic', desc: 'Categories, rankings, bookshelf, chapter-level offline cache' },
      { icon: 'live', title: 'Live', desc: 'M3U subscription, XMLTV program guide, EPG positioning' },
    ],
  },
  platforms: {
    title: 'Multi-platform',
    mobile: { name: 'Mobile', os: 'Android', status: 'beta', download: 'Download APK' },
    desktop: { name: 'Desktop', os: 'Windows / macOS / Linux', status: 'alpha', download: 'Download Installer' },
  },
  screenshots: { title: 'Preview' },
  footer: {
    github: 'GitHub',
    docs: 'Documentation',
    license: 'MIT License',
    copyright: '© 2026 ZPlayer',
  },
};

export default en;
```

- [ ] **Step 4: 提交**

```bash
git add apps/landing/src/i18n/
git commit -m "feat(landing): 新增 i18n 中英双语文案 + 类型定义"
```

---

## Task 4: Icon 组件 + Hero 组件

**Files:**
- Create: `apps/landing/src/components/icons/IconVideo.astro`
- Create: `apps/landing/src/components/icons/IconMusic.astro`
- Create: `apps/landing/src/components/icons/IconBook.astro`
- Create: `apps/landing/src/components/icons/IconComic.astro`
- Create: `apps/landing/src/components/icons/IconLive.astro`
- Create: `apps/landing/src/components/Hero.astro`

- [ ] **Step 1: 创建 `apps/landing/src/components/icons/IconVideo.astro`**

```astro
---
interface Props {
  size?: number;
}
const { size = 24 } = Astro.props;
---
<svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <polygon points="5 3 19 12 5 21 5 3" />
</svg>
```

- [ ] **Step 2: 创建 `apps/landing/src/components/icons/IconMusic.astro`**

```astro
---
interface Props {
  size?: number;
}
const { size = 24 } = Astro.props;
---
<svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M9 18V5l12-2v13" />
  <circle cx="6" cy="18" r="3" />
  <circle cx="18" cy="16" r="3" />
</svg>
```

- [ ] **Step 3: 创建 `apps/landing/src/components/icons/IconBook.astro`**

```astro
---
interface Props {
  size?: number;
}
const { size = 24 } = Astro.props;
---
<svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
  <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
</svg>
```

- [ ] **Step 4: 创建 `apps/landing/src/components/icons/IconComic.astro`**

```astro
---
interface Props {
  size?: number;
}
const { size = 24 } = Astro.props;
---
<svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <rect x="3" y="3" width="18" height="18" rx="2" />
  <line x1="3" y1="9" x2="21" y2="9" />
  <line x1="9" y1="21" x2="9" y2="9" />
</svg>
```

- [ ] **Step 5: 创建 `apps/landing/src/components/icons/IconLive.astro`**

```astro
---
interface Props {
  size?: number;
}
const { size = 24 } = Astro.props;
---
<svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <circle cx="12" cy="12" r="2" />
  <path d="M16.24 7.76a6 6 0 0 1 0 8.49m-8.48-.01a6 6 0 0 1 0-8.49m11.31-2.82a10 10 0 0 1 0 14.14m-14.14 0a10 10 0 0 1 0-14.14" />
</svg>
```

- [ ] **Step 6: 创建 `apps/landing/src/components/Hero.astro`**

```astro
---
import type { I18nContent } from '../i18n/types';

interface Props {
  content: I18nContent['hero'];
  lang: 'zh' | 'en';
}

const { content, lang } = Astro.props;
const githubUrl = 'https://github.com/zardlove1991/zplayer';
const releasesUrl = `${githubUrl}/releases`;
---

<section class="hero">
  <div class="container">
    <h1 class="hero-title fade-up">{content.title}</h1>
    <p class="hero-subtitle fade-up">{content.subtitle}</p>
    <div class="hero-cta fade-up">
      <a href={githubUrl} class="btn btn-primary" target="_blank" rel="noopener">
        {content.cta_primary}
      </a>
      <a href={releasesUrl} class="btn btn-secondary" target="_blank" rel="noopener">
        {content.cta_secondary}
      </a>
    </div>
  </div>
</section>

<style>
  .hero {
    padding: 160px 0 120px;
    text-align: center;
    background: linear-gradient(180deg, var(--bg-secondary) 0%, var(--bg-primary) 100%);
  }

  .hero-title {
    font-size: clamp(2.5rem, 6vw, 4.5rem);
    font-weight: 900;
    line-height: 1.1;
    letter-spacing: -0.02em;
    margin-bottom: 24px;
    background: linear-gradient(135deg, var(--text-primary) 0%, var(--accent) 100%);
    -webkit-background-clip: text;
    background-clip: text;
    -webkit-text-fill-color: transparent;
  }

  .hero-subtitle {
    font-size: clamp(1.125rem, 2vw, 1.5rem);
    color: var(--text-secondary);
    margin-bottom: 48px;
    max-width: 640px;
    margin-left: auto;
    margin-right: auto;
  }

  .hero-cta {
    display: flex;
    gap: 16px;
    justify-content: center;
    flex-wrap: wrap;
  }

  .btn {
    display: inline-block;
    padding: 14px 28px;
    border-radius: var(--radius);
    font-weight: 600;
    font-size: 1rem;
    transition: all var(--transition);
    border: 1px solid transparent;
  }

  .btn-primary {
    background: var(--accent);
    color: #fff;
  }

  .btn-primary:hover {
    background: var(--accent-hover);
    color: #fff;
    transform: translateY(-2px);
    box-shadow: var(--shadow-lg);
  }

  .btn-secondary {
    background: var(--bg-primary);
    color: var(--text-primary);
    border-color: var(--border);
  }

  .btn-secondary:hover {
    border-color: var(--accent);
    color: var(--accent);
    transform: translateY(-2px);
  }

  @media (max-width: 768px) {
    .hero {
      padding: 100px 0 80px;
    }
    .hero-cta {
      flex-direction: column;
      align-items: stretch;
    }
    .btn {
      width: 100%;
    }
  }
</style>
```

- [ ] **Step 7: 提交**

```bash
git add apps/landing/src/components/icons/ apps/landing/src/components/Hero.astro
git commit -m "feat(landing): 新增 5 个 icon 组件 + Hero section"
```

---

## Task 5: Features 组件

**Files:**
- Create: `apps/landing/src/components/Features.astro`

- [ ] **Step 1: 创建 `apps/landing/src/components/Features.astro`**

```astro
---
import IconVideo from './icons/IconVideo.astro';
import IconMusic from './icons/IconMusic.astro';
import IconBook from './icons/IconBook.astro';
import IconComic from './icons/IconComic.astro';
import IconLive from './icons/IconLive.astro';
import type { I18nContent, FeatureItem } from '../i18n/types';

interface Props {
  content: I18nContent['features'];
}

const { content } = Astro.props;

const iconMap = {
  video: IconVideo,
  music: IconMusic,
  book: IconBook,
  comic: IconComic,
  live: IconLive,
} as const;

function getIcon(item: FeatureItem) {
  return iconMap[item.icon];
}
---

<section class="features section">
  <div class="container">
    <h2 class="section-title fade-up">{content.title}</h2>
    <div class="features-grid">
      {content.items.map((item, index) => {
        const Icon = getIcon(item);
        return (
          <div class="feature-card fade-up" style={`transition-delay: ${index * 80}ms`}>
            <div class="feature-icon">
              <Icon size={28} />
            </div>
            <h3 class="feature-title">{item.title}</h3>
            <p class="feature-desc">{item.desc}</p>
          </div>
        );
      })}
    </div>
  </div>
</section>

<style>
  .section-title {
    font-size: clamp(1.875rem, 4vw, 2.5rem);
    font-weight: 700;
    text-align: center;
    margin-bottom: 64px;
  }

  .features-grid {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 24px;
  }

  @media (max-width: 1024px) {
    .features-grid {
      grid-template-columns: repeat(2, 1fr);
    }
  }

  @media (max-width: 640px) {
    .features-grid {
      grid-template-columns: 1fr;
    }
  }

  .feature-card {
    background: var(--bg-secondary);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 32px;
    transition: all var(--transition);
  }

  .feature-card:hover {
    transform: translateY(-4px);
    box-shadow: var(--shadow-lg);
    border-color: var(--accent);
  }

  .feature-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 48px;
    height: 48px;
    border-radius: 10px;
    background: var(--accent);
    color: #fff;
    margin-bottom: 20px;
  }

  .feature-title {
    font-size: 1.25rem;
    font-weight: 600;
    margin-bottom: 8px;
  }

  .feature-desc {
    color: var(--text-secondary);
    font-size: 0.95rem;
  }
</style>
```

- [ ] **Step 2: 提交**

```bash
git add apps/landing/src/components/Features.astro
git commit -m "feat(landing): 新增 Features section(5 个特性卡片网格)"
```

---

## Task 6: Platforms 组件

**Files:**
- Create: `apps/landing/src/components/Platforms.astro`

- [ ] **Step 1: 创建 `apps/landing/src/components/Platforms.astro`**

```astro
---
import type { I18nContent } from '../i18n/types';

interface Props {
  content: I18nContent['platforms'];
}

const { content } = Astro.props;
const releasesUrl = 'https://github.com/zardlove1991/zplayer/releases';

const statusColorMap = {
  beta: { bg: '#fef3c7', color: '#92400e' },
  alpha: { bg: '#fee2e2', color: '#991b1b' },
  stable: { bg: '#d1fae5', color: '#065f46' },
} as const;
---

<section class="platforms section">
  <div class="container">
    <h2 class="section-title fade-up">{content.title}</h2>
    <div class="platforms-grid">
      <div class="platform-card fade-up">
        <div class="platform-header">
          <div>
            <h3 class="platform-name">{content.mobile.name}</h3>
            <p class="platform-os">{content.mobile.os}</p>
          </div>
          <span
            class="platform-badge"
            style={`background: ${statusColorMap[content.mobile.status].bg}; color: ${statusColorMap[content.mobile.status].color}`}
          >
            {content.mobile.status}
          </span>
        </div>
        <a href={releasesUrl} class="platform-btn" target="_blank" rel="noopener">
          {content.mobile.download}
        </a>
      </div>

      <div class="platform-card fade-up" style="transition-delay: 100ms">
        <div class="platform-header">
          <div>
            <h3 class="platform-name">{content.desktop.name}</h3>
            <p class="platform-os">{content.desktop.os}</p>
          </div>
          <span
            class="platform-badge"
            style={`background: ${statusColorMap[content.desktop.status].bg}; color: ${statusColorMap[content.desktop.status].color}`}
          >
            {content.desktop.status}
          </span>
        </div>
        <a href={releasesUrl} class="platform-btn" target="_blank" rel="noopener">
          {content.desktop.download}
        </a>
      </div>
    </div>
  </div>
</section>

<style>
  .section-title {
    font-size: clamp(1.875rem, 4vw, 2.5rem);
    font-weight: 700;
    text-align: center;
    margin-bottom: 64px;
  }

  .platforms-grid {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 32px;
    max-width: 800px;
    margin: 0 auto;
  }

  @media (max-width: 768px) {
    .platforms-grid {
      grid-template-columns: 1fr;
    }
  }

  .platform-card {
    background: var(--bg-secondary);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 32px;
  }

  .platform-header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    margin-bottom: 24px;
  }

  .platform-name {
    font-size: 1.5rem;
    font-weight: 600;
    margin-bottom: 4px;
  }

  .platform-os {
    color: var(--text-secondary);
    font-size: 0.9rem;
  }

  .platform-badge {
    display: inline-block;
    padding: 4px 12px;
    border-radius: 999px;
    font-size: 0.75rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }

  .platform-btn {
    display: block;
    text-align: center;
    padding: 12px 24px;
    background: var(--accent);
    color: #fff;
    border-radius: var(--radius);
    font-weight: 600;
    transition: all var(--transition);
  }

  .platform-btn:hover {
    background: var(--accent-hover);
    color: #fff;
    transform: translateY(-2px);
    box-shadow: var(--shadow-md);
  }
</style>
```

- [ ] **Step 2: 提交**

```bash
git add apps/landing/src/components/Platforms.astro
git commit -m "feat(landing): 新增 Platforms section(移动端+桌面端下载区)"
```

---

## Task 7: Screenshots 组件（占位 SVG）

**Files:**
- Create: `apps/landing/src/components/Screenshots.astro`

- [ ] **Step 1: 创建 `apps/landing/src/components/Screenshots.astro`**

```astro
---
import type { I18nContent } from '../i18n/types';

interface Props {
  content: I18nContent['screenshots'];
}

const { content } = Astro.props;

// 占位截图：6 张 SVG 框图，后续用户替换为真实截图
const placeholders = Array.from({ length: 6 }, (_, i) => i + 1);
---

<section class="screenshots section">
  <div class="container">
    <h2 class="section-title fade-up">{content.title}</h2>
    <div class="screenshots-scroller fade-up">
      {placeholders.map((num) => (
        <div class="screenshot-card">
          <svg viewBox="0 0 200 360" xmlns="http://www.w3.org/2000/svg">
            <rect width="200" height="360" rx="16" fill="var(--bg-secondary)" />
            <rect x="20" y="40" width="160" height="200" rx="8" fill="var(--border)" />
            <rect x="20" y="260" width="120" height="12" rx="6" fill="var(--border)" />
            <rect x="20" y="280" width="80" height="12" rx="6" fill="var(--border)" />
            <text x="100" y="335" text-anchor="middle" font-family="sans-serif" font-size="12" fill="var(--text-secondary)">
              Screenshot #{num}
            </text>
          </svg>
        </div>
      ))}
    </div>
  </div>
</section>

<style>
  .section-title {
    font-size: clamp(1.875rem, 4vw, 2.5rem);
    font-weight: 700;
    text-align: center;
    margin-bottom: 64px;
  }

  .screenshots-scroller {
    display: flex;
    gap: 24px;
    overflow-x: auto;
    scroll-snap-type: x mandatory;
    padding: 16px 0;
    -webkit-overflow-scrolling: touch;
  }

  .screenshots-scroller::-webkit-scrollbar {
    height: 8px;
  }

  .screenshots-scroller::-webkit-scrollbar-track {
    background: var(--bg-secondary);
    border-radius: 4px;
  }

  .screenshots-scroller::-webkit-scrollbar-thumb {
    background: var(--border);
    border-radius: 4px;
  }

  .screenshot-card {
    flex: 0 0 200px;
    scroll-snap-align: center;
  }

  @media (max-width: 768px) {
    .screenshot-card {
      flex: 0 0 160px;
    }
  }
</style>
```

- [ ] **Step 2: 提交**

```bash
git add apps/landing/src/components/Screenshots.astro
git commit -m "feat(landing): 新增 Screenshots section(SVG 占位 + 横向滚动)"
```

---

## Task 8: Footer 组件

**Files:**
- Create: `apps/landing/src/components/Footer.astro`

- [ ] **Step 1: 创建 `apps/landing/src/components/Footer.astro`**

```astro
---
import type { I18nContent } from '../i18n/types';

interface Props {
  content: I18nContent['footer'];
}

const { content } = Astro.props;
const githubUrl = 'https://github.com/zardlove1991/zplayer';
---

<footer class="footer">
  <div class="container">
    <div class="footer-grid">
      <div class="footer-col">
        <h3 class="footer-brand">ZPlayer</h3>
        <p class="footer-desc">跨端媒体工作台</p>
      </div>
      <div class="footer-col">
        <h4 class="footer-heading">项目</h4>
        <a href={githubUrl} target="_blank" rel="noopener">{content.github}</a>
        <a href={`${githubUrl}#readme`} target="_blank" rel="noopener">{content.docs}</a>
      </div>
      <div class="footer-col">
        <h4 class="footer-heading">开源</h4>
        <a href={`${githubUrl}/blob/main/LICENSE`} target="_blank" rel="noopener">{content.license}</a>
      </div>
    </div>
    <div class="footer-bottom">
      <p>{content.copyright}</p>
    </div>
  </div>
</footer>

<style>
  .footer {
    background: var(--bg-secondary);
    border-top: 1px solid var(--border);
    padding: 64px 0 32px;
  }

  .footer-grid {
    display: grid;
    grid-template-columns: 2fr 1fr 1fr;
    gap: 48px;
    margin-bottom: 48px;
  }

  @media (max-width: 768px) {
    .footer-grid {
      grid-template-columns: 1fr;
      gap: 32px;
    }
  }

  .footer-brand {
    font-size: 1.25rem;
    font-weight: 700;
    margin-bottom: 8px;
  }

  .footer-desc {
    color: var(--text-secondary);
  }

  .footer-heading {
    font-size: 0.875rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    margin-bottom: 16px;
    color: var(--text-secondary);
  }

  .footer-col a {
    display: block;
    color: var(--text-primary);
    margin-bottom: 8px;
  }

  .footer-col a:hover {
    color: var(--accent);
  }

  .footer-bottom {
    text-align: center;
    padding-top: 32px;
    border-top: 1px solid var(--border);
    color: var(--text-secondary);
    font-size: 0.875rem;
  }
</style>
```

- [ ] **Step 2: 提交**

```bash
git add apps/landing/src/components/Footer.astro
git commit -m "feat(landing): 新增 Footer section(链接 + 版权)"
```

---

## Task 9: 路由页面（中英双语）

**Files:**
- Modify: `apps/landing/src/pages/index.astro`（替换占位为完整中文页）
- Create: `apps/landing/src/pages/en/index.astro`（英文版）

- [ ] **Step 1: 创建完整 `apps/landing/src/pages/index.astro`**

```astro
---
import BaseLayout from '../layouts/BaseLayout.astro';
import Hero from '../components/Hero.astro';
import Features from '../components/Features.astro';
import Platforms from '../components/Platforms.astro';
import Screenshots from '../components/Screenshots.astro';
import Footer from '../components/Footer.astro';
import zh from '../i18n/zh';
---

<BaseLayout
  title="ZPlayer - 跨端媒体工作台"
  description="ZPlayer 是一个跨端媒体工作台，聚合视频、音乐、小说、漫画、直播源。用一套业务层驱动移动端和桌面端。"
  lang="zh"
>
  <Hero content={zh.hero} lang="zh" />
  <Features content={zh.features} />
  <Platforms content={zh.platforms} />
  <Screenshots content={zh.screenshots} />
  <Footer content={zh.footer} />
</BaseLayout>
```

- [ ] **Step 2: 创建 `apps/landing/src/pages/en/index.astro`**

```astro
---
import BaseLayout from '../../layouts/BaseLayout.astro';
import Hero from '../../components/Hero.astro';
import Features from '../../components/Features.astro';
import Platforms from '../../components/Platforms.astro';
import Screenshots from '../../components/Screenshots.astro';
import Footer from '../../components/Footer.astro';
import en from '../../i18n/en';
---

<BaseLayout
  title="ZPlayer - Cross-platform Media Workbench"
  description="ZPlayer is a cross-platform media workbench that aggregates video, music, novel, comic, and live sources. One business layer driving mobile and desktop."
  lang="en"
>
  <Hero content={en.hero} lang="en" />
  <Features content={en.features} />
  <Platforms content={en.platforms} />
  <Screenshots content={en.screenshots} />
  <Footer content={en.footer} />
</BaseLayout>
```

- [ ] **Step 3: 启动 dev 验证双语路由**

```bash
pnpm --filter @zplayer/landing dev
```

Expected:
- `http://localhost:4321/zplayer-release/` 中文默认页（5 个 section 全部渲染）
- `http://localhost:4321/zplayer-release/en/` 英文版（5 个 section 全部渲染英文）
- 检查浏览器 Console 无报错

- [ ] **Step 4: 验证构建产物**

```bash
pnpm --filter @zplayer/landing build
```

Expected:
- `apps/landing/dist/index.html` 生成（中文默认页）
- `apps/landing/dist/en/index.html` 生成（英文版）
- `apps/landing/dist/_assets/` 含 CSS/JS 资源
- 无 TypeScript / Astro check 错误

- [ ] **Step 5: 提交**

```bash
git add apps/landing/src/pages/
git commit -m "feat(landing): 接入 5 个 section 到中英双语路由"
```

---

## Task 10: Turborepo 集成

**Files:**
- Modify: `turbo.json`
- Modify: `package.json`（根目录）

- [ ] **Step 1: 检查当前 `turbo.json` 内容**

```bash
cat turbo.json
```

确认 `tasks` 字段已存在。

- [ ] **Step 2: 在 `turbo.json` 加 `build:landing` 任务**

```json
{
  "tasks": {
    "//": "现有 tasks 保留，新加 build:landing",
    "build:landing": {
      "dependsOn": ["^build"],
      "outputs": ["dist/**"]
    }
  }
}
```

> 实际编辑时**保留**所有现有 task（如 `dev`、`build`、`build:h5` 等），只追加 `build:landing`。

- [ ] **Step 3: 在根 `package.json` 加脚本**

```json
{
  "scripts": {
    "dev:landing": "pnpm --filter @zplayer/landing dev",
    "build:landing": "turbo run build:landing"
  }
}
```

> 实际编辑时**保留**所有现有 script，只追加 `dev:landing` 和 `build:landing`。

- [ ] **Step 4: 验证 turbo 能调度**

```bash
pnpm build:landing
```

Expected:
- turbo 调度 `@zplayer/landing#build`
- 构建成功（依赖 `^build` 触发 `shared#build`，但 landing 不依赖 shared，所以实际无前置任务）
- 产物在 `apps/landing/dist/`

- [ ] **Step 5: 验证 turbo cache 复用**

```bash
pnpm build:landing  # 第二次跑应该完全 cache hit
```

Expected: 输出 `cache hit, replaying` 日志。

- [ ] **Step 6: 提交**

```bash
git add turbo.json package.json
git commit -m "feat(landing): 接入 turborepo,新增 build:landing 任务"
```

---

## Task 11: OG 图片 + GitHub Actions 部署 workflow

**Files:**
- Create: `apps/landing/public/og-image.svg`
- Create: `.github/workflows/deploy-landing.yml`

> **架构**：landing 静态产物由本仓库 GitHub Actions 构建后，**跨仓库**推送到 `zardlove1991/zplayer-release` 仓库的 `gh-pages` 分支，由该仓库的 GitHub Pages 服务。复用 release.yml 已有的 PAT (`secrets.RELEASE_REPO_TOKEN`)。
>
> **仓库可见性**：私有主仓库 `zardlove1991/zplayer`（业务代码） → 公开发布仓库 `zardlove1991/zplayer-release`（landing 静态产物 + 桌面端 release）。GitHub Pages 服务的是**公开仓库**，所以可正常工作。

- [ ] **Step 1: 创建 `apps/landing/public/og-image.svg`**

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 640">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" style="stop-color:#6366f1"/>
      <stop offset="100%" style="stop-color:#4f46e5"/>
    </linearGradient>
  </defs>
  <rect width="1280" height="640" fill="url(#bg)"/>
  <text x="640" y="280" text-anchor="middle" font-family="sans-serif" font-weight="900" font-size="120" fill="#fff">
    ZPlayer
  </text>
  <text x="640" y="380" text-anchor="middle" font-family="sans-serif" font-weight="400" font-size="36" fill="rgba(255,255,255,0.85)">
    跨端媒体工作台
  </text>
  <text x="640" y="440" text-anchor="middle" font-family="sans-serif" font-weight="400" font-size="28" fill="rgba(255,255,255,0.7)">
    Cross-platform Media Workbench
  </text>
</svg>
```

- [ ] **Step 2: 创建 `.github/workflows/deploy-landing.yml`**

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

      - name: Deploy to zplayer-release gh-pages
        uses: peaceiris/actions-gh-pages@v4
        with:
          # 复用 release.yml 的 PAT,跨仓库推送到 zplayer-release 仓库
          github_token: ${{ secrets.RELEASE_REPO_TOKEN }}
          # 目标仓库(与 release.yml 同一发布仓库,分支不同)
          repository: zardlove1991/zplayer-release
          ref: refs/heads/gh-pages
          publish_dir: ./apps/landing/dist
          keep_files: false
          force_orphan: true
```

- [ ] **Step 3: 验证 workflow 文件语法**

```bash
python3 -c "import yaml; yaml.safe_load(open('.github/workflows/deploy-landing.yml'))" && echo "YAML OK"
```

Expected: `YAML OK`

- [ ] **Step 4: 验证 og-image.svg XML 格式**

```bash
python3 -c "import xml.etree.ElementTree as ET; ET.parse('apps/landing/public/og-image.svg'); print('SVG OK')"
```

Expected: `SVG OK`

- [ ] **Step 5: 提交**

```bash
git add .github/workflows/deploy-landing.yml apps/landing/public/og-image.svg
git commit -m "feat(landing): 新增 GitHub Actions 自动部署 workflow"
```

> ⚠️ **部署触发**：本 task 提交的 workflow 文件**不会**自动触发（路径不在 `paths:` 里），但下次 `apps/landing/**` 变更时会触发。第一次部署建议在合并到 main 后手动 `workflow_dispatch` 触发一次，验证 base path 和 push 跨仓库都正常。

---

## Task 12: README + 根 README 推广链接

**Files:**
- Create: `apps/landing/README.md`
- Modify: 根 `README.md`（加推广链接）

- [ ] **Step 1: 创建 `apps/landing/README.md`**

```markdown
# @zplayer/landing

ZPlayer 推广页面（Astro 静态站点）。

## 本地开发

```bash
pnpm dev:landing
```

访问 `http://localhost:4321/zplayer-release/`（注意 base path）。

## 构建

```bash
pnpm build:landing
```

产物在 `apps/landing/dist/`。

## 部署

push 到 `main` 后 GitHub Actions 自动构建，产物推到 `zardlove1991/zplayer-release` 仓库的 `gh-pages` 分支，由该仓库的 GitHub Pages 部署。

访问：
- 中文：`https://zardlove1991.github.io/zplayer-release/`
- 英文：`https://zardlove1991.github.io/zplayer-release/en/`

## 目录

- `src/pages/` — 路由页面（中文 + 英文）
- `src/components/` — Astro 组件（5 个 section）
- `src/i18n/` — 中英双语文案
- `src/styles/` — 全局 CSS 变量
- `src/layouts/` — BaseLayout

## 后续工作

- 替换截图占位为真实截图（存到 `src/assets/screenshots/`，在 `Screenshots.astro` 里替换数组）
- 英文文案校对（`src/i18n/en.ts`）
- Hero 文案调优（`src/i18n/zh.ts` / `src/i18n/en.ts`）
- 自定义域名（CNAME + DNS,后续单独走 spec）
```
```

- [ ] **Step 2: 在根 `README.md` 加推广链接**

在 `README.md` 顶部（在 `# ZPlayer` 之后）加一行：

```markdown
> 📢 **推广页面**：[zardlove1991.github.io/zplayer-release](https://zardlove1991.github.io/zplayer-release/) — 产品介绍 + 下载入口
```

- [ ] **Step 3: 验证 build 仍然通过**

```bash
pnpm --filter @zplayer/landing build
```

Expected: 构建成功，HTML 里的链接正确指向 `zardlove1991.github.io/zplayer-release/` 和 `github.com/zardlove1991/zplayer`。

- [ ] **Step 4: 验证生成的 HTML 链接**

```bash
grep -h "zplayer-release\|github.com" apps/landing/dist/index.html | head -5
```

Expected: 看到 `https://zardlove1991.github.io/zplayer-release/` 和 `https://github.com/zardlove1991/zplayer` 链接。

- [ ] **Step 5: 提交**

```bash
git add apps/landing/README.md README.md
git commit -m "docs(landing): 新增 landing README + 根 README 推广链接"
```

---

## 完成清单

- [ ] 所有 12 个 Task 完成
- [ ] 验证 `pnpm build:landing` 通过
- [ ] 验证 `http://localhost:4321/zplayer-release/` + `/en/` 双语渲染
- [ ] push main → GitHub Actions 自动 build + 推 `zplayer-release` 仓库 gh-pages 分支
- [ ] 在 `zplayer-release` 仓库 Settings → Pages 配置 Source = gh-pages 分支（人工一次）
- [ ] 验证 `https://zardlove1991.github.io/zplayer-release/` + `/en/` 可访问

## 后续工作（**非本次**）

- 真实截图替换（用户后续补充）
- 英文文案校对（用户后续润色）
- 自定义域名（CNAME + DNS）
- SEO 优化（sitemap / robots.txt）
- Analytics 接入