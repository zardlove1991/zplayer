本文档将指导你从零开始搭建 zplayer 的本地开发环境，完成依赖安装、开发服务器启动与项目构建。你将了解项目对 Node.js 版本的要求、pnpm 包管理器的配置、两条主要开发链路（H5 浏览器调试 vs App 原生调试），以及代码质量工具的使用方式。如果你尚未了解 zplayer 是什么、为什么选择这套技术栈，建议先阅读 [项目概览：zplayer 是什么以及为什么选择这个技术栈](1-xiang-mu-gai-lan-zplayer-shi-shi-yao-yi-ji-wei-shi-yao-xuan-ze-zhe-ge-ji-zhu-zhan)。

Sources: [package.json](package.json#L1-L71), [.nvmrc](.nvmrc#L1-L1), [CLAUDE.md](CLAUDE.md#L5-L15)

## 前置条件：环境依赖一览

zplayer 对开发环境有明确的版本要求。在开始之前，请确认你的系统已安装以下工具：

| 工具 | 最低版本要求 | 说明 |
|------|-------------|------|
| **Node.js** | ≥ 20（推荐 20.x LTS） | 项目根目录 [`.nvmrc`](.nvmrc) 锁定为 `20`，[`package.json`](package.json#L7) 的 `engines.node` 也要求 `>=20` |
| **pnpm** | 9.9.0 | [`package.json`](package.json#L70) 的 `packageManager` 字段指定了 `pnpm@9.9.0` |
| **HBuilderX** | 最新版（仅 App 开发需要） | 用于 App 端的原生编译和真机调试 |

**关于 Node.js 版本管理**：推荐使用 [nvm](https://github.com/nvm-sh/nvm)（macOS/Linux）或 [nvm-windows](https://github.com/coreybutler/nvm-windows)（Windows）来管理 Node.js 版本。项目根目录的 `.nvmrc` 文件值为 `20`，进入项目目录后只需执行 `nvm use` 即可自动切换到正确的版本。

**关于 pnpm 安装**：如果你尚未安装 pnpm，可以通过 `corepack enable` 启用 Node.js 内置的 corepack（Node 16.13+ 自带），corepack 会根据 `packageManager` 字段自动使用正确版本的 pnpm。你也可以通过 `npm install -g pnpm@9.9.0` 手动安装。

Sources: [.nvmrc](.nvmrc#L1-L1), [package.json](package.json#L6-L8), [package.json](package.json#L70-L70)

## 安装步骤：从克隆到就绪

整个安装过程分为三步：克隆仓库 → 切换 Node 版本 → 安装依赖。下面的流程图展示了完整的操作路径：

```mermaid
flowchart TD
    A["git clone 仓库"] --> B["cd zplayer"]
    B --> C{"已安装 nvm?"}
    C -- 是 --> D["nvm use"]
    C -- 否 --> E["确认 Node ≥ 20"]
    D --> F["pnpm install"]
    E --> F
    F --> G{"安装成功?"}
    G -- 是 --> H["✅ 环境就绪"]
    G -- 否 --> I["检查 .npmrc 配置"]
    I --> F
```

**第一步：克隆仓库**

```bash
git clone <repository-url> zplayer
cd zplayer
```

**第二步：确认 Node.js 版本**

```bash
# 如果你使用 nvm
nvm use

# 手动确认
node -v  # 应输出 v20.x.x
```

**第三步：安装依赖**

```bash
pnpm install
```

**关于 `.npmrc` 配置**：项目根目录的 [`.npmrc`](.npmrc) 包含一行 `shamefully-hoist=true`。这是 uni-app 生态的一个关键配置——uni-app 的部分依赖假定自己处于 `node_modules` 顶层，而 pnpm 默认的严格符号链接策略会打破这一假定。`shamefully-hoist=true` 让 pnpm 将所有依赖提升到 `node_modules` 根目录，确保 uni-app 相关包能正确解析模块路径。**切勿删除此配置，否则依赖安装后运行时会报模块找不到的错误。**

Sources: [.npmrc](.npmrc#L1-L1), [.nvmrc](.nvmrc#L1-L1), [package.json](package.json#L70-L70)

## 开发命令：启动开发服务器

依赖安装完成后，你可以通过以下命令启动开发。zplayer 基于 uni-app，支持两个主要平台的开发调试：

| 命令 | 用途 | 说明 |
|------|------|------|
| `pnpm dev` | H5 开发模式 | 等同于 `pnpm dev:h5`，启动 Vite dev server，在浏览器中调试 |
| `pnpm dev:h5` | H5 开发模式 | 同上，显式指定 H5 平台 |
| `pnpm dev:app` | App 开发模式 | 需要 HBuilderX 和 Android SDK 环境 |

Sources: [package.json](package.json#L9-L14), [CLAUDE.md](CLAUDE.md#L7-L10)

### H5 开发模式（推荐入门方式）

```bash
pnpm dev
```

这是最快速的开发启动方式。执行后，Vite 开发服务器会启动，通常在 `http://localhost:5173` 提供访问（具体端口以终端输出为准）。启动后你可以：

- 在浏览器中打开页面进行调试
- 使用浏览器 DevTools 查看 DOM 结构、网络请求和 Console 日志
- 享受 Vite 的 **热模块替换（HMR）**，代码修改后页面即时更新

**关于 H5 端的 CORS 代理**：zplayer 的核心功能是从外部 CMS 采集站 API 获取影视数据。在 H5 开发模式下，浏览器会因跨域策略（CORS）阻止对外部 API 的请求。项目通过 [Vite 插件](vite.config.ts#L12-L49) 内置了一个 `/__proxy/` 中间件代理，自动绕过这一限制。你无需额外配置任何代理工具——HTTP 封装层会自动将外部 URL 重写为代理路径，Vite dev server 在服务端转发请求并添加 CORS 响应头。关于这一机制的深入原理，将在 [uni.request 封装与 H5 端 CORS 代理中间件](10-uni-request-feng-zhuang-yu-h5-duan-cors-dai-li-zhong-jian-jian) 页面详细解析。

Sources: [vite.config.ts](vite.config.ts#L12-L49), [package.json](package.json#L9-L11)

### App 开发模式（需要 HBuilderX）

```bash
pnpm dev:app
```

App 端开发比 H5 多了一步——你需要安装 **HBuilderX**（DCloud 官方 IDE）。这是因为 uni-app 的 App 端编译依赖 HBuilderX 内置的原生编译链。

**环境准备**：

1. 下载并安装 [HBuilderX](https://www.dcloud.io/hbuilderx.html)（推荐 App 开发版）
2. 如需真机调试 Android 应用，还需安装 Android SDK 并配置 adb
3. 项目已包含 HBuilderX 运行配置 [.hbuilderx/launch.json](.hbuilderx/launch.json)，默认配置为 Android 设备运行

**开发流程**：

```mermaid
flowchart LR
    A["pnpm dev:app"] --> B["生成编译产物"]
    B --> C["HBuilderX 导入项目"]
    C --> D["运行到模拟器/真机"]
    D --> E["热更新调试"]
```

Sources: [.hbuilderx/launch.json](.hbuilderx/launch.json#L1-L10), [CLAUDE.md](CLAUDE.md#L9-L10)

## 构建命令：生产环境打包

| 命令 | 用途 |
|------|------|
| `pnpm build:h5` | 构建 H5 生产版本，输出到 `dist/` 目录 |
| `pnpm build:app` | 构建 App 生产版本，需配合 HBuilderX 进行云端打包或本地打包 |

构建产物会根据 `.gitignore` 中的规则被 Git 忽略（`dist/` 目录），无需担心构建缓存被提交到仓库。

Sources: [package.json](package.json#L13-L14), [.gitignore](.gitignore#L1-L7)

## 代码质量工具

项目配置了两个代码质量检查命令，建议在提交代码前运行：

| 命令 | 用途 | 说明 |
|------|------|------|
| `pnpm lint` | ESLint 代码检查 | 使用 `@uni-helper/eslint-config` 预设规则集，检查代码风格和潜在问题 |
| `pnpm lint:fix` | ESLint 自动修复 | 自动修复可安全修复的 lint 问题（如格式化、简单规则违规） |
| `pnpm type-check` | TypeScript 类型检查 | 运行 `vue-tsc --noEmit`，在编译阶段发现类型错误 |

**关于 TypeScript 配置**：项目的 [tsconfig.json](tsconfig.json) 继承自 `@vue/tsconfig/tsconfig.json`，并配置了以下关键选项：路径别名 `@/*` 映射到 `./src/*`，类型声明包含 `@dcloudio/types`、`@uni-helper/uni-types` 和 `wot-design-uni/global`，Volar 插件使用 `@uni-helper/uni-types/volar-plugin` 以提供 uni-app 组件的智能提示。这些配置确保你在 IDE 中获得完整的类型支持和代码补全。

Sources: [package.json](package.json#L15-L17), [tsconfig.json](tsconfig.json#L1-L25)

## 编辑器推荐配置

为了获得最佳开发体验，推荐使用 **VS Code** 并安装以下扩展：

| 扩展 | 用途 |
|------|------|
| **Vue - Official**（原 Volar） | Vue 3 组件语法高亮、类型检查、模板补全 |
| **UnoCSS** | UnoCSS 类名在编辑器中的高亮和悬浮预览 |
| **ESLint** | 实时 lint 提示和自动修复 |

安装完扩展后，VS Code 应能正确识别项目自动生成的类型声明文件（`src/auto-imports.d.ts`、`src/components.d.ts`、`src/uni-pages.d.ts`），为 Vue API、组件引用和路由宏提供完整的类型提示。这些声明文件由 Vite 插件在开发时自动生成和维护，你无需手动编辑。

Sources: [tsconfig.json](tsconfig.json#L9-L13), [tsconfig.json](tsconfig.json#L16-L18), [vite.config.ts](vite.config.ts#L91-L103)

## 开发环境验证清单

安装完成后，请按以下清单逐项验证你的开发环境是否正确配置：

```mermaid
flowchart TD
    S["环境验证清单"] --> A["node -v 输出 v20.x.x ✅"]
    A --> B["pnpm -v 输出 9.x.x ✅"]
    B --> C["pnpm install 无报错 ✅"]
    C --> D["pnpm dev 启动后浏览器可访问 ✅"]
    D --> E["pnpm type-check 无类型错误 ✅"]
    E --> F["pnpm lint 无 lint 错误 ✅"]
    F --> G["🎉 环境验证完成"]
```

如果某一步骤失败，请对照以下常见问题排查：

| 问题 | 可能原因 | 解决方案 |
|------|---------|---------|
| `pnpm install` 报 peer dependency 错误 | pnpm 版本不匹配 | 确认 pnpm 版本为 9.9.0 |
| `pnpm dev` 启动后白屏 | `shamefully-hoist` 未生效 | 检查 `.npmrc` 文件是否存在，删除 `node_modules` 后重新 `pnpm install` |
| 浏览器 Console 报模块找不到 | Node.js 版本过低 | 运行 `node -v` 确认 ≥ 20 |
| API 请求全部失败（H5 模式） | Vite 代理未生效 | 确认使用 `pnpm dev` 启动而非直接打开 dist 文件 |
| `pnpm type-check` 报大量类型错误 | TypeScript 版本不匹配 | 确认使用项目锁定的 `typescript ~5.5.4` |

Sources: [package.json](package.json#L64-L64), [.npmrc](.npmrc#L1-L1), [.nvmrc](.nvmrc#L1-L1)

## 下一步

开发环境搭建完成后，建议按以下顺序继续阅读：

1. **[目录结构与模块职责总览](3-mu-lu-jie-gou-yu-mo-kuai-zhi-ze-zong-lan)** — 理解项目的目录组织方式、每个模块的职责边界，为后续深入阅读打下基础。
2. **[整体架构设计：无后端纯前端的 CMS 采集站聚合方案](4-zheng-ti-jia-gou-she-ji-wu-hou-duan-chun-qian-duan-de-cms-cai-ji-zhan-ju-he-fang-an)** — 从架构层面理解 zplayer 的无后端设计理念。
3. **[核心数据流：从数据源配置到适配器到页面渲染的完整链路](5-he-xin-shu-ju-liu-cong-shu-ju-yuan-pei-zhi-dao-gua-pei-qi-dao-ye-mian-xuan-ran-de-wan-zheng-lian-lu)** — 追踪数据从 CMS 站点到用户屏幕的完整旅程。