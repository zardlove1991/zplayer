# @zplayer/landing

ZPlayer 推广页面（Astro 静态站点），中英双语 + GitHub Pages 部署。

## 本地开发

```bash
pnpm dev:landing
```

启动 Astro dev server。访问 `http://localhost:4321/zplayer-release/`（注意 base path）。

## 构建

```bash
pnpm build:landing
```

产出在 `apps/landing/dist/`，包含：

- `dist/index.html` — 中文默认页
- `dist/en/index.html` — 英文版
- `dist/_assets/` — CSS / JS 静态资源（带 `/zplayer-release/` 前缀）

## 部署

push 到 `main` 触发 `.github/workflows/deploy-landing.yml`，构建后通过 `peaceiris/actions-gh-pages@v4` 跨仓库推送到 `zardlove1991/zplayer-release` 的 `gh-pages` 分支，由该仓库的 GitHub Pages 服务。

公开访问地址：

- 中文：`https://zardlove1991.github.io/zplayer-release/`
- 英文：`https://zardlove1991.github.io/zplayer-release/en/`

> 首次部署需要在 `zplayer-release` 仓库 Settings → Pages 选 Source = `gh-pages` 分支 / `/ (root)`（一次性手动配置）。

## 目录结构

```
src/
├── pages/
│   ├── index.astro          # 中文默认页
│   └── en/index.astro       # 英文版
├── components/
│   ├── SiteHeader.astro     # 顶部导航 + 语言切换
│   ├── Hero.astro           # 首屏主标题 + CTA + 高亮数据
│   ├── Features.astro       # 5 个媒体模块卡片
│   ├── Platforms.astro      # 移动端 / 桌面端下载区
│   ├── Screenshots.astro    # 占位图横滑
│   ├── Footer.astro         # 仓库链接 + 免责声明
│   └── icons/               # 内联 SVG 图标（5 个媒体模块）
├── layouts/BaseLayout.astro # 含 SEO meta + 结构化数据
├── i18n/
│   ├── types.ts             # 文案 TS 类型
│   ├── zh.ts                # 中文文案
│   └── en.ts                # 英文文案
├── styles/global.css        # CSS 变量 + 暗色模式 + 滚动入场
└── site.ts                  # 仓库 / 发布地址常量

public/
├── favicon.svg              # 站点图标
├── hero-workbench.svg       # Hero 区插画
├── og-image.svg             # 社交分享卡（1200x630）
└── screenshots/             # 占位截图（video / music / novel / live）
```

## 设计要点

- **不引入项目 Tailwind / Vue / shared**：landing 是独立静态包，避免 monorepo 包级污染。
- **CSS 变量驱动主题**：`prefers-color-scheme` 自动切换暗色模式。
- **入场动效**：`fade-up` class + `IntersectionObserver` 一次性触发，遵循 `prefers-reduced-motion`。
- **资源离线打包**：`@fontsource/inter` 字体直接打到 `_assets/`，无外部 CDN。
- **base path**：`/zplayer-release/` 在 `astro.config.mjs` 配置，dev 与 build 自动加前缀。

## 后续工作（非本次）

- 替换截图占位为真实客户端截图（用户后续提供，存到 `public/screenshots/`）。
- 英文文案润色（`src/i18n/en.ts`，当前为初版机器翻译）。
- Hero 文案与高亮数据调优。
- 自定义域名（CNAME + DNS，后续单独走 spec）。
- sitemap.xml / robots.txt（SEO 后续 spec）。