# 视频投屏（DLNA）实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 给点播播放页 `player/index.vue` 增加投屏入口，通过 `lizhao-cast-screen` UTS 插件把视频推送到同 Wi-Fi 的智能电视，手机端做遥控器（播放/暂停/进度/音量/切集/停止）。

**Architecture:** 新增 `useDlna()` composable 收敛所有插件调用（懒初始化/能力检测/开内置面板/事件联动/清理），播放页只提供数据回调（当前集媒体、选集列表、切集解析）。投屏期间本地 `yb-video` 暂停，停止后恢复。仅 APP-PLUS 端显示入口。

**Tech Stack:** uni-app (Vue3 `<script setup>`)、wot-design-uni、`lizhao-cast-screen` UTS 原生插件、HBuilderX 自定义基座。

---

## 前置约定（务必先读）

1. **无测试框架**：CLAUDE.md 明确"项目未配置测试运行器"。本计划用**人工真机验证**替代自动测试——每个任务的"验证"步骤需在 HBuilderX 自定义基座 + 真机 + 真实 DLNA 电视上操作。
2. **type-check 暂缓**：按约定，功能开发期间不跑 `pnpm type-check`（噪音大），留到 Task 7 收尾。UTS 插件导入在 composable 内部按 `any` 兜底。
3. **自定义基座**：投屏依赖原生能力，Task 1 制作含插件的基座后，所有真机调试都基于该基座。
4. **付费插件已 gitignore**：`src/uni_modules/lizhao-cast-screen/` 已在 `.gitignore`（commit `9e02ebf`），不入库。
5. 设计依据：`docs/superpowers/specs/2026-06-29-video-dlna-cast-design.md`。

## File Structure

| 文件 | 动作 | 职责 |
|---|---|---|
| `src/composables/useDlna.ts` | 创建 | 投屏适配层：插件调用 + 事件联动 + 状态 |
| `src/pages-sub/player/index.vue` | 修改 | 投屏入口按钮 + 接入 useDlna + 数据适配 + 切集联动 + 本地暂停 |
| `src/pages/cast-demo/index.vue` | 创建（Task 1，验收后可删） | 复制插件 example，验证插件在基座可用 |

---

## Task 1: 制作自定义基座 + 验证插件可用（go/no-go 关卡）

> ⏳ **状态：待用户执行**。代码部分（Task 2-4）已完成，本任务需用户在 HBuilderX 制作含 `lizhao-cast-screen` 的自定义基座 + 真机验证插件（搜索/投屏/控制），通过后再做 Task 5 端到端验收。

**目的**：确认 `lizhao-cast-screen` 能在自定义基座里跑起来、能搜到真实电视并投屏。**这是后续所有工作的前提**——插件跑不起来，后面都白做。

**Files:**
- Create: `src/pages/cast-demo/index.vue`（从插件 example 复制）

- [ ] **Step 1: 复制插件 example 到主包页面**

把插件自带的演示页复制过来（它已内置完整 UI：初始化/搜索/投屏/控制）：

```bash
cp src/uni_modules/lizhao-cast-screen/example/uniapp/castScreen.vue src/pages/cast-demo/index.vue
```

- [ ] **Step 2: 给 cast-demo 加 definePage 宏**

打开 `src/pages/cast-demo/index.vue`，在 `<script>` 标签内、`import` 之前插入：

```js
definePage({
  style: {
    navigationBarTitleText: '投屏调试',
  },
});
```

（页面位于 `src/pages/cast-demo/`，路由由 `@uni-helper/vite-plugin-uni-pages` 自动扫描生成，无需手改 `pages.config.ts`。）

- [ ] **Step 3: 在 HBuilderX 制作自定义基座**

操作（HBuilderX GUI）：
1. 菜单 `运行` → `运行到手机或模拟器` → `制作自定义调试基座`。
2. 勾选包含 `lizhao-cast-screen`（UTS 插件会自动列入）。
3. 等待云打包完成，安装到真机。

- [ ] **Step 4: 真机验证插件基础能力**

确保手机与一台支持 DLNA 的智能电视/盒子连**同一 Wi-Fi**。在 HBuilderX 用自定义基座运行到真机，手动进入 cast-demo 页（可临时从首页加个跳转，或直接在 `pages.json` 把它设为首页调试）：

验证清单（全部 PASS 才继续）：
- 点「初始化」→ 日志出现"初始化成功"，能力矩阵 `supported: true`、`discovery: true`、`mediaCast: true`。
- 点「搜索设备」→ 设备列表出现你的电视。
- 点设备连接 → 点「开始投屏」→ **电视上播放测试视频**（默认是 w3.org 的 mp4）。
- 「暂停/恢复/停止」在电视上生效。

> 若搜不到设备：确认电视开启了 DLNA/媒体投屏接收（不是 Miracast）；可查日志 `discovery failed`。若 `supported:false` → 基座未含插件，重打基座。详见插件 README「自定义基座说明」。

- [ ] **Step 5: Commit**

```bash
git -C /Users/songyu/wlsk/zplayer add src/pages/cast-demo/index.vue
git -C /Users/songyu/wlsk/zplayer commit -m "feat(cast): 新增投屏调试页（验证 lizhao-cast-screen 插件）"
```

---

## Task 2: 创建 `useDlna()` composable

**Files:**
- Create: `src/composables/useDlna.ts`

- [ ] **Step 1: 写出完整 composable**

创建 `src/composables/useDlna.ts`，完整内容如下：

```ts
import * as CastScreen from '@/uni_modules/lizhao-cast-screen'

// UTS 插件：编译期由 uni-app 处理；type-check 时按 any 兜底（见 Task 7）
const cast = CastScreen as any

/** 当前集可投屏媒体（投到电视的真实 URL） */
export interface CastMedia {
  url: string
  title?: string
  mimeType?: string
}

/** 内置面板选集项（仅当前集带 url，其余留空 → 点击时插件派发事件回传业务） */
export interface CastEpisodeItem {
  id?: string
  title: string
  url?: string
  mimeType?: string
  episodeIndex?: number
}

export interface UseDlnaOptions {
  /** 当前集媒体（开面板时作为「投屏当前媒体」） */
  getMedia: () => CastMedia
  /** 选集列表（仅当前集带 url） */
  getEpisodes: () => CastEpisodeItem[]
  /** 当前集下标（0 起，面板高亮用） */
  getCurrentIndex: () => number
  /** 面板内点集 → 业务切集并解析，返回新集 media 供 startCast */
  onEpisodeChange: (index: number) => Promise<CastMedia>
  /** 投屏状态变化：true=投屏中（暂停本地播放器）；false=恢复 */
  onCastingChange?: (casting: boolean) => void
}

// UTS 原生返回对象不能进 Vue 响应式，统一深拷贝成普通 JS 对象
function clone<T>(value: T): T {
  try {
    return JSON.parse(JSON.stringify(value))
  } catch {
    return value
  }
}

export function useDlna(opts: UseDlnaOptions) {
  const supported = ref(false)
  const casting = ref(false)
  const initialized = ref(false)
  let handler: ((event: any) => void) | null = null

  function ensureInit() {
    if (initialized.value) return
    cast.initCast({
      debug: true,
      success: () => {
        initialized.value = true
      },
      fail: () => {
        uni.showToast({ title: '投屏初始化失败', icon: 'none' })
      },
    })
  }

  function refreshCapabilities() {
    try {
      const caps = clone(cast.getCastCapabilities())
      supported.value = !!caps?.supported
    } catch {
      supported.value = false
    }
  }

  function startCastMedia(media: CastMedia) {
    cast.startCast({
      media: { url: media.url, title: media.title, mimeType: media.mimeType },
      autoConnect: true,
      success: () => {},
      fail: () => {
        uni.showToast({ title: '投屏失败', icon: 'none' })
      },
    })
  }

  async function handleEvent(event: any) {
    const name = event?.name
    const payload = clone(event?.payload) || {}

    // 面板内切集/上一集/下一集/投当前选中 → 业务解析新集 → startCast
    if (name === 'customAction') {
      const action = String(payload.action || '')
      if (['selectEpisode', 'previousEpisode', 'nextEpisode', 'startSelectedMedia'].includes(action)) {
        const targetIndex = payload?.payload?.index
        if (typeof targetIndex === 'number') {
          const media = await opts.onEpisodeChange(targetIndex)
          startCastMedia(media)
        }
      }
      return
    }

    // 投屏状态：castStart / casting → 暂停本地；stopped/idle/disconnected → 恢复
    if (name === 'castStart') {
      if (!casting.value) {
        casting.value = true
        opts.onCastingChange?.(true)
      }
      return
    }
    if (name === 'disconnected') {
      if (casting.value) {
        casting.value = false
        opts.onCastingChange?.(false)
      }
      return
    }
    if (name === 'stateChange') {
      const state = String(payload?.state || '')
      if (state === 'casting' && !casting.value) {
        casting.value = true
        opts.onCastingChange?.(true)
      } else if ((state === 'stopped' || state === 'idle') && casting.value) {
        casting.value = false
        opts.onCastingChange?.(false)
      }
    }
  }

  function openPanel() {
    if (!supported.value) {
      uni.showToast({ title: '当前环境不支持投屏', icon: 'none' })
      return
    }
    ensureInit()
    cast.showCastPanel({
      useBuiltinUI: true,
      theme: 'auto',
      title: '投屏到电视',
      subtitle: '请选择同一 Wi-Fi 下的设备',
      media: opts.getMedia(),
      currentEpisodeIndex: opts.getCurrentIndex(),
      episodes: opts.getEpisodes(),
      showEpisodeControls: true,
      showQualityControls: false,
      success: () => {},
      fail: () => {
        uni.showToast({ title: '打开投屏面板失败', icon: 'none' })
      },
    })
  }

  // 自动初始化：注册全局事件监听 + 刷新能力
  refreshCapabilities()
  handler = handleEvent
  cast.onCastEvent('*', handler)

  // 自动清理
  onUnmounted(() => {
    if (handler) {
      cast.offCastEvent('*', handler)
    }
    handler = null
  })

  return { supported, casting, openPanel }
}
```

> 说明：`ref` / `onUnmounted` 由 `unplugin-auto-import` 自动导入（见 CLAUDE.md），无需手写 import。`stateChange` 的状态机判断以真机实测事件为准，必要时微调 state 字符串。

- [ ] **Step 2: Lint**

```bash
pnpm lint src/composables/useDlna.ts
```
Expected：无 error（warning 可接受）。

- [ ] **Step 3: Commit**

```bash
git -C /Users/songyu/wlsk/zplayer add src/composables/useDlna.ts
git -C /Users/songyu/wlsk/zplayer commit -m "feat(cast): 新增 useDlna 投屏适配 composable"
```

---

## Task 3: 播放页投屏入口按钮（仅 APP）

**Files:**
- Modify: `src/pages-sub/player/index.vue`（模板 `.video-wrap` 区 + `<style>`）

- [ ] **Step 1: 模板加投屏按钮**

在 `src/pages-sub/player/index.vue` 的 `.back-btn` 之后（约第 56 行 `</view>` 即 `.video-wrap` 内）插入右上角投屏按钮：

```html
        <!-- #ifdef APP-PLUS -->
        <view class="cast-btn" @tap="dlna.openPanel()">
          <wd-icon name="share" size="20px" color="var(--zy-text)" />
        </view>
        <!-- #endif -->
```

> 图标 `name="share"` 按 wot-design-uni 实际可用图标调整；player 已在用 `arrow-left/download/refresh/check` 等图标，`share` 为常用项，若无则换 `share-app` 或文字「投」。

- [ ] **Step 2: 样式**

在 `<style>` 内（参照 `.back-btn` 的绝对定位风格）追加：

```css
.cast-btn {
  position: absolute;
  right: 24rpx;
  top: 24rpx;
  width: 64rpx;
  height: 64rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.4);
}
```

- [ ] **Step 3: 验证编译**

```bash
pnpm lint src/pages-sub/player/index.vue
```
Expected：无 error。

> 此时 `dlna` 变量尚未定义（Task 4 接入），编译会报 `dlna is not defined`——属正常，Task 4 完成后消失。如需独立验证按钮显示，可临时把 `@tap` 换成 `@tap="uni.showToast({title:'投屏',icon:'none'})"`。

- [ ] **Step 4: Commit（与 Task 4 合并提交亦可）**

```bash
git -C /Users/songyu/wlsk/zplayer add src/pages-sub/player/index.vue
git -C /Users/songyu/wlsk/zplayer commit -m "feat(cast): 播放页加投屏入口按钮（APP 端）"
```

---

## Task 4: 播放页接入 useDlna + 数据适配 + 切集联动 + 本地暂停

**Files:**
- Modify: `src/pages-sub/player/index.vue`（`<script setup>`）

- [ ] **Step 1: import useDlna**

在 import 区（约第 143 行 `import { formatBytes }` 之后）加：

```ts
import { useDlna, type CastMedia, type CastEpisodeItem } from '@/composables/useDlna';
```

- [ ] **Step 2: 加数据适配与切集联动函数**

在 `switchEpisode` 函数之后（约第 362 行后）插入以下函数（function 声明会提升，useDlna 引用它们无顺序问题）：

```ts
// —— 投屏数据适配 ——
function videoTypeToMime(type: string): string {
  if (type === 'hls') return 'application/vnd.apple.mpegurl';
  if (type === 'flv') return 'video/x-flv';
  return 'video/mp4';
}

function buildCastMedia(): CastMedia {
  return {
    url: playUrl.value,
    title: `${filmName.value} · ${getEpisodeName(currentIndex.value)}`,
    mimeType: videoTypeToMime(videoType.value),
  };
}

function getCastEpisodes(): CastEpisodeItem[] {
  return playUrls.value.map((_, i) => ({
    title: getEpisodeName(i),
    // 仅当前集带真实 URL；其他集留空 → 面板点击时派发 customAction 回传业务解析
    url: i === currentIndex.value ? playUrl.value : '',
    episodeIndex: i,
  }));
}

// 面板内切集：切到目标集 + 解析真实 URL，返回新集 media 供投屏
async function handleEpisodeChange(index: number): Promise<CastMedia> {
  if (index !== currentIndex.value) {
    saveProgress();
    currentIndex.value = index;
    videoReady.value = false;
    await resolveAndPlay(index); // 等 playUrl 更新为新集真实地址
  }
  return buildCastMedia();
}

// 投屏期间本地播放器暂停（避免手机/电视两个声音），停止后恢复
function handleCastingChange(casting: boolean) {
  if (casting) {
    videoRef.value?.pause?.();
  } else {
    videoRef.value?.play?.();
  }
}
```

> `resolveAndPlay` 是 async（内部 `await adapter.getPlayUrl`），`await` 它可确保 `playUrl.value` 已更新为新集地址。`yb-video` 暴露 `pause`/`play`（Options API 方法，ref 可直接调）。

- [ ] **Step 3: 实例化 useDlna**

在状态定义区末尾（约第 171 行 `let lastSaveTime = 0;` 之后）加：

```ts
const dlna = useDlna({
  getMedia: buildCastMedia,
  getEpisodes: getCastEpisodes,
  getCurrentIndex: () => currentIndex.value,
  onEpisodeChange: handleEpisodeChange,
  onCastingChange: handleCastingChange,
});
```

> `useDlna` 内部已用 `onUnmounted` 自动 `offCastEvent`，播放页无需手动清理。

- [ ] **Step 4: Lint**

```bash
pnpm lint src/pages-sub/player/index.vue
```
Expected：无 error。

- [ ] **Step 5: Commit**

```bash
git -C /Users/songyu/wlsk/zplayer add src/pages-sub/player/index.vue
git -C /Users/songyu/wlsk/zplayer commit -m "feat(cast): 播放页接入投屏（数据适配+切集联动+投屏时本地暂停）"
```

---

## Task 5: 端到端真机验收

**目的**：对照设计文档第 14 节验收标准，逐项真机验证。发现问题就地修。

**Files:** 无固定（按发现的问题修）

- [ ] **Step 1: 真机走查验收清单**

用自定义基座运行，进入一部多集剧集的播放页：

1. APP 端播放页右上角出现投屏按钮；H5 端不出现（条件编译）。
2. 点投屏 → 内置面板 → 搜到电视 → 选设备 → **当前集在电视播放**。
3. 面板内 播放/暂停/Seek/音量/停止 在电视生效。
4. 面板内点「下一集」/ 选集列表某集 → **电视跟随播放新集**，手机选集高亮同步。
5. 投屏期间手机本地播放器**暂停**（无双重声音）；点停止/断开 → 本地恢复播放。
6. 退出播放页再进入 → 无事件监听泄漏（投屏状态正常）。

- [ ] **Step 2: 修复验收发现的问题**

常见问题与对策：
- 切集后电视没换集 → 检查 `handleEpisodeChange` 是否 `await resolveAndPlay`（playUrl 是否更新）。
- 投屏期间手机还在播 → 检查 `castStart` 事件是否触发 `handleCastingChange(true)`（真机看 useDlna 日志，必要时调整 state 判断）。
- 搜不到设备/投不上 → 见 Task 1 Step 4 排障；用 `inspectCastMediaSource` 预检 URL（`inspectCastMediaSource({ media })` 看 castable/riskFlags）。

- [ ] **Step 3: Commit 修复**

```bash
git -C /Users/songyu/wlsk/zplayer add -A
git -C /Users/songyu/wlsk/zplayer commit -m "fix(cast): 端到端验收修复"
```

- [ ] **Step 4: 移除调试页（可选）**

cast-demo 页验证使命完成，可删除：

```bash
rm -rf src/pages/cast-demo
git -C /Users/songyu/wlsk/zplayer add -A
git -C /Users/songyu/wlsk/zplayer commit -m "chore(cast): 移除投屏调试页"
```

（也可保留作为后续排障入口。）

---

## Task 6: 收尾 — lint + type-check

**Files:** 按需（可能加类型声明文件）

- [ ] **Step 1: 全量 lint**

```bash
pnpm lint:fix
```
Expected：无 error。

- [ ] **Step 2: type-check**

```bash
pnpm type-check
```

UTS 插件 `@/uni_modules/lizhao-cast-screen` 的导入在 `vue-tsc` 下可能报"找不到模块声明"。处理方式（二选一）：

**方案 A（推荐，零维护）**：`useDlna.ts` 顶部导入已用 `const cast = CastScreen as any` 兜底；若 `import` 行本身报错，在该行上方加：

```ts
// @ts-expect-error UTS 插件由 uni-app 编译期处理，type-check 时无类型声明
import * as CastScreen from '@/uni_modules/lizhao-cast-screen'
```

**方案 B**：创建 `src/types/lizhao-cast-screen.d.ts` 声明模块（把 `interface.uts` 的类型抄进来），维护成本较高，除非需要严格类型。

- [ ] **Step 3: Commit**

```bash
git -C /Users/songyu/wlsk/zplayer add -A
git -C /Users/songyu/wlsk/zplayer commit -m "chore(cast): 收尾 lint 与 type-check"
```

---

## Self-Review（写计划后自检）

**1. Spec coverage（对照设计文档）：**
- §2 目标体验（搜设备/投屏/控制/切集）→ Task 1 验证 + Task 2-4 实现。✅
- §5 架构 useDlna → Task 2。✅
- §6 数据适配（仅当前集带 url）→ Task 4 `getCastEpisodes`。✅
- §7 切集联动时序 → Task 4 `handleEpisodeChange` + Task 2 `handleEvent`。✅
- §8 平台差异（#ifdef APP-PLUS + capabilities）→ Task 3 按钮 + Task 2 `refreshCapabilities`。✅
- §9 投屏期间本地暂停 → Task 4 `handleCastingChange`（yb-video pause/play 已确认）。✅
- §10 错误处理 → Task 2 各 fail 回调 toast。✅
- §11 构建部署（基座/ATS/gitignore）→ Task 1 + 已 commit。✅
- §14 验收标准 → Task 5 逐条。✅
- §15 直播/iOS/增强 → 非目标，正确未纳入。✅

**2. Placeholder scan：** 无 TBD/TODO；每步含完整代码或确切命令。图标 name 与 state 字符串标注了"以实测调整"，属合理执行指引而非 placeholder。✅

**3. Type consistency：** `CastMedia`/`CastEpisodeItem`/`UseDlnaOptions` 在 Task 2 定义，Task 4 引用一致；`buildCastMedia`/`getCastEpisodes`/`handleEpisodeChange`/`handleCastingChange` 跨 Task 命名一致。✅

**4. 风险项：** casting 状态机依赖真机事件字段（castStart/stateChange.state/disconnected），Task 5 Step 2 给了排障路径；UTS 类型 Task 6 处理。✅
