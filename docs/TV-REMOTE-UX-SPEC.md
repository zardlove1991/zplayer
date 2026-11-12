# TV 遥控交互升级 SPEC（MarcoMovie 借鉴 · 第一批）

> 状态：**Task A/B/C 已实现（2026-11-13，与第二批同域待真机验收）**。初版「文档先行，代码由用户编写」约定在批次执行中改为直接实现（用户拍板）。
> 出处：MarcoMovie 调研（2026-11-10，完整结论存 memory `project-marcomovie-research`；分析材料 `/tmp/marcomovie-analysis/files/` 为临时副本，关键源文件路径在本文引用处标注 Marco 仓库内路径）
> 范围：`apps/tv`（TV 端 WebView 壳）+ `packages/app-core`（共享层纯函数），**不触碰** `packages/app-core/src/views/` 共享视图的布局与样式体系。

---

## 0. 背景与判定

MarcoMovie（Android Java 原生 TV 播放器，GPL-3.0）的 TV 交互层有三个类是真材实料：`MotionSpring`（42 行精确解临界阻尼弹簧）、`TvScrollView`（reveal 死区滚动）、`FocusMotion`（双弹簧焦点动效）。但 zplayer 的 `useTvFocus.ts`（414 行）已有成熟的几何最近邻导航 + 邻域剪枝 + 弹窗作用域约束，整体替换是纯回归风险。

8 项候选的最终判定：

| # | 候选项 | 判定 | 一句话理由 |
|---|---|---|---|
| 1 | 长按快进绝对时间积分 + 按键模型补齐 | ✅ Task A | 感知最强、成本最低、不动架构 |
| 2 | 侧栏焦点记忆 | ✅ Task B | 真缺口（grep 零命中），~30 行 |
| 3 | 焦点按压态 | ✅ Task C | 纯 CSS 级，缩小无裁切风险 |
| 4 | 弹簧滚动 + reveal 死区 | ⏸ 缓做 | 先真机实测现有 `scrollIntoView smooth` 手感 |
| 5 | 焦点放大 + 颜色插值 | ❌ | Web 上放大引入 overflow 裁切（Marco 需 `unclipAncestors` 专门解）；现有 brightness 体系已统一 |
| 6 | 逻辑画布 960×540 | ❌ | Android density 机制特有；Home/Detail 是 desktop/tv 共享视图 |
| 7 | 氛围光 HomeAmbient | ⏸ 可选第三批 | 共享视图改动波及 desktop；需用现有 TMDB 数据，不可照搬其豆瓣刮取 |
| 8 | 沉浸海报 ImmersivePoster | ❌ | 依赖 m.douban.com 私有 API，与「无预置数据源」立场冲突；`Detail.vue` 已有 hero backdrop 等价物 |

设计决策（已定，不再讨论）：**保留 ↑↓=软件音量**。Marco 是 ↑↓唤出控制条，但 zplayer 是 WebView，电视遥控器硬件音量键不经过 WebView，软件音量有存在合理性；且键位改动破坏已习惯用户。

---

## 1. Task A：遥控长按快进与按键模型补齐

### 1.1 现状（已核实）

- `apps/tv/src/views/Player.vue:235-243`：ArrowLeft/Right 每次固定 ±10s，`playerLoader?.player.seek()` 直调。无长按、无加速。
- `apps/tv/src/views/Player.vue:220`：`if (showEpisodes.value || showControls.value) return` 已是按键守卫。
- 无 `MediaPlayPause` 等标准媒体键处理（很多电视遥控器有专用播放/暂停键）。
- `apps/tv/src/views/live/LivePlayer.vue:30-36`：直播页 onTvKey 只处理菜单键，**无 seek 代码** → 直播禁 seek 天然满足，Task A 不接入直播页即可。
- Marco 参考：`android/src/main/java/com/pilipala/marcomovie/SeekGesture.java` —— 核心洞察是 `advance()` 对**绝对经过时间**积分，「Absolute elapsed time avoids dependence on remote repeat rate or callback jitter」：不同电视遥控器的按键 repeat 率差异被彻底消除。

### 1.2 设计

#### 1.2.1 纯函数积分器（放 app-core，测试基建现成）

新文件 `packages/app-core/src/utils/remote-seek.ts`（对齐 `platform/context.test.ts` 的同目录测试惯例）：

```ts
/** TV 遥控长按快进：速度曲线常量（对齐 Marco SeekGesture，单位自洽） */
export const HOLD_DELAY_MS = 500      // 按住超过该时长才进入加速快进
export const TAP_STEP_SECONDS = 15    // 短按（< HOLD_DELAY_MS 释放）固定步进
export const BASE_SPEED = 30          // 起步速度（秒/秒）
export const ACCEL = 30               // 加速度（秒/秒²）
export const MAX_SPEED = 240          // 封顶速度（秒/秒）
/** 达到封顶所需加速时长 = (240-30)/30 = 7s */
export const RAMP_SECONDS = (MAX_SPEED - BASE_SPEED) / ACCEL

/**
 * 给定按住总时长（自 keydown 起的绝对毫秒），返回累计位移与瞬时速度。
 * 纯函数、无 DOM/时间依赖，便于单测。
 *
 *   t = (elapsedMs - HOLD_DELAY_MS) / 1000   （有效加速时长，秒）
 *   t < 0          → delta = 0,            speed = 0
 *   0 ≤ t < 7      → delta = 30t + 15t²,    speed = 30 + 30t
 *   t ≥ 7          → delta = 945 + 240(t-7), speed = 240
 *     （945 = 30·7 + 15·7²，即加速期结束时的累计位移）
 */
export function integrateRemoteSeek(elapsedMs: number): { delta: number, speed: number }

/** 释放时的一次性换算：短按步进 or 积分位移，方向由调用方乘 ±1 */
export function resolveRemoteSeekDelta(elapsedMs: number): { delta: number, wasHold: boolean }
// elapsedMs < HOLD_DELAY_MS → { delta: TAP_STEP_SECONDS, wasHold: false }
// 否则                       → { delta: integrate(elapsedMs).delta, wasHold: true }
```

数值自检（写进测试断言）：

| elapsedMs | t | delta（秒） | speed |
|---|---|---|---|
| 0 / 499 | <0 | 0 | 0 |
| 500 | 0 | 0 | 30 |
| 3500 | 3 | 30·3+15·9 = 225 | 120 |
| 7000 | 6.5 | 30·6.5+15·6.5² = 828.75 | 225 |
| 7500 | 7 | 945 | 240 |
| 9000 | 8.5 | 945+240·1.5 = 1305 | 240 |

#### 1.2.2 控制器（TV 端，rAF 驱动）

新文件 `apps/tv/src/composables/useRemoteSeekController.ts`：

```ts
interface RemoteSeekControllerOpts {
  /** 长按期间每帧回调（HUD 更新；不 seek） */
  onPreview(direction: 1 | -1, speed: number, totalDelta: number): void
  /** 长按期间每帧回调（HUD；totalDelta 为有符号总位移，方向翻转后可回落） */
  onPreview(direction: 1 | -1, speed: number, totalDelta: number): void
  /** keyup 时一次性回调（唯一 seek 时机）；totalDelta = 有符号总位移 */
  onCommit(totalDelta: number): void
  /** 是否允许启动（duration 有限、页面态 OK 等由调用方判） */
  canStart(): boolean
}
export function useRemoteSeekController(opts): {
  /** keydown（!e.repeat）调用；返回 true 表示已接管该键 */
  start(direction: 1 | -1): boolean
  /** keyup / blur / visibilitychange 兜底调用；幂等；commit=false 时丢弃已累计位移不 seek */
  end(commit?: boolean): void
  /** 等价 end(false)：页面卸载场景直接丢弃 */
  destroy(): void
}
```

实现要点：

1. `start()` 记录 `startTime = performance.now()`，启动 rAF 循环：每帧 `integrateRemoteSeek(now - startTime)` → `onPreview`。**不调用 player.seek**。
2. `end()`：cancel rAF → `resolveRemoteSeekDelta` → `onCommit`（仅曾成功 start 时）。幂等（重复 end 无副作用）。
3. `destroy()`：cancel rAF，不 commit（页面卸载场景直接丢弃）。
4. 双保险挂载由 Player.vue 负责（见 1.2.3 第 5 条），控制器只提供幂等 `end()`。
5. **方向切换打断**（2026-11-11 二轮核对 Marco `PlaybackController.java:1614,1834-1838` 补）：active 时收到反向 fresh keydown → `start()` 从**当前已累计的 preview target** 重启（`startTime` 重置 + 起始 delta 记账），加速度归零。实现形态：控制器内部记 `baseDelta`，`start(direction)` 时若 active 则 `baseDelta += integrate(elapsed).delta` 后重置 startTime；`integrateRemoteSeek` 结果与 `baseDelta` 相加后回调。
6. **任意非横向键先提交**（2026-11-11 二轮核对 Marco `PlaybackController.java:1791-1792` 补）：长按中按 ↑↓/Enter/Menu，Player.vue 的 onTvKey 对应分支先调 `controller.end(true)` 提交已累计位移再走各自逻辑（音量/播放暂停/控制条）；**Escape/GoBack 走 `end(true)` 提交 + 照常唤出控制条**（2026-11-11 自审修正：zplayer Esc/GoBack 实际语义=唤出控制条（Player.vue:223），映射的是 Marco 的「唤出控制条」键（commit 类），而非 Marco 的 Back——初版补丁按 Back=discard 映射系误配，待用户终审语义）。

#### 1.2.3 Player.vue 接线

1. `onTvKey` ↑↓/Enter/Menu 分支首行：长按快进 active 时先 `controller.end()` 提交已累计位移（对齐 Marco「任意非横向键 commit」，`PlaybackController.java:1791-1792`），再走原逻辑（音量/暂停/控制条）。
   - `e.preventDefault()`（含 e.repeat——防浏览器原生滚动与重复触发）
   - `!e.repeat` 时 `controller.start(direction)`
   - e.repeat 只吞不处理（积分由 rAF 驱动，与 repeat 率无关）
2. 新挂 `window.addEventListener('keyup', onTvKeyUp, true)`：ArrowLeft/Right → `controller.end()`。
3. `onCommit` 里执行唯一一次 seek：`player.seek(clamp(0, video.duration, video.currentTime + direction * delta))`。
4. HUD：模板新增
   ```html
   <div v-if="seekHud.visible" class="seek-hud">
     {{ seekHud.direction > 0 ? '快进' : '快退' }} · {{ speedLabel }} · 松开跳转
   </div>
   ```
   `onPreview` 更新 reactive 的 `seekHud`；样式参考现有 OSD 覆盖层（居中胶囊，半透明底）。`speedLabel`：`speed < 1` 时显示「15 秒」（对齐 Marco previewSeek 的短按预览语义，`PlaybackController.java:1636-1639`——500ms 内积分位移为 0，显示「0 秒/秒」是错的）；否则「加速 N 秒/秒」。
5. 双保险：`window blur` / `document visibilitychange → hidden` → `controller.end(true)`（keyup 丢失场景：焦点被系统抢走、遥控器断连）；**onTvKey 的 Escape/GoBack 分支 → `controller.end(true)` 提交后照常唤出控制条**（丢弃语义已在自审中否决，见实现要点第 6 条）。
6. 媒体键（onTvKey 新增 case）：
   - `'MediaPlayPause'` → `playerLoader?.player.toggle()`
   - `'MediaPlay'` → 播放，`'MediaPause'` → 暂停（走 `videoEl.value.play()/pause()` 与现有 togglePlayback 同路径）
   - 不处理 `MediaTrackNext/Previous`（换集交互超本批范围）
7. `canStart()`：`video && Number.isFinite(video.duration)`（metadata 未加载/直播不启动，对齐现有 ArrowRight 守卫）。
8. `onUnmounted` 追加 `controller.destroy()`。

### 1.3 边界与守卫（全部为验收项）

| 场景 | 期望行为 |
|---|---|
| 按住 < 500ms 释放 | 一次性 seek ±15s（步进语义与现状兼容，仅 10s→15s） |
| 按住期间 | **零次** `player.seek` 调用，仅 HUD 变化（防 DPlayer/hls 连续 seek 抖动） |
| e.repeat=true 的 keydown | preventDefault 后忽略，不重启计时 |
| duration 为 NaN/Infinity | 不启动（canStart 拦截） |
| showControls / showEpisodes 打开 | 现有 guard（Player.vue:220）先行 return，不进入 |
| keyup 丢失（blur/后台/断连） | 双保险路径触发 `end(true)`，提交已累计位移 |
| 页面卸载 | destroy()，不 commit、不 seek |
| 长按中按 ↑↓/Enter/Menu | 先 `end(true)` 提交已累计位移再执行各自逻辑（音量/暂停/控制条） |
| 长按中按 Escape/GoBack | `end(true)` 提交 + 照常唤出控制条（自审修正：Esc=唤出条语义，不映射 Marco Back；待用户终审） |
| 长按中按反向方向键 | 从当前 preview target 重启（加速度归零，已累计位移保留） |

### 1.4 改动文件

| 文件 | 改动 |
|---|---|
| `packages/app-core/src/utils/remote-seek.ts` | 新增：常量 + `integrateRemoteSeek` + `resolveRemoteSeekDelta` |
| `packages/app-core/src/utils/remote-seek.test.ts` | 新增：曲线 7 采样点 + 短按边界（499/500ms）+ 负方向对称性 |
| `apps/tv/src/composables/useRemoteSeekController.ts` | 新增：rAF 控制器（~60 行） |
| `apps/tv/src/views/Player.vue` | onTvKey 改造 + keyup/blur/visibility 监听 + HUD + 媒体键 + destroy |

### 1.5 验收标准

1. `pnpm --filter @zplayer/app-core test` 全绿，含 remote-seek.test.ts（上表数值逐项断言，容差 1e-6）。
2. 真机：短按 → 进/退 15s；按住 3s 释放 → 约 ±225s（HUD 期间可见速度从 30 爬到 120）。
3. 真机：按住期间画面持续播放不卡顿（无连续 seek 抖动）。
4. devtools 断点证实长按期间 `player.seek` 零调用。
5. 遥控器 MediaPlayPause 键可暂停/恢复。
6. 现有键位（↑↓音量、Enter、Esc、Menu）行为不变。

---

## 2. Task B：侧栏焦点记忆

### 2.1 现状（已核实）

- `apps/tv/src/composables/useTvFocus.ts:249-299` `moveFocus()`：几何最近邻（主轴前进 + 副轴 2× 惩罚 + 正对齐 −50 加分）。焦点从内容区（`.main-panel`）按 ← 进入 `.sidebar` 后，按 → 返回时几何最近邻可能落到任意左侧卡片，**不保证回到原卡片**。
- `apps/tv/src/components/Sidebar.vue:61`：导航项为 `<RouterLink class="nav-item" v-tv-focus>`，持久壳（App.vue 常驻，不随路由重建）。
- Marco 参考：`HomeDock.java` —— 进 dock 前记录来源焦点 tag，反向键精确回去，「来源焦点记忆」是 TV UI 通用解。

### 2.2 设计（useTvFocus.ts 增量，~30 行）

```ts
// 模块级新增
let sidebarEntryFocus: HTMLElement | null = null

function inSidebar(el: HTMLElement | null): boolean { return !!el?.closest('.sidebar') }
function inMain(el: HTMLElement | null): boolean { return !!el?.closest('.main-panel') }
```

`moveFocus(direction)` 内两处插入（`const prev = currentFocused` 在函数开头捕获；`best` 为 pick 结果之后）：

1. **记录**：`if (best && inSidebar(best) && inMain(prev)) sidebarEntryFocus = prev`
   —— 仅「内容区 → 侧栏」这一跳记录来源。
2. **恢复**：在现有 `if (best) setFocused(best)` 之前：
   ```ts
   if (direction === 'right' && prev && inSidebar(prev) && sidebarEntryFocus) {
     const target = sidebarEntryFocus
     sidebarEntryFocus = null
     // getCandidates() 已含 disabled / 宽高为 0 / visibility 过滤，直接复用最稳
     if (target.isConnected && getCandidates().includes(target)) {
       setFocused(target)
       return
     }
     // 失效则自然落入下方几何最近邻兜底
   }
   ```

3. **失效清理**：`installTvFocus` 的 `router.afterEach`（useTvFocus.ts:405）里追加 `sidebarEntryFocus = null` —— 换页后旧焦点元素即使 keepAlive 缓存也不应跨页恢复（KeepAlive 下 `isConnected` 仍为 true，必须靠路由时机显式清空）。

### 2.3 边界

| 场景 | 期望行为 |
|---|---|
| 侧栏内按 ↓/↑（侧栏项间移动） | 不受影响（恢复只在 direction === 'right' 且 prev 在侧栏时触发） |
| 记录元素因列表刷新 unmounted | `isConnected` 为 false → 几何最近邻兜底 |
| 记录元素被 disabled / 隐藏 | getCandidates 过滤 → 兜底 |
| 弹窗打开时 | `activeModalScope` 已约束候选在弹窗内，恢复分支不触发（prev 不在弹窗 → moveFocus 本身不达） |
| 路由切换 | afterEach 清空，新页面首焦走现有 focusFirst |
| 恢复成功后再次进侧栏 | 重新记录（第 1 条在每次「内容→侧栏」跳转都执行） |

### 2.4 改动文件

| 文件 | 改动 |
|---|---|
| `apps/tv/src/composables/useTvFocus.ts` | moveFocus 两处插入 + 模块级状态 + afterEach 清理（~30 行） |

### 2.5 验收标准（真机/浏览器 dev 用方向键模拟）

1. 首页第 N 张海报聚焦 → ← 进侧栏 → → **回到第 N 张**（非最左卡片）。
2. 收藏页重复上述流程 → 回到收藏页原卡片。
3. 进侧栏后按 ↓ 切换侧栏项再按 → → 仍回原卡片（侧栏内部移动不清记录）。
4. 进侧栏 → 路由切换（点击侧栏其他项）→ 新页 focusFirst 正常，无旧焦点残留。
5. 现有导航/弹窗/输入态行为零回归（抽测 5.2 的弹窗提交、搜索输入 Esc 退出）。

---

## 3. Task C：焦点按压态

### 3.1 现状（已核实）

- `apps/tv/src/style.css:105-117`：`.tv-focused` 仅 `filter: brightness(1.18)` + 阴影，无按下反馈。
- Marco 参考：`FocusMotion.java:226-237` `press()` —— DPAD_CENTER/ENTER down → compression 弹簧 target 1；`paint()` 中 `scale ×(1 - .03f·p)` + `alpha 1 - .1f·p`。即按住确认键时元素微缩 3% + 变暗 10%。

### 3.2 设计

#### 3.2.1 useTvFocus.ts（~10 行）

1. 常量 `const TV_PRESSED_CLASS = 'tv-pressed'`。
2. `installTvFocus` 现有 keydown 监听的 `case 'Enter'` 分支内：`currentFocused?.classList.add(TV_PRESSED_CLASS)`（在 click() 之前加，视觉先行）。
3. 新挂 `window.addEventListener('keyup', ...)`：`e.key === 'Enter'` → `currentFocused?.classList.remove(TV_PRESSED_CLASS)`。
4. `setFocused(el)` 切换焦点时：旧元素若带 pressed class 一并移除（在现有 `currentFocused.classList.remove(FOCUS_CLASS)` 相邻处）。
5. Escape 分支同样移除（防 Esc 退出后残留）。
6. `suspended` 态（播放页）currentFocused 为 null（已 clearTvFocus），天然不触发，无需特判。

#### 3.2.2 style.css（~6 行）

```css
/* 遥控确认键按住反馈（对齐 Marco compression：微缩 3% + 变暗 ~8%） */
.tv-pressed {
  transform: scale(0.97);
  opacity: 0.92;
}
```

并把现有 `[data-tv-focus]` 的 transition（style.css:102-104）追加 `transform 80ms ease`，保证按下/松开有短过渡（Marco compression 弹簧 40Hz 的 Web 平替，不做 JS 弹簧）。

**刻意不做**：焦点放大（gain）、颜色插值、双弹簧 —— 判定表 #5 已否决，理由不重复。

### 3.3 边界

| 场景 | 期望行为 |
|---|---|
| Enter 触发的 click 打开弹窗/路由跳转 | 元素可能已 unmount，pressed class 随 DOM 移除，无残留 |
| 按住 Enter 期间方向键移走焦点 | setFocused 切换时移除旧元素 pressed |
| 鼠标点击（dev 态） | 不经过 keydown Enter，无 pressed，无冲突 |
| 播放页（suspended + clearTvFocus） | currentFocused 为 null，不触发 |

### 3.4 改动文件

| 文件 | 改动 |
|---|---|
| `apps/tv/src/composables/useTvFocus.ts` | Enter 按下/抬起跟踪（~10 行） |
| `apps/tv/src/style.css` | `.tv-pressed` + transition 追加（~6 行） |

### 3.5 验收标准

1. 按住 Enter：当前焦点卡片 scale 0.97 + opacity 0.92；松开恢复（真机/浏览器 Tab 键聚焦 + Enter）。
2. 按住 Enter 期间按方向键：旧元素无 pressed 残留，新元素正常聚焦。
3. 现有 `.tv-focused` 提亮 + 阴影视觉不回归（pressed 是叠加态，不覆盖 brightness）。

---

## 4. 测试计划汇总

| Layer | 内容 | 数量 |
|---|---|---|
| Unit（vitest, app-core） | `remote-seek.test.ts`：曲线采样 7 点 + 短按边界 2 点 + 方向对称 1 点 | +10 断言 |
| 手动真机清单 | Task A 6 条 + Task B 5 条 + Task C 3 条（上文各节验收标准） | 14 条 |
| 回归抽测 | 弹窗提交 / 搜索输入 Esc / 根路由再按退出 / 鼠标点击同步焦点 | 4 条 |

Task B/C 不写自动化测试的理由：`useTvFocus` 现有 414 行本无 DOM 测试基建（几何最近邻依赖真实布局），为 30 行增量引入 happy-dom 布局测试基建不成比例；手动清单已逐条可判定。

## 5. 实施顺序与独立性

三个 Task 互相独立、可任意顺序、可独立 commit / revert。建议顺序 **A → C → B**（A 感知最强；C 最小；B 涉及导航行为变更放最后观察）。

## 6. 回滚

均为增量改动，无数据迁移：`git revert` 对应 commit 即完全回滚。Task A 若 HUD 样式不满意可单独回退模板部分保留按键逻辑。

## 7. 不做清单（本批明确排除）

- 弹簧滚动 / reveal 死区（待真机手感反馈）
- 焦点放大 + 颜色插值（裁切风险）
- 逻辑画布 960×540（共享视图冲突）
- 氛围光 / 沉浸海报（第三批候选，需先定数据来源）
- `MediaTrackNext/Previous` 换集映射
- ↑↓ 键位语义变更（保持软件音量）

---

# 第二批（S1-S4，2026-11-12 已实现）

> 状态：**代码已落地**（与第一批「文档先行」不同，本批实现与文档同步落盘）。
> 前置核对结论：MarcoMovie 二轮深挖（docs/MARCOMOVIE-DEEP-RESEARCH-2026-11.md §3.2）。

## 8. Task S1：首页分类栏焦点跟随切换

**Marco 依据**：`HomeScreen.addTab`（HomeScreen.java:859-882）120ms focus-follow + `removeCallbacks` 取消 + 双重守卫。zplayer 适配设计：

- **事件缝**：`useTvFocus.setFocused` 尾部广播 `zplayer:tv-focus-changed`（CustomEvent，detail.el）；消费方 TV 端 `useFocusDwell.ts`。
- **机制**：焦点落在 `.tab-bar button[data-tv-focus]` 上停留 ≥120ms → 自动 click；快速滑过由「每次焦点变化先取消旧定时器」自然取消。
- **双重守卫**（对齐 Marco）：触发时 ① 焦点仍持有（.tv-focused class）+ 仍挂载；② 已选中 tab（.active）不重复触发。
- **范围门**：只首页路由生效——Favorites/Novel 的 TabBar 是内容过滤 tab，用户预期确认切换；Marco 也只对 Home 分类栏 focus-follow。
- **焦点归属已核**：click 由 dwell 发出 → TabBar emit update:modelValue → loadFirstPage 只重渲染列表区，tab 元素不重建，焦点保持；程序化 click 不移动浏览器焦点，TV click 监听（window click → setFocused）回环无害。
- **确认键并存**（additive）：Enter click 照旧，dwell 只加速。

### 验收清单（真机）

1. 首页分类栏左右移焦，停 ≥120ms 的 tab 自动切换；Enter 确认照旧。
2. 收藏页/小说页 TabBar 无 dwell 行为（确认切换不变）。
3. 弹窗打开时焦点在弹窗内，dwell 不触发（焦点不落在分类 tab 上）。

## 9. Task S2：三击 ↑ 回顶

**Marco 依据**：`HomeKeyTracker.java`（1s 窗 3 击离散 DOWN、repeat 不计数且重开窗口、任何非 ↑ 键 reset）+ `MainActivity.java:1663-1678` 仅首页介入、命中拦截不穿透。

zplayer 落点：`useTvFocus.ts` keydown 的 ArrowUp 分支前 `feedUpTriple`（~25 行）：

- 仅 `router.currentRoute.path === '/'` 计数；非首页按键 reset。
- `e.repeat` → reset（按住不放永不触发）。
- 非 ↑ 键 → reset（switch 前统一处理）；`router.afterEach` 清零（残留计数不跨页）。
- 命中 = 拦截本次 moveFocus：`window.scrollTo(0,0)` + 焦点落 `.tab-bar button[data-tv-focus]` 首个（空态无 tab 时 `getCandidates()[0]`）。

### 验收清单（真机）

1. 首页 1s 内三击 ↑ → 滚顶 + 焦点到分类栏首 tab；单击/双击行为不变（正常 moveFocus）。
2. 按住 ↑ 不放 → 永不触发（repeat reset）。
3. ↑ ↑ → ↑ 混合键（中间插非 ↑ 键）→ 不触发（已 reset）。
4. 收藏页三击 ↑ → 无回顶（正常焦点移动）。

## 10. Task S3：直播数字选台

**Marco 依据**：`LiveController.liveKey`（LiveController.java:356-415）+ `LiveSession`：0-9 累积、按频道总数位数达上限即提交、1200ms 无输入提交、屏上频道号 overlay、越界给「无此频道」。

zplayer 落点：共享 `LivePlayer.vue` onKeydown 扩展（desktop/TV 共用）：

- 守卫面**刻意与 Backspace 分离**（2026-11-12 自审 P1 修正：TV 壳未注入 nativeControls，继承守卫会让 TV 端死）：观影室跟随态 + 输入态不劫持，desktop/TV 两端生效；Backspace 上一台维持 desktop nativeControls 专属（批次 F 原设计）。
- `pushDigit`：buffer 追加（slice 到 maxDigits = 频道号最大位数 = `String(channels.length).length`，自审修正：length-1 在恰 10^n 台时少一位）→ OSD「P{buffer}」实时反馈；达 maxDigits 即提交；未达则 1200ms 超时提交。
- 数字键名含 Numpad 兜底（`/^(?:Numpad)?[0-9]$/`——部分遥控器数字区发 Numpad keycode）。
- `commitDigitChannel`：`channelStore.channels[n-1]` 定位 → `switchChannel`；越界 OSD「P{n} 无此频道」。
- S4 的 `stepChannel` 已含空列表守卫；当前台不在序列时 UP 从第一台起 / DOWN 从末台起（自审修正：原实现 dir=1 会跳过第一台）。

### 验收清单（真机/浏览器）

1. 播放中按「1」→ OSD「P1」，1.2s 后切到第 1 台；连按「1」「2」→ OSD「P12」→ 切第 12 台。
2. ≥100 台时按「9」「9」「9」→ 立即提交（达位数不等超时）。
3. 超频道总数 → OSD「P999 无此频道」。
4. 输入框聚焦时按数字 → 正常输入，不触发选台。
5. desktop 键盘数字键同样生效（共享内核）。

## 11. Task S4：CHANNEL_UP/DOWN 硬件键换台

**Marco 依据**：`LiveController.java:397-402`（KEYCODE_CHANNEL_UP/DOWN）。zplayer 落点：

- 共享内核 `defineExpose.stepChannel(dir)`（UP=+1 下一台 / DOWN=-1 上一台，模环）。
- TV 壳 `onTvKey` 增 `ChannelUp`/`ChannelDown` case → `sharedRef.value?.stepChannel(±1)`。
- 刻意**不绑 ↑↓ 键换台**（与 EPG 面板焦点导航冲突；「↑↓=软件音量」立场同样适用于直播页）。

### 验收清单（真机）

1. 遥控器 CHANNEL 键（WebView key 名 ChannelUp/ChannelDown）→ 顺序换台 + OSD 频道名。
2. 末台 ChannelUp → 回第 1 台（模环）；首台 ChannelDown → 回末台。
3. 频道列表为空不炸（stepChannel 空列表 return）。

## 12. 第二批改动文件与回滚

| 文件 | 改动 |
|---|---|
| `apps/tv/src/composables/useTvFocus.ts` | S1 事件缝广播 + S2 feedUpTriple |
| `apps/tv/src/composables/useFocusDwell.ts` | 新增（~45 行） |
| `apps/tv/src/main.js` | installFocusDwell 接线 |
| `packages/app-core/src/views/LivePlayer.vue` | S3 数字选台 + S4 stepChannel + defineExpose |
| `apps/tv/src/views/live/LivePlayer.vue` | S4 ChannelUp/ChannelDown case |

均增量改动：`git revert` 对应 commit 即完全回滚。typecheck：TV 0 错误 / app-core 16 = 存量基线零新增。

---

# 真机验收结果（2026-11-13，模拟器 Android 35 x86_64 + CDP + 键码注入）

> 环境：AVD `zplayer_tv`（pixel_4 profile / Android 35 / 1080p 横屏）+ 假 CMS/m3u/长流三服务（宿主 loopback，模拟器经 10.0.2.2 访问）+ WebView CDP 种源（pinia importSites/\$patch channels）+ adb 键码/CDP 合成事件混合驱动。零真实源纪律全程保持。
> **模拟器注入限制（重要）**：`adb shell input keyevent` 只注入 keydown 不注入 keyup（`--longpress` 同），sendevent/console event 两条路均未打通——**物理遥控器 down/up 天然成对不受影响**；keyup 依赖项用 CDP 合成事件（同 window 监听链，页面层等效）完成验收。

| # | 验收项 | 结果 | 证据 |
|---|---|---|---|
| 1 | S4 CHANNEL_UP/DOWN 键名映射 | ✅ | `input keyevent 166/167` → OSD「验收频道2/验收频道11」——**WebView 确实映射 ChannelUp/Down 键名，原生转译方案解除** |
| 2 | S4 模环 | ✅ | ch12 → chup → OSD「验收频道1」 |
| 3 | S3 数字选台（缓冲+达位即切） | ✅ | 「1」→ OSD「P1」；「2」→ 达 2 位上限立即切 ch12（12 台 maxDigits=2，与实现一致） |
| 4 | S3 越界 | ✅ | 「99」→ OSD「P99 无此频道」 |
| 5 | Task A 长按积分 | ✅ | 3s hold（合成事件）：HUD「15 秒→33→105 秒/秒」实时爬升，keyup 一次性 commit jump=50（10+168.75 clamp 60，与积分公式精确吻合） |
| 6 | Task A HUD 文案 | ✅ | speed<1 显示「15 秒」（非「0 秒/秒」）——SPEC 补丁 4 生效 |
| 7 | Task A 短按 | ✅ | 合成 keydown+120ms+keyup → jump=+15 精确 |
| 8 | Task A 方向切换 | ✅ | right 1.2s → left 反向：HUD「快进·51」→「快退·51」，jump≈0（正反抵消，积分重启正确） |
| 9 | Task A Escape 先提交 | ✅ | 1s hold → Escape → commit +18.75 + OSD 现身 + 停留播放页（element-target dispatch 走真实 capture 链） |
| 10 | Task A 媒体键 | ✅ | MediaPlayPause → paused 翻转 |
| 11 | S1 dwell 自动切换 | ✅ | 焦点停驻「测试分类」≥120ms → active 高亮自动迁移（截图 13 实锤） |
| 12 | S2 三击↑回顶 | ✅ | 1s 窗 3 击：第 3 击命中拦截，焦点落分类栏首 tab「推荐」 |
| 13 | Task B 侧栏记忆 | ✅ | 网格卡 → ← 进侧栏 → → **精确回来源卡**（记录臂+恢复臂全链） |
| 14 | Task C 按压态 | ✅ | Enter keydown → .tv-pressed 挂上；keyup → 移除 |
| 15 | 回归：↑↓ 音量 | ✅ | 0.7→0.8 |
| 16 | 回归：Enter 播放/暂停 | ✅ | toggle 正常 |

**两项待真实遥控器补充（模拟器不可测）**：① Task A 按住期间 `player.seek` 零调用的 devtools 断点证实（模拟器合成事件已证明 commit 仅一次，真实 repeat 流下待复核）；② HUD/按压态的视觉手感评分。其余 16/16 全过。

**环境坑登记（复用资产）**：① Capacitor `androidScheme: https` 下 mixed content 拦截 http 假流——`allowMixedContent: true` 临时开关（已恢复）；② adb root/forward 失效需重建；③ ESM import Windows 绝对路径需 file:// URL；④ MSYS 路径转换劫持 sendevent 参数（MSYS_NO_PATHCONV=1）；⑤ 同 PTS 分片流会让 hls.js timeline 异常——真 PTS 分段流必须 ffmpeg 现场生成。
