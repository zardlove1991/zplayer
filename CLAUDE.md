# @zy/mobile

zplayer 移动端，基于 uni-app (Vue 3) 的影视浏览/播放应用。独立运行，通过 HTTP 调用 CMS 数据源 API，无需后端服务器。

## 技术栈

| 层 | 选型 |
|----|------|
| 框架 | uni-app (Vue 3 + Vite)，条件编译 `#ifdef H5` / `#ifdef APP-VUE` |
| UI 库 | wot-design-uni (easycom 自动注册) |
| 状态管理 | Pinia + pinia-plugin-persistedstate（所有 store 持久化） |
| 视频播放 | yingbing-video（iframe 模式，内部封装 HLS.js / FLV.js） |
| 列表分页 | z-paging（`fixed: false`，需显式计算高度） |
| 样式 | SCSS + CSS 变量主题系统，UnoCSS |
| 路由 | 文件路由 (`pages.config.ts`)，子包 `src/pages-sub/` |
| 网络请求 | `src/api/http.ts` 封装 uni.request，H5 通过 `/__proxy/` Vite 中间件代理绕 CORS |

## 命令

```bash
pnpm dev          # H5 开发
pnpm dev:app      # App 开发
pnpm build:h5     # H5 构建
pnpm lint         # ESLint
pnpm lint:fix     # ESLint 自动修复
pnpm type-check   # TypeScript 类型检查
```

## 项目结构

```
src/
├── adapters/           # CMS 数据源适配器
│   ├── types.ts        # ICmsAdapter 接口 + 数据类型
│   ├── factory.ts      # 适配器工厂（根据 site.type 创建实例）
│   ├── t0-xml.ts       # XML 采集站
│   ├── t1-json.ts      # JSON 采集站
│   ├── t3-appys-v2.ts  # AppYsV2
│   ├── t4-drpys.ts     # Drpys
│   ├── t4-drpyjs0.ts   # DrpyJs0
│   ├── t4-catvod.ts    # Catvod
│   └── t3-alist.ts     # Alist
├── api/
│   └── http.ts         # 请求封装 + H5 CORS 代理
├── stores/
│   ├── site.ts         # 数据源列表（含默认源）+ 当前选中
│   ├── history.ts      # 播放历史（上限 500）
│   ├── favorite.ts     # 收藏
│   ├── player.ts       # 播放器设置（倍速、自动下一集）
│   └── setting.ts      # 主题（dark/light）+ 主题色（8 种）
├── composables/
│   └── useTheme.ts     # 主题切换 composable
├── components/
│   ├── CustomTabbar.vue # 自定义底部导航
│   ├── FilmCard.vue    # 影片卡片
│   └── FilmGrid.vue    # 影片网格
├── pages/              # 主包页面（TabBar）
│   ├── index/          # 首页：分类 Tabs + 影片网格
│   ├── favorites/      # 收藏/历史
│   └── my/             # 我的：数据源管理 + 外观设置
├── pages-sub/          # 子包页面
│   ├── search/         # 搜索
│   ├── detail/         # 影片详情
│   ├── player/         # 播放器
│   └── source-edit/    # 数据源编辑
├── uni_modules/
│   └── yingbing-video/ # 视频播放器插件
└── App.vue             # 主题变量初始化（仅 script + style，无 template）
```

## 关键约定

### 条件编译

代码中大量使用 uni-app 条件编译：
- `<!-- #ifdef H5 -->` / `<!-- #endif -->` 模板中按平台区分
- `// #ifdef H5` / `// #endif` JS 中按平台区分
- H5 和 APP-VUE 的 yb-video 配置略有不同（H5 多 `render-type="web"`）

### 主题系统

CSS 变量驱动，定义在 `App.vue` 的 `:root` 和 `applyThemeVars()` JS 中：
- `--zy-bg`、`--zy-bg-card`、`--zy-bg-card-hover` — 背景
- `--zy-text`、`--zy-text-secondary`、`--zy-text-dim` — 文字
- `--zy-border`、`--zy-accent` — 边框和强调色
- wot-design-uni 暗黑：需在 `document.documentElement` 上加 `wot-theme-dark` class
- uni-app 的 `App.vue` **没有渲染 template**，主题切换必须通过 JS 操作 `document.documentElement.style.setProperty()`

### 播放器 (yingbing-video)

- 组件通过 iframe 加载内部 HTML 播放器
- `type` 属性控制解码方式：`hls`（HLS.js）、`flv`（FLV.js）、`video`（原生 HTML5）、`auto`（自动检测）
- **不要用 `v-if` 切换视频源**：会导致 iframe 内 video 元素叠加、音频残留。保持组件挂载，通过更新 `:src` 触发内部 `src` watcher 的 `unload() → reloadVideo()` 流程
- `timeupdate` 事件直接发射 `number`（currentTime），不是对象
- `loadedmetadata` 事件发射 `{ duration, videoWidth, videoHeight, type }`，type 为 `'video'`/`'audio'` 而非 `'init'`

### 首页 Tabs

- `wd-tabs` 配合 `swipeable` + `animated` 实现左右滑动切换分类
- 每个 tab 独立数据：`tabDataMap`、`tabPagingRefs`、`tabLoadedMap`（按分类 ID 隔离）
- z-paging 使用 `fixed: false`（内部滚动模式），需通过 `uni.createSelectorQuery()` 动态测量 header 高度，计算分页容器高度

### 网络请求

- 所有请求走 `src/api/http.ts` 的 `http()` 函数
- H5 环境下自动通过 Vite dev server 的 `/__proxy/` 中间件代理，绕过 CORS
- APP 环境直接请求（无 CORS 限制）

### 自动导入

通过 `unplugin-auto-import` + `vite-plugin-uni-components`：
- Vue API（ref、computed、watch、onMounted 等）自动导入，无需手动 import
- Pinia stores、composables、utils 自动导入
- wot-design-uni 组件 easycom 自动注册
- 自定义组件放在 `src/components/` 自动注册
