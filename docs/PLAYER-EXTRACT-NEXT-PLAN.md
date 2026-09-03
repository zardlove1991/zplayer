# Player.vue 抽离（下期规划）

> 期 0~3 完成了 desktop / tv 共用视图下沉（Home/Detail/Live/Favorites/LivePlayer.vue）。
> Player.vue 因端独有逻辑密度太高,本期试抽 `usePlayerCore` composable 后撤回,
> 原因与下期路径如下。

## 1. 为什么不本期硬抽

`apps/desktop/src/views/Player.vue` (1083 行) vs `apps/tv/src/views/Player.vue` (1009 行)。

看似 ~700 行是共用的(routes/状态机/initPlayer/startHls/persistProgress/saveProgress/switchEpisode/switchPlaybackRoute/formatTime)。

但这些"共用"代码每个 ref 都被 5 套端独有逻辑穿透耦合:

| 端独有模块 | 与 Player 的耦合点 |
|---|---|
| **视频缓存** (desktop 专属) | `currentSource: cache/online` 写在 Player 顶层;`initPlayer` 收 `source.playbackUrl` 而非 `onlineUrl`;`onCacheCurrent`/`handoffToMiniPlayer` 读 `currentIndex`/`playUrls`/`filmId`/`siteId`/`playbackUrl` |
| **AniSkip** (desktop 专属) | `livePlan`/`outroStartTime`/`applyPlanNow` 写在 initPlayer `onloadedmetadata` 闭包里;`quickSkip`/`markIntroFromCurrent`/`markOutroFromCurrent` 读 `videoEl`/`dp`/`introSkip`/`playerStore` |
| **弹幕** (desktop 专属) | `DPlayer.options.danmaku + apiBackend` 在 initPlayer 构造;依赖 `playerStore.danmakuEnabled/danmakuApi/danmakuUserId` |
| **迷你播放器交接** (desktop 专属) | `onUnmounted → handoffToMiniPlayer()` 读 `videoEl.currentTime/duration`/`currentPlaybackUrl`/`filmId`/`filmPic`;调用 `videoMiniStore.start({...})` |
| **观影室同步** (desktop 专属) | `usePlaySync` 在 Player 顶层调,直接订阅 `useFilm/playbackSync`;和 `useLiveSync` 同模式但走的是 `playback` 类型 LiveState(共享层不应感知 watch-room 模块) |
| **TV 遥控器** | `suspendTvNavigation`/`resumeTvNavigation`/`clearTvFocus`/`focusTvElement`/`focusFirst` 在 onMounted/onUnmounted/选集面板切换时调用 |
| **TV 选集弹层** | `showEpisodes`/`episodesRendered`/`epListRef`/`episodeScrollTargetIndex`/`toggleEpisodes`/`scrollCurrentEpisodeIntoView`;模板独占 |
| **TV showControls OSD** | `showControls`/`selectEpisodeButtonRef`/`retryButtonRef`/`detailButtonRef`;OsdStatus/OsdActions/OsdRoutes 三块独占 |

把这些逻辑剥离开,需要把每个 ref 重新拆成"端无关核心 ref + 端独有 ref",再加一套 hooks 让端能介入。

实际做时遇到的硬约束:
- `resolveAndPlay` 内部要走 `usePlaybackSource` (端内独有 composable),共享内核不能 import
- `persistProgress` 字段直连 historyStore,但 desktop 有 `currentSource === 'cache'` 时切换字段语义(进度要算到 cache entries 上),TV 无此问题
- `switchEpisode` 需要在 `onUnmounted` 时拦截"是否交接给 MiniPlayer" —— 这是 desktop 独有的销毁钩子
- `initPlayer` 内部 `onloadedmetadata` 闭包要同时做"读取 AniSkip plan(端内独有)+ applyPlanNow(端内独有)+ set playbackRate(共享)+ start skip 进度(共享)" 4 件事,共享内核无法控制每件事的生命周期

试做 usePlayerCore composable 时,发现它**既要返回 ref 又要给端回调还要管理 async session token**,接口复杂度已经超过一个 composable 适合承载的范围,演变成一个"伪装成 composable 的 mini-store"。

## 2. 下期规划（独立 PR,不阻塞本期合并）

### Phase 1: 抽 `usePlaybackStateMachine`（composable,小、纯）

仅承担 **状态机 + 路由参数解析 + 切集/切线路**:

```ts
// packages/app-core/src/composables/usePlaybackStateMachine.ts
export function usePlaybackStateMachine(options: {
  query: Record<string, any>
  parseEpisodeUrl: (raw: string, i: number) => { name: string, url: string }
  parsePlaybackRoutes?: (params: { flag: string, urlsRaw: string }) => PlaybackRoute[]
}) {
  // 返回:filmId/filmName/playUrls/playbackRoutes/currentIndex/activeRouteIndex
  //       + applyPlaybackRoute/resetRouteAttempts/nextRouteIndex/switchEpisode/prev/next/switchPlaybackRoute
}
```

**预期净减**: ~100 行(每端)
**风险**: 低(纯状态,不碰 store/DPlayer/async)

### Phase 2: 抽 `usePlaybackProgress`（composable,小、纯）

仅承担 **进度保存 + 续播读 + 5s 节流**:

```ts
export function usePlaybackProgress(getCurrentEp: () => {
  filmId: string; filmName: string; filmPic: string
  playFlag: string; siteId: string
  currentIndex: number; episodeName: string; playUrls: string[]
}) {
  // 返回:persistProgress/saveProgress/trySaveProgressThrottled/readSavedProgress
}
```

**预期净减**: ~30 行(每端)
**风险**: 低(只读 store)

### Phase 3: 抽 `createDPlayerLoader`（utility,端传入端独有配置）

DPlayer + customType hls.js + ad-strip-loader 装配逻辑在两端几乎相同(差异只在 `proxyUrl`):

```ts
// packages/app-core/src/utils/createDPlayerLoader.ts
export function createDPlayerLoader(opts: {
  proxyUrl: (url: string) => string
  container: HTMLElement
  video: HTMLVideoElement
  accentColor: string
  adStripLoader: PlaylistLoaderConstructor
  onLoaded?: (video: HTMLVideoElement) => void
  onError?: () => void
}) {
  // 返回:{ dp: DPlayer, hls: Hls, isHls: boolean, destroy: () => void }
}
```

**预期净减**: ~120 行(每端)
**风险**: 中(customType 写法有 hls.js 0.7.6 vs 1.x 兼容隐患)

### Phase 4: 不抽 / 留端内

**应明确留在端内的部分**:
- AniSkip 标记 / 标记按钮 UI / livePlan 缓存策略
- 视频缓存 UI / `useVideoCache` / 缓存进度展示 / MiniPlayer 交接
- 弹幕后端 / DPlayer options.danmaku 配置 / 弹幕浮层 UI
- 观影室 `usePlaySync` / 房员跟随 / play:change 广播
- TV 遥控器按键层 / 选集弹层 / showControls OSD / quick-nav
- 模板 UI (OSD / 选集网格 / breadcrumb 等端布局差太多)

这些是**端的产品差异**,不是技术差异 —— 强行抽离反而会让共享内核变成过度工程化的"超级组件"。

## 3. 期 1/2/3 累计成果

| 期 | 内容 | 净减 |
|---|------|------|
| 期 0 | 建 `@zplayer/app-core`,下沉 ui-shim / ad-strip / useTheme 等零耦合模块 | ~600 行 |
| 期 1 | 下沉 TabBar / PageHeader / ToastHost / EmptyState / ad-strip-loader | ~1300 行 |
| 期 2 | 下沉 Home / Detail / Live / Favorites / VideoCard | ~1900 行 |
| 期 3 | LivePlayer.vue 下沉 + uni-global 下沉 + useThemeOverrides 下沉 + 死代码清理 | ~1200 行 |
| **累计** | | **~5000 行** |

Player.vue 下沉是下期候选,不阻塞本期合并。