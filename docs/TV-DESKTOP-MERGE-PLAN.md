# TV / 桌面端代码合并设计方案

> 状态：**待评审**（尚未动代码）
> 目标：消除 `apps/desktop` 与 `apps/tv` 之间的复制粘贴式重复，让业务代码只改一处。
> 范围：desktop / tv 两端，不涉及 mobile。

---

## 0. 决策结论（按差异率重新定档）

**结论：采用「共享核心 + 薄壳」，但只做绿区（差异率 ≤20%），不碰红区。**

原方案按「文件行数」判断合并难度，**这是错的**。实测两端同名文件的**差异率**后，排序发生明显变化：

| 判断依据 | 典型误判 |
|---|---|
| `Search.vue` 两端都是 587 行，看着一模一样 | 实际差异率 **34%**（行数相同纯属巧合） |
| `Detail.vue` 被划进「深度分叉，最后再啃」 | 实际差异率仅 **15%**，反而是最该先合并的大文件 |
| `Player.vue` 1083/1009 行数接近 | 差异率 **44%**，两端各长出不同能力，确认不该合并 |

### 0.1 三档划分（实测）

| 档位 | 差异率 | 文件数 | TV 侧行数 | 处置 |
|---|---|---|---|---|
| 🟢 绿区 | 0–20% | 16 | **3,454** | **合并**（本期做） |
| 🟡 黄区 | 21–30% | 5 | 2,198 | 观察，绿区完成后再评估 |
| 🔴 红区 | >30% | 19 | 5,148 | **不合并**，两端各自维护 |

TV 侧总计 12,807 行 → 本期可消除约 **3,454 行（27%）**。

> 注意：这不是"只消除了 27% 所以不划算"。绿区恰好覆盖了**最高频改动的页面和播放引擎**：
> `Detail.vue`(1,154) + `Live.vue`(757) + `Home.vue`(398) + `Favorites.vue`(365) + `useAudioEngine.ts`(158，两端 100% 相同)
> 合计 2,832 行，占绿区的 82%。日常改 bug 主要就落在这几个文件里。

### 0.2 为什么必须新建 `packages/app-core`，而不是塞进 `packages/shared`

实测确认：

- `packages/shared` 是**纯 TS 领域层**：`find src -name "*.vue"` → **0 个**，依赖里**没有 naive-ui**
- mobile 端依赖 `shared`，但 mobile 是 uni-app，**不用 naive-ui**

若把 `.vue` 组件塞进 `shared`，mobile 会被迫打包整个 naive-ui。因此 UI 层必须独立成 `app-core`，这不是过度设计。

---

## 1. 问题与现状

TV 端历史上是从 desktop 复制代码后裁剪演化而来，两端已经**分叉**，导致同一个 bug 要修两遍。

### 1.1 代码规模与重复度（实测）

| 端 | 文件数 | 行数 |
|---|---|---|
| `apps/desktop/src` | 153（.vue/.ts） | 37,406 |
| `apps/tv/src` | 49（.vue/.ts） | 12,807 |
| `packages/shared`（已共享） | 202 | 34,651 |

- 同路径同名文件 **40 个**（TV 的 49 个文件里占 82%）
- 其中内容**完全相同 7 个**、差异 <5% 的 **11 个**
- TV 真正独有的代码仅 **2,009 行**（焦点导航、局域网配对、站点健康检查）

### 1.2 分叉的性质（关键）

**判断分叉程度必须看差异率，不能看行数。** 实测两端全部 40 个同名文件的 `diff` 差异率（`diff 变更行数 / (较大文件行数 × 2)`）：

| 差异率 | 文件（TV 行数） |
|---|---|
| **0%（完全相同）** | `useThemeColor.ts`(25)、`uni-shim/storage.ts`(27)、`SearchInput.vue`(34)、`uni-global.ts`(34)、`uni-shim/nav.ts`(42)、`useThemeMode.ts`(51)、**`useAudioEngine.ts`(158)** |
| 2–10% | `ad-strip-loader.ts`(178, 2%)、`PageHeader.vue`(84, 3%)、`ToastHost.vue`(46, 5%)、`uni-shim/ui.ts`(62, 8%)、`Favorites.vue`(365, 9%) |
| 11–20% | `Detail.vue`(1154, 15%)、`Live.vue`(757, 17%)、`aggregate-plugin.ts`(37, 19%)、`Home.vue`(398, 20%) |
| 21–30% | `useMusicPlayer.ts`(380, 24%)、`Sources.vue`(659, 25%)、`VideoCard.vue`(163, 26%)、`Sidebar.vue`(246, 27%)、`LivePlayer.vue`(750, 30%) |
| 31–45% | `Search.vue`(587, 34%)、`Music.vue`(487, 37%)、`App.vue`(187, 38%)、`MvPlayerModal.vue`(223, 43%)、`Player.vue`(1009, 44%)、`useFetchImage.ts`(35, 45%) |
| >45% | `webdav.ts`(48, 49%)、`api/http.ts`(270, 50%)、`PlaylistDetail.vue`(70, 52%)、`AlbumDetail.vue`(68, 56%)、`MusicSearch.vue`(454, 57%)、`ChartDetail.vue`(69, 59%)、`FooterPlayer.vue`(158, 59%)、`Settings.vue`(406, 60%)、`ArtistDetail.vue`(213, 62%)、`MusicMine.vue`(537, 63%) |

**两个反直觉的发现：**

1. `Search.vue` 两端行数完全相同（587/587），但差异率 **34%** —— 行数相同是巧合，内容已经分叉。
2. `Detail.vue`（1299/1154）行数差 145 看似分叉大，差异率却只有 **15%** —— 是本项目最大的"高收益低风险"合并目标。

**红区文件的共同特征**：TV 是 **裁剪版**而非分叉版。`Settings.vue` TV 只有 desktop 的 30%（406/1329）、`FooterPlayer.vue` 31%（158/509）—— 合并后要靠能力开关关掉大半，收益低、风险高，**不做**。

### 1.3 差异的六个可枚举抽象点

抽查高相似度文件后，差异**不是随机删改**，而是集中在这 6 处：

| # | 差异点 | desktop | TV |
|---|---|---|---|
| 1 | 图片代理函数 | `proxyResourceUrl` | `resolveImageSrc` |
| 2 | WebDAV 同步 | `scheduleDataSync()` | 无（删掉） |
| 3 | 焦点标记 | 无 | `v-tv-focus`（190 处 / 27 文件） |
| 4 | Tabs 组件 | `MusicTabs` | `TvTabs` |
| 5 | 空态组件 | `EmptyState` | 内联 `n-empty` |
| 6 | 画质选择器 | `NSelect` | `NButton` |

**这意味着合并时应该用 props / 注入式适配，而不是 `if (isTV)`。**

---

## 2. 目标架构

采取 **共享核心 + 薄壳**（而非"一套代码条件编译"）。

```
packages/app-core/          # 新增：平台无关的业务层
├── platform/               # 平台抽象接口（见 §3）
├── components/             # SearchInput / PageHeader / VideoCard / Card ...
├── composables/            # useAudioEngine / useThemeMode / useInfiniteScrollGrid ...
├── views/                  # Home / Search / Favorites / Sources / music/* / live/LivePlayer
└── uni-shim/               # nav / storage / ui + uni-global

apps/desktop/               # 薄壳：Electron IPC、窗口、宠物、更新、TVBox、多入口
apps/tv/                    # 薄壳：Capacitor、焦点引擎、配对、/__proxy/ 中间件
```

**为什么不选"一套代码条件编译"**：会让 `Player.vue` 这类文件塞满平台判断，且 TV 焦点逻辑会侵入桌面端组件，包体积也难以控制。

---

## 3. 平台抽象设计（两层）

沿用 `packages/shared` 已有的 `setPlatformHttp` 注入模式（已被 mobile/desktop/tv 三端验证）。

### 3.1 能力桥 `CapabilityBridge`（底层原生能力）

对应 desktop 端 83 个 IPC 通道中的 **B 类 26 个**（需原生替代）。接口只收敛 4 组能力：

```ts
interface CapabilityBridge {
  file: { writeText, readText, exists, listDir, removeDir, move, download, cancelDownload, diskInfo }
  http: { fetch?, streamRequest? }        // TV 无原生 HTTP 时传 undefined
  save: { saveFile?, exportTo? }          // 另存为对话框 / 系统分享
  toast: { show(msg, type) }
}
setCapabilityBridge(b) / getCapabilityBridge()
```

**TV 注入 null 实现**即可安全降级 —— 取代现在散落在 shared 里的 `window.electronAPI?.` 手写守卫。

> 现状隐患：shared 里至少有 3 处散点降级（`novel/tts/edge-tts-engine.ts:340`、`weather/composables/locate.ts:32`、`aggregate-plugin/index.ts:8`），降级路径是裸 `fetch`，在 WebView 下会撞 CORS。统一收口后每处都要显式声明降级行为。

### 3.2 UI 配置 `AppPlatformConfig`（应用层差异）

对应 §1.3 的 6 个差异点：

```ts
interface AppPlatformConfig {
  imageUrl(url: string): string          // 差异点 1
  syncAfterMutation?(): void             // 差异点 2，TV 传 undefined
  focusEnabled: boolean                  // 差异点 3
  tabsComponent: Component               // 差异点 4
  emptyStateComponent: Component         // 差异点 5
  qualityPicker: 'select' | 'button'     // 差异点 6
}
setAppPlatform(cfg) / getAppPlatform()
```

两端在 `main.js` 里、紧邻现有 `setPlatformHttp` 的位置各注入一份。

### 3.3 能力开关 `Capabilities`（TV 缺失功能）

按评审决议：**先按能力开关隔离，后续再评估是否在 TV 启用**。

```ts
interface Capabilities {
  cache: boolean          // 视频缓存
  watchRoom: boolean      // 观影室
  danmaku: boolean        // 弹幕
  webdavUi: boolean       // WebDAV 设置界面
  wallpaper: boolean      // 壁纸
  musicDownload: boolean  // 音乐下载
  miniPlayer: boolean     // 迷你播放器
}
setCapabilities(caps) / useCapability(key): Ref<boolean>
```

组件内用 `v-if="useCapability('cache')"` 或 composable 内 `if (!getCapabilities().cache) return`。

> 依赖 `packages/shared` 的**子路径 exports 保持不变**——它天然支持 tree-shaking，切勿合并成单一 barrel，否则 TV 包体积会暴涨。

---

## 4. 焦点导航处理（关键简化）

TV 的 `v-tv-focus` 覆盖 190 处、27/30 个 `.vue` 文件，看似是最难的一关。但实测发现：

```js
// useTvFocus.ts:28-38 —— 指令的全部实现
export const vTvFocus: Directive<HTMLElement> = {
  mounted(el)   { el.setAttribute('data-tv-focus', '') },
  unmounted(el) { el.removeAttribute('data-tv-focus'); /* 清理 currentFocused */ },
}
// :86 导航引擎查候选：querySelectorAll('[data-tv-focus]')
```

**指令唯一作用就是打一个 HTML 属性**，导航引擎按属性选择器查找。因此共享组件里只需直接写属性：

```vue
<!-- app-core 组件：纯 HTML 属性，desktop 端零副作用 -->
<n-card data-tv-focus>
```

这样：
- 桌面端不需要注册 no-op 指令（避免 Vue 报未解析指令警告）
- 共享组件完全不知道 TV 的存在
- 190 处 `v-tv-focus` → `data-tv-focus` 可机械替换

**遗留风险**：指令的 `unmounted` 会清 `currentFocused` 引用，改属性后该清理缺失。若元素正处焦点时被卸载，`currentFocused` 会悬空。缓解：`getCandidates()` 里加防御（清理前检查 `el.isConnected`），预计改动 2 行。

**命令式 API 不受影响**：`suspendTvNavigation()` / `focusTvElement()` 仅在 `Player.vue` / `NowPlaying.vue` / `Search.vue` 三个文件使用，是真正的平台交互逻辑，留在 TV 壳内或经 `AppPlatformConfig` 暴露。

---

## 5. 分期实施计划（按差异率重新排序）

> 已按 §0 修正：原计划按"文件行数"排序，现改为按**差异率**排序，并把范围收敛到绿区 + 黄区。

### 期 0：打通构建（0.5 天）— 验证可行性
1. 建 `packages/app-core`，`package.json` 照抄 `packages/shared`（`main/types → ./src/index.ts`、子路径 exports、`peerDependencies: vue`）
2. 两端 vite 配置改动（见 §6）
3. 迁入 **7 个 0% 差异文件**（`useAudioEngine.ts`、`useThemeColor.ts`、`useThemeMode.ts`、`uni-global.ts`、`uni-shim/{nav,storage}.ts`、`SearchInput.vue`），两端改为从包引用
4. **验收**：两端 `pnpm build` 均成功，且 TV APK 可正常启动

> 这 7 个文件实测零平台耦合且两端**逐字节相同**，可直接 move 不改代码——唯一动作是把 `@/xxx` 改成包内相对路径。
> 其中 `useAudioEngine.ts`（158 行）是音乐播放核心，两端完全相同，合并后播放引擎 bug 只需修一处。

### 期 1：定义抽象层 + 迁小组件（1 天）
1. 实现 §3 的三个接口（`platform/types.ts` + `platform/context.ts`）
2. 两端 `main.js` 各注入一份实现
3. 迁入 `ad-strip-loader.ts`(2%)、`PageHeader.vue`(3%)、`ToastHost.vue`(5%)、`uni-shim/ui.ts`(8%)
4. **验收**：两端 UI 外观无变化

### 期 2：迁绿区大文件（2 天）← 收益核心
按 §1.3 六个差异点收敛后迁入：

| 文件 | TV 行数 | 差异率 | 备注 |
|---|---|---|---|
| `views/Detail.vue` | 1,154 | 15% | 最大收益项 |
| `views/live/Live.vue` | 757 | 17% | |
| `views/Home.vue` | 398 | 20% | |
| `views/Favorites.vue` | 365 | 9% | |
| `utils/aggregate-plugin.ts` | 37 | 19% | |

**验收**：逐页截图对比，两端渲染一致。

### 期 3：黄区评估（可选，视期 2 结果决定）
`useMusicPlayer.ts`(24%)、`Sources.vue`(25%)、`VideoCard.vue`(26%)、`Sidebar.vue`(27%)、`LivePlayer.vue`(30%)

其中 `Sources.vue` 的 TVBox 脚本（desktop 独有 9 处 `electronAPI.invoke('tvbox:*')`）通过 slot 或能力开关留在 desktop 壳内。

> **这五个文件差异率已接近 1/3，属于"合并后需要大量能力开关"的区间。期 2 做完必须停下来重新评估，不要惯性推进。**

### 期 4：清理（0.5 天）
- 删除 `electron.d.ts` 里 6 个死声明方法（preload 未实现、src 零引用）
- 消灭 shared 里的散点 `electronAPI?.` 守卫，统一走 `CapabilityBridge`

### 明确不做（原期 3，已删除）
`Player.vue`(44%)、`Settings.vue`(60%)、`App.vue`(38%)、`FooterPlayer.vue`(59%)、`Search.vue`(34%)、`Music*.vue`(37–63%)、`api/http.ts`(50%)、`webdav.ts`(49%)

**理由**：这些文件 TV 侧基本是 desktop 的裁剪版或已独立演化，合并后需靠能力开关屏蔽大量分支，收益低于风险。两端各自维护。

---

## 6. 关键技术细节（踩坑预警）

### 6.1 vite alias 是全局的（最大坑）
两端 `tsconfig` 都是 `paths: { "@/*": ["./src/*"] }`，vite `alias '@' → src`。
**app-core 内部若写 `@/xxx`，会被解析到 `apps/*/src/xxx` 直接出错。**

规则：app-core 包内**一律用相对路径或包名自引用**（`@zplayer/app-core/components`），禁止 `@/`。这与 `packages/shared` 现有做法一致（其 vitest 里的 `'@' → ./src` 只服务测试）。

### 6.2 两端 vite 配置必改项
1. `server.fs.allow: [path.resolve(__dirname, '../..')]` —— 否则 workspace 外源码被 fs 限制拦截
2. `optimizeDeps.exclude: ['@zplayer/app-core']` —— 让 app 的 `plugin-vue` 编译包内 `.vue`
3. `resolve.dedupe` 追加 `naive-ui`、`hls.js`、`dplayer`（现有的 `pinia` / `pinia-plugin-persistedstate` / `vue` 必须保留，防双 Pinia 黑屏）
4. Tailwind：desktop **缺 `@tailwindcss/vite` 插件**（utility 类实际未生成），若共享组件用到 Tailwind 工具类，桌面端需补插件，否则样式丢失

### 6.3 依赖提升
- 提到 app-core `dependencies`：`naive-ui`、`@vicons/ionicons5`、`dplayer`、`hls.js`、`vue-router`
- `peerDependencies`：`vue`、`pinia`、`pinia-plugin-persistedstate`（避免重复实例）
- 留在各自端：Electron / Capacitor / socket.io / three / qrcode / md5 等

---

## 7. 风险登记册

| 风险 | 影响 | 对策 |
|---|---|---|
| 期 3 深度分叉文件合并引入回归 | 播放器/设置页两端都坏 | 保留旧文件为 `.bak` 分支；按文件逐个迁，每迁一个跑一次两端构建 |
| 焦点导航改为属性后行为微变 | TV 焦点错乱 | 期 2 结束时在真机/模拟器完整走一遍遥控器导航；补 `isConnected` 防御 |
| desktop Tailwind 插件缺失 | 共享组件样式在桌面端丢失 | 期 0 先补插件并验证桌面端现有样式不受影响 |
| 共享层引入导致 TV 包体积上涨 | APK 变大 | 保持 shared 子路径 exports、不建 barrel；每期结束对比 APK 体积 |
| `CapabilityBridge` 抽象过度/不足 | 反复改接口 | 期 1 只定义最小集（file/http/save/toast 四组），后续按需扩展 |
| 两端同时改动导致冲突 | 协作阻塞 | 每期限定单一端可改；迁移期间另一端冻结相关文件 |

---

## 8. 不做的事（明确边界）

- **不合并成单一 app + 条件编译**（理由见 §2）
- **不合并 `packages/shared` 的子路径 exports 为 barrel**（会破坏 tree-shaking）
- **不动 mobile 端**
- **不追求 100% 消除重复**：宠物（946 行 / 14 通道）、桌面歌词（148 行 / 5 通道）、自动更新（11 通道）、TVBox（5 通道）、窗口控制、全局快捷键、Boss Key、深链 —— 这些在 TV 上无对应语义（C 类，占 83 个 IPC 通道的 66%），**明确留在 desktop 壳内**
- **观影室（1,345 行）留在 desktop**：依赖 Node 内嵌 HTTP 服务器，TV 无意义
- **视频缓存（3,886 行）暂不在 TV 启用**：14 个 IPC 通道全为 B 类，理论上可用 Capacitor Filesystem 插件替代，但需重写 `utils/video-cache/fs.ts` 的 13 个原子操作，按评审决议延后评估

---

## 9. 预期收益（按 §0 修正后的口径）

| 项 | 行数 | 说明 |
|---|---|---|
| 期 0+1+2 消除的 TV 侧重复 | **3,454** | 16 个绿区文件，TV 侧总量 12,807 行的 27% |
| 其中高频改动文件占比 | 2,832（82%） | Detail + Live + Home + Favorites + useAudioEngine |
| 黄区（可选，期 3） | 2,198 | 5 个文件，需重新评估后再决定 |

**修正说明**：初版文档估计"期 0+1+2 约 15,000 行"是**高估**的——它把 `Search.vue`(34%)、`LivePlayer.vue`(30%)、`Sources.vue`(25%) 当成了低成本合并项。按差异率重新定档后，实际低风险可合并量为 **3,454 行**。

**性价比判断**：仍然值得做，因为
- 绿区里 7 个文件是**逐字节相同**的纯 move，零风险
- `useAudioEngine.ts`（158 行，两端 100% 相同）是播放核心，合并后引擎类 bug 从"改两处"变"改一处"
- `Detail.vue` 单文件就消除 1,154 行重复

**长期收益**：业务 bug 从"改两处"变为"改一处"；TV 端补齐功能时可直接复用共享层。红区维持双份是**有意保留**的技术债，不是遗漏。
