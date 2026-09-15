# Morphicons 集成评审（desktop 端）

> 时间：2026-09
> 范围：`apps/desktop/src` 全量扫描
> 结论：11 处 A↔B 切换已接入；剩余场景因结构/fill 限制明确跳过

## 库简介

[morphicons](https://www.morphicons.com/) 是「图标变形动画引擎」**而非图标库**——零图标、零运行时依赖、~6.5KB gzip、Spring physics。Vue 集成：`morphicons/vue` 子路径导出 `<MorphIcon>` 组件。

```vue
<MorphIcon
  :icon="isPlaying ? PAUSE_D : PLAY_D"  <!-- d 字符串：两端 subpath 数量对齐 -->
  :size="18"
  :stroke-width="2"
  spring="snappy"
  reduced-motion="user"
/>
```

**关键约束**：
- **强制 `fill="none"` + `stroke="currentColor"`**（Vue 绑定写死）—— 仅适合 stroke 风格图标
- **两端 subpath 数量需对齐**——morphicons 用 2D Procrustes + 极坐标插值对齐两端形状，subpath 错位会闪
- 仅 `icon`（A↔B 切换）、`from/to/progress`（受控）、`morphTo()`（命令式）三模式

## 已接入 11 处

| 位置 | 切换 | subpath 对齐 | 文件 |
|---|---|---|---|
| FooterPlayer 播放/暂停 | ▶ ↔ ⏸ | 1↔2 | `components/FooterPlayer.vue` |
| FooterPlayer 音量 | 高音 ↔ 静音 | 3↔3 | `components/FooterPlayer.vue` |
| FooterPlayer TTS | ▶ ↔ ⏸ | 1↔2 | `components/FooterPlayer.vue` |
| MusicPlayer 播放/暂停 | ▶ ↔ ⏸ | 1↔2 | `components/music/MusicPlayer.vue` |
| AudioMiniBar 播放/暂停 | ▶ ↔ ⏸ | 1↔2 | `components/audio/AudioMiniBar.vue` |
| AudioPlayer 播放/暂停 | ▶ ↔ ⏸ | 1↔2 | `views/audio/AudioPlayer.vue` |
| AudioPlayer 音量 | 高音 ↔ 静音 | 3↔3 | `views/audio/AudioPlayer.vue` |
| MiniVideoPlayer 播放/暂停 | ▶ ↔ ⏸ | 1↔2 | `components/MiniVideoPlayer.vue` |
| TopBarTheme 主题 | ☀ ↔ ☾ | 9↔9 | `components/TopBarTheme.vue` |
| ComicReader 主题 | ☀ ↔ ☾ | 9↔9 | `views/comic/ComicReader.vue` |
| App.vue 侧栏 toggle | 展开 ↔ 收起 | 5↔5 | `App.vue` |
| NovelDetail 书架 | Book ↔ + | 2↔2 | `views/novel/NovelDetail.vue` |

**d 字符串统一策略**：

```ts
// 所有 ▶ ↔ ⏸ 共用这俩 d：
const PLAY_ICON_D = 'M6 4l14 8-14 8V4z'
const PAUSE_ICON_D = 'M6 4h4v16H6zM14 4h4v16h-4z'

// 所有音量按钮共用：
const VOLUME_HIGH_D = 'M11 4.702a.705.705 ... zM16 9a5 5 0 0 1 0 6M19.364 18.364 ...'
const VOLUME_MUTE_D = 'M11 4.702a.7.7 ... z m5.5 9.798L21 20M16.5 9.5l5 5'

// ☀ ↔ ☾ 自画 9-subpath（ionicons5 的 SunnyOutline 是 8 path + 1 circle 跟月牙结构错位）
const SUN_ICON_D = 'M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10zM12 2v3M12 19v3M4.22 4.22l2.12 2.12M17.66 17.66l2.12 2.12M2 12h3M19 12h3M4.22 19.78l2.12-2.12M17.66 6.34l2.12-2.12'
const MOON_ICON_D = 'M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79zM12 2v1.5M12 20.5v1.5M4.93 4.93l1.06 1.06M18.01 18.01l1.06 1.06M2 12h1.5M20.5 12h1.5M4.93 19.07l1.06-1.06M18.01 5.99l1.06-1.06'
```

## 跳过的场景（9 处 + 填坑记录）

| 场景 | 跳过原因 |
|---|---|
| Heart/Bookmark 实心/空心（`Heart`↔`HeartOutline`、`BookmarkSharp`↔`BookmarkOutline`） | morphicons 强制 `fill="none"`，不能表达 fill 切换 |
| 循环模式三态 `ListOutline`↔`RepeatOutline`↔`ShuffleOutline` | subpath 数量 6/4/5 差异大；3 态需要命令式 `morphTo()` 状态机 |
| WindowControls 最大/还原（10×10） | 尺寸极小 + subpath 1↔2，视觉收益小 |
| NovelDetail 导出 `StopOutline`↔`DownloadOutline` | subpath 1↔3 差异大；用户低频操作 |
| ComicDetail 书架 `Checkmark`↔`AddOutline` | subpath 1↔2 差异较大；NovelDetail 已用同款 Book↔Add |
| Player.vue 字幕菜单 chevron（CSS rotate 180°） | 同一图标旋转，不是 A↔B 形变 |
| Player.vue cache 状态三态 | morphicons 仅擅长 A↔B，三态需命令式 API |
| mobile 端 `VideoMiniPlayer` ▶↔⏸ | 端用 wot-design-uni 的 `<wd-icon :name="...">` 字符串接口，不接受 Vue 组件 |
| tv 端 `FooterPlayer` ▶↔⏸ | morphicons 装在 `apps/desktop`；跨端需移到 root 或 `@zplayer/app-core`，成本 vs 收益不划算（仅 1 处切换） |

## 适配规律

**适合 morphicons**：
- 两端都是**纯 stroke 风格**（fill=none + stroke=currentColor）
- 两端 subpath 数量**相等**（1↔1、2↔2、3↔3），同结构同位置
- 用户**频繁交互**的视觉元素（播放/暂停/音量/主题/导航）
- 用户能在视觉上**清楚辨认 A 和 B 各自是什么**

**不适合**：
- 涉及 **fill 切换**（实心 ↔ 空心）
- **同一图标旋转指示状态**（用 CSS `transform: rotate()` 即可，morphicons 过度）
- **subpath 数量差异大**（如 1↔3、4↔6）—— 形变中段会"乱"
- **三态及以上**（需命令式 API 状态机，复杂度高）
- **极小尺寸**（<16px，形变几乎不可见）
- **低频操作**（用户一年点几次，动画效果边际收益低）

## 接入操作要点

1. **同款 d 字符串常量化共享**——所有 ▶↔⏸ 共用 `PLAY_ICON_D` / `PAUSE_ICON_D`；所有音量共用高音/静音；所有主题共用 ☀/☾
2. **spring 预设统一**——`"snappy"` ~400ms，与 OS reduce-motion 协调
3. **`reduced-motion="user"`**——尊重系统设置，OS 减弱动效时降级为瞬切
4. **icon 颜色走 currentColor**——让 MorphIcon 继承父级 `color: #fff` 等样式
5. **size 跟原 svg width/height 一致**——避免视觉突变
6. **新加 d 字符串时用 lucide 同结构路径**——避免引入跨结构兼容问题

## 验证手段（不依赖浏览器）

```bash
# 1. 解析两端 subpath 数量必须相等
node --input-type=module -e "const s='...两端 d 字符串...'; console.log((s.match(/M/g) || []).length)"

# 2. 跑 morphicons core 验证形变过程（无需 Vue/浏览器）
node --input-type=module -e "
let rafQ = []
globalThis.requestAnimationFrame = (cb) => { const id = rafQ.length; rafQ.push({ id, cb }); return id }
function tick() { const now = Date.now(); const p = rafQ; rafQ = []; p.forEach(r => r.cb(now)) }
function makeFakeEl() { let d = ''; return { setAttribute: (k, v) => { if (k === 'd') d = v }, getD: () => d } }
const { createMorph } = await import('morphicons/dom')
const el = makeFakeEl()
const m = createMorph(el, A_D)
m.morphTo(B_D, 'snappy')
for (let i = 0; i < 30; i++) { await new Promise(r => setTimeout(r, 16)); tick() }
"

# 3. 用 resvg-js 渲染两端 d 字符串成 PNG，肉眼确认 A/B 各自能辨认
node --input-type=module -e "
import { Resvg } from '@resvg/resvg-js'
const r = new Resvg('<svg ...><path d=\"...两端 d 字符串...\"/></svg>', { fitTo: { mode: 'width', value: 96 } })
import('fs').writeFileSync('/tmp/preview.png', r.render().asPng())
"
```

## 后续推广建议

**暂不推广到 mobile/tv 端**——morphicons 装在 `apps/desktop`，跨端需移到 root 或 `@zplayer/app-core`。当前仅 1~2 处可接场景（tv FooterPlayer、mobile VideoMiniPlayerHost），跨端迁移成本 > 收益。

如未来要推广：
- 把 morphicons 装到 `@zplayer/app-core`（desktop+tv 共享 Vue 渲染层）
- mobile 端需绕过 wot-design-uni（用 raw SVG 替代 `<wd-icon>` 在 morphicons 适配的场景）
