# Z宝 桌宠深度重设计 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 `apps/desktop/pet.html` 桌宠 Z宝 从"静态可爱"升级为"应景 + 灵动 + 有反馈"——根据天气切换情绪/配饰/问候，入场动画 + 浮动按钮 + 响应式微表情，配色加暖色点缀。

**Architecture:** 单文件渐进增强（spec §2）。`pet.html`（HTML/CSS/SVG 单文件）+ `pet/main.js`（vanilla JS 入口）保持不动结构，新增 `pet/weather-logic.js`（纯函数零 DOM 依赖，可单测）。天气数据从 `localStorage.weather` 读（pinia persist 跨 BrowserWindow 共享）。

**Tech Stack:** Electron 透明悬浮窗、vanilla JS（ESM）、SVG/CSS 动画、vitest（node 环境）。

**提交约定（用户明确指示）:** 每完成一个 Task 暂停，报告"已改完等审核"，**不 git add/commit**。等用户明确说"提交"才执行。多文件提交用 `git commit -- <path>` 限定路径。

**参考文档:** `docs/superpowers/specs/2026-08-10-pet-redesign-design.md`（已提交，commit `1d50328`）

---

## 文件结构

| 文件 | 责任 | 改动类型 |
|---|---|---|
| `apps/desktop/src/pet/weather-logic.js` | 天气联动纯逻辑（分类/台词/AI 注入/prompt 建议），零 DOM 依赖 | **新建** |
| `apps/desktop/src/pet/weather-logic.test.js` | classifyWeather / parseWeatherRaw / buildSystemHint 单测 | **新建** |
| `apps/desktop/src/pet/main.js` | 入口：DOM 操作 / 事件 / 动画触发，import weather-logic | 修改（541 → ~750 行） |
| `apps/desktop/pet.html` | HTML + CSS + SVG（情绪 mouth / 配饰 g / 浮动按钮 / 入场气泡 / 卡片样式） | 修改（382 → ~650 行） |

**不动**：`packages/shared/src/weather/*`、`apps/desktop/electron/main.js`、主窗口 TopBarWeather.vue。

---

## Task 1: weather-logic 纯函数 + 单测（TDD）

**Files:**
- Create: `apps/desktop/src/pet/weather-logic.js`
- Create: `apps/desktop/src/pet/weather-logic.test.js`

- [ ] **Step 1: 写失败测试**

创建 `apps/desktop/src/pet/weather-logic.test.js`：

```js
import { describe, it, expect } from 'vitest'
import { classifyWeather, parseWeatherRaw, buildSystemHint } from './weather-logic'

describe('classifyWeather', () => {
  const mk = (weather, temp, aqi = 50, alarms = []) => ({ now: { weather, temp, aqi }, alarms })

  it('晴凉爽 → happy/null/sunny', () => {
    expect(classifyWeather(mk('晴', 28))).toEqual({ emotion: 'happy', accessory: null, scene: 'sunny' })
  })
  it('晴热(≥30) → mellow/shades/hot', () => {
    expect(classifyWeather(mk('晴', 32))).toEqual({ emotion: 'mellow', accessory: 'shades', scene: 'hot' })
  })
  it('雨 → mellow/umbrella/rain', () => {
    expect(classifyWeather(mk('小雨', 20))).toEqual({ emotion: 'mellow', accessory: 'umbrella', scene: 'rain' })
  })
  it('雪 → mellow/scarf/snow', () => {
    expect(classifyWeather(mk('中雪', -2))).toEqual({ emotion: 'mellow', accessory: 'scarf', scene: 'snow' })
  })
  it('冷(<5°C 无雪) → mellow/scarf/cold', () => {
    expect(classifyWeather(mk('阴', 3))).toEqual({ emotion: 'mellow', accessory: 'scarf', scene: 'cold' })
  })
  it('多云 → idle/null/mild', () => {
    expect(classifyWeather(mk('多云', 18))).toEqual({ emotion: 'idle', accessory: null, scene: 'mild' })
  })
  it('雾 → mellow/mask/haze', () => {
    expect(classifyWeather(mk('雾', 15))).toEqual({ emotion: 'mellow', accessory: 'mask', scene: 'haze' })
  })
  it('aqi>150 → mellow/mask/haze', () => {
    expect(classifyWeather(mk('多云', 20, 200))).toEqual({ emotion: 'mellow', accessory: 'mask', scene: 'haze' })
  })
  it('预警优先（即使晴天）→ alert/alert/alert', () => {
    expect(classifyWeather(mk('晴', 28, 50, [{ title: '暴雨橙色预警' }])).toEqual({ emotion: 'alert', accessory: 'alert', scene: 'alert' })
  })
  it('无数据 → idle/null/unknown', () => {
    expect(classifyWeather(null)).toEqual({ emotion: 'idle', accessory: null, scene: 'unknown' })
    expect(classifyWeather({})).toEqual({ emotion: 'idle', accessory: null, scene: 'unknown' })
  })
  it('temp 为 null 不触发 cold/hot', () => {
    expect(classifyWeather(mk('晴', null)).toEqual({ emotion: 'happy', accessory: null, scene: 'sunny' })
  })
})

describe('parseWeatherRaw', () => {
  it('null/空 → null', () => {
    expect(parseWeatherRaw(null)).toBeNull()
    expect(parseWeatherRaw('')).toBeNull()
  })
  it('无效 JSON → null', () => {
    expect(parseWeatherRaw('{bad')).toBeNull()
  })
  it('pinia persist 结构 → data', () => {
    const raw = JSON.stringify({ city: { province: '广东', city: '广州' }, data: { now: { weather: '晴', temp: 28 }, updatedAt: Date.now() } })
    const w = parseWeatherRaw(raw)
    expect(w.now.weather).toBe('晴')
  })
  it('过期(>6h) → null', () => {
    const raw = JSON.stringify({ data: { now: { weather: '晴', temp: 28 }, updatedAt: Date.now() - 7 * 3600 * 1000 } })
    expect(parseWeatherRaw(raw)).toBeNull()
  })
})

describe('buildSystemHint', () => {
  it('无数据 → 只 base，不含"当前天气"', () => {
    const hint = buildSystemHint(null)
    expect(hint).toContain('你是 Z宝')
    expect(hint).not.toContain('当前天气')
  })
  it('有数据 → 注入天气', () => {
    const w = { city: { city: '广州' }, now: { weather: '晴', temp: 28, aqiName: '优' }, alarms: [] }
    const hint = buildSystemHint(w)
    expect(hint).toContain('广州')
    expect(hint).toContain('28°')
    expect(hint).toContain('晴')
    expect(hint).toContain('空气优')
  })
  it('有预警 → 注入预警', () => {
    const w = { city: { city: '广州' }, now: { weather: '暴雨', temp: 25 }, alarms: [{ title: '暴雨红色预警' }] }
    expect(buildSystemHint(w)).toContain('暴雨红色预警')
  })
})
```

- [ ] **Step 2: 跑测试看失败**

```bash
cd /Users/songyu/wlsk/zplayer/apps/desktop && pnpm vitest run src/pet/weather-logic.test.js
```
Expected: FAIL（`Cannot find module './weather-logic'`）

- [ ] **Step 3: 写实现**

创建 `apps/desktop/src/pet/weather-logic.js`：

```js
// apps/desktop/src/pet/weather-logic.js
// Z宝 桌宠天气联动纯逻辑：零 DOM 依赖，可单测。
// main.js import 这些函数，配合 DOM 操作应用情绪/配饰/greeting。

/** 6 小时视为过期（ms）—— 主窗口 TopBar 30 分钟刷新，正常不会触发 */
const WEATHER_STALE_MS = 6 * 60 * 60 * 1000

/** 解析 localStorage.weather 原始字符串 → WeatherData 或 null（含过期检查）*/
export function parseWeatherRaw(raw) {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw)
    const data = parsed?.data?.now ? parsed.data : parsed
    if (!data?.now) return null
    if (data.updatedAt && Date.now() - data.updatedAt > WEATHER_STALE_MS) return null
    return data
  } catch {
    return null
  }
}

/** 天气分类 → { emotion, accessory, scene }。优先级：预警 > 雾霾 > 雪 > 冷 > 雨 > 晴热 > 晴 > 默认 */
export function classifyWeather(w) {
  if (!w?.now) return { emotion: 'idle', accessory: null, scene: 'unknown' }
  const { weather, temp, aqi } = w.now
  const alarms = w.alarms || []
  if (alarms.length)                        return { emotion: 'alert',  accessory: 'alert',    scene: 'alert' }
  if (/雾|霾/.test(weather) || (aqi != null && aqi > 150))
                                            return { emotion: 'mellow', accessory: 'mask',     scene: 'haze' }
  if (/雪/.test(weather))                    return { emotion: 'mellow', accessory: 'scarf',    scene: 'snow' }
  if (temp != null && temp < 5)             return { emotion: 'mellow', accessory: 'scarf',    scene: 'cold' }
  if (/雨/.test(weather))                    return { emotion: 'mellow', accessory: 'umbrella', scene: 'rain' }
  if (/晴/.test(weather) && temp != null && temp >= 30)
                                            return { emotion: 'mellow', accessory: 'shades',    scene: 'hot' }
  if (/晴/.test(weather))                    return { emotion: 'happy',  accessory: null,       scene: 'sunny' }
  return                                            { emotion: 'idle',   accessory: null,       scene: 'mild' }
}

/** 台词库（每种 scene 一个函数，输入 WeatherData 返回问候语）*/
export const GREETINGS = {
  alert:  (w) => `⚠️ ${w.alarms[0].title}，尽量别出门哦～`,
  haze:   (w) => `今天空气${w.now.aqiName || '不太好'}，出门记得戴口罩😷`,
  snow:   () => `下雪啦❄️ 路滑慢走，注意保暖～`,
  cold:   (w) => `才 ${Math.round(w.now.temp)}°，多穿点别着凉了`,
  rain:   () => `下雨啦☔ 记得带伞，慢点走～`,
  hot:    (w) => `${Math.round(w.now.temp)}° 好热🥵 多喝水，小心中暑`,
  sunny:  () => `今天阳光真好☀️ 想看点什么、聊点什么？`,
  mild:   (w) => `${w.now.weather}${w.now.temp != null ? ' ' + Math.round(w.now.temp) + '°' : ''}，想做点什么呢？`,
  unknown: () => '你好呀，我是 Z宝<br>有什么想聊的，点下面输入框问我～',
}

/** 根据 scene 取问候语 */
export function getGreeting(w, scene) {
  const fn = GREETINGS[scene] || GREETINGS.unknown
  return w ? fn(w) : GREETINGS.unknown()
}

/** 建议 prompt（按 scene + 时段）。固定 2 个 + 动态 2 个 */
export function suggestPrompts(scene) {
  const hour = new Date().getHours()
  const isNight = hour >= 22 || hour < 6
  const fixed = [
    { icon: '🎬', text: '推荐一部电影' },
    { icon: '📖', text: '找本小说看' },
  ]
  const dynamicMap = {
    alert:    [{ icon: '🏠', text: '宅家推荐' }, { icon: '🎬', text: '来点轻松的' }],
    haze:     [{ icon: '😷', text: '宅家推荐' }, { icon: '🎬', text: '来点轻松的' }],
    snow:     [{ icon: '🔥', text: '找部暖的' }, { icon: '📖', text: '看点长的' }],
    cold:     [{ icon: '🔥', text: '找部暖的' }, { icon: '📖', text: '看点长的' }],
    rain:     [{ icon: '☔', text: '雨天适合看啥' }, { icon: '🎵', text: '来首歌' }],
    hot:      [{ icon: '🎵', text: '来首歌' }, { icon: '☀️', text: '推荐清爽点的' }],
    sunny:    [{ icon: '🎵', text: '来首歌' }, { icon: '☀️', text: '适合看啥' }],
    mild:     [{ icon: '🎵', text: '来首歌' }, { icon: '☀️', text: '适合看啥' }],
    unknown:  [{ icon: '🎵', text: '来首歌' }, { icon: '☀️', text: '适合看啥' }],
  }
  const dynamic = [...(dynamicMap[scene] || dynamicMap.unknown)]
  if (isNight) dynamic[1] = { icon: '🌙', text: '睡前故事' }
  return [...fixed, ...dynamic]
}

/** 构建 AI system hint（注入天气上下文）*/
export function buildSystemHint(w) {
  const base = '你是 Z宝，ZPlayer 桌面播放器的 AI 助手。回答简洁友好；推荐电影 / 小说 / 漫画 / 音乐时，请每行一个，用「类型：《名称》」格式（音乐可附歌手），例如：\n电影：《流浪地球2》\n小说：《三体》\n漫画：《海贼王》\n音乐：《晴天》周杰伦\n这样 Z宝 就能搜索并展示可点击的卡片。'
  if (!w?.now) return base
  const ctx = [
    `当前天气：${w.city?.city || ''}，${Math.round(w.now.temp)}°，${w.now.weather}`,
    w.now.aqiName ? `空气${w.now.aqiName}` : null,
    w.alarms?.length ? `气象预警：${w.alarms[0].title}` : null,
  ].filter(Boolean).join('，')
  return `${base}\n\n${ctx}。回答可自然呼应天气（雨天推室内活动、冷天提醒保暖），但不要每句都提。`
}
```

- [ ] **Step 4: 跑测试看通过**

```bash
cd /Users/songyu/wlsk/zplayer/apps/desktop && pnpm vitest run src/pet/weather-logic.test.js
```
Expected: PASS（12 + 4 + 3 = 19 用例全过）

- [ ] **Step 5: 暂停等审核**

报告：Task 1 完成，weather-logic 纯函数 + 19 个单测全过。**不 commit**，等用户审核。

---

## Task 2: pet.html CSS 基础改造（配色变量 + bug 修复）

**Files:**
- Modify: `apps/desktop/pet.html:7-19`（`:root` 变量）
- Modify: `apps/desktop/pet.html:18`（`--shadow`）
- Modify: `apps/desktop/pet.html:86`（删悬空注释，Task 7 落地 `.pet-actions` 后保留指向注释）
- Modify: `apps/desktop/pet.html:89-95`（`.menu` 修重复声明）
- Modify: `apps/desktop/pet.html:354`（placeholder 文案）

- [ ] **Step 1: 改 `:root` 变量（加暖色辅助 + 阴影改微暖灰）**

把 `pet.html:7-19` 的 `:root` 块替换为：

```css
:root {
  --accent: #3b82f6;
  --accent-light: #38bdf8;
  --accent-dark: #2563eb;
  --warm: #fb7185;
  --warm-soft: #fda4af;
  --warm-glow: rgba(251, 113, 133, .35);
  --ink: #1e293b;
  --ink-soft: #64748b;
  --ink-faint: #94a3b8;
  --surface: rgba(255, 255, 255, .82);
  --surface-solid: #ffffff;
  --line: rgba(226, 232, 240, .6);
  --radius: 18px;
  --shadow: 0 20px 50px rgba(80, 60, 80, .13), 0 6px 20px rgba(80, 60, 80, .06);
}
```

- [ ] **Step 2: 修 `.menu` 重复声明**

把 `pet.html:89-95` 的 `.menu` 块替换为（删掉重复的 `box-shadow` / `padding` / `-webkit-app-region`）：

```css
.menu {
  position: fixed; min-width: 148px; display: none; z-index: 30;
  background: rgba(255, 255, 255, .96); border: 1px solid var(--line); border-radius: 12px;
  box-shadow: 0 12px 36px rgba(15, 23, 42, .18); padding: 5px; -webkit-app-region: no-drag;
  backdrop-filter: blur(12px);
}
```

- [ ] **Step 3: 删悬空注释（line 86）**

把 `pet.html:86` 的 `/* 角色周围的按钮：平时隐藏，hover 才浮现 */` 替换为：

```css
/* 浮动快捷按钮：见 .pet-actions（Task 7 落地）*/
```

- [ ] **Step 4: 修 placeholder（line 354）**

把 `pet.html:354` 的 placeholder 替换为：

```html
<input class="chat-input" id="chatInput" placeholder="想聊点啥…（Enter 发送）" />
```

- [ ] **Step 5: 验证**

启动桌面端 dev（用户手动）：
```bash
pnpm dev:desktop
```
确认 pet 窗口正常显示，无 CSS 解析错误（DevTools Console 无报错）。菜单 hover 看阴影一致。

- [ ] **Step 6: 暂停等审核**

报告：Task 2 完成，配色变量 + 3 处 bug 修复。**不 commit**。

---

## Task 3: SVG 新增情绪 mouth + 爱心眼 + 配饰组（HTML 结构 + CSS 切换）

**Files:**
- Modify: `apps/desktop/pet.html`（SVG 区域 line 269-332，新增子元素）
- Modify: `apps/desktop/pet.html`（`<style>` 内新增情绪/配饰 CSS）

**设计规格**（实现时按此算坐标，viewBox 是 `0 0 160 172`，角色中心 x=80）：

| 元素 | 位置 | 配色 |
|---|---|---|
| `mouth--happy` | 嘴部 (cx≈80, cy≈90)，弧度比 smile 更弯 | `stroke="#0f172a"` |
| `mouth--flat` | 嘴部短线 (74,92)→(86,92) | `stroke="#0f172a"` |
| `mouth--awe` | 嘴部大椭圆 (cx=80,cy=94,rx=7,ry=9) | `stroke="#0f172a"` |
| `eyes-love` | 替换双眼位置 (61,68) (99,68)，心形 path | `fill="#fb7185"` |
| `acc--umbrella` | 头顶上方 (cx=80,cy≈2)，伞盖 path + 伞柄 line | 伞盖 `fill="#fb7185"`，柄 `stroke="#94a3b8"` |
| `acc--scarf` | 脖子 (y≈124-132)，弧形 path + 飘带 | `fill="#dc2626"` |
| `acc--shades` | 盖双眼 (50-72, 88-110, y≈62-76)，两个圆角矩形 + 鼻梁 line | `fill="#1e293b"` |
| `acc--mask` | 盖嘴下半脸 (58-102, 86-104)，椭圆 path + 挂耳线 | `fill="#e2e8f0" stroke="#cbd5e1"` |
| `acc--alert` | 头顶上方 (cx=80, cy≈3, r≈9)，黄圆 + `!` 字符 | `fill="#fbbf24"` |

- [ ] **Step 1: 在 SVG 内新增 3 个 mouth path（happy/flat/awe）+ 爱心眼组**

> ⚠️ **不改现有 class 名**：保留 `mouth-smile`（line 320）/ `mouth-o`（line 321）原名，避免破坏现有 CSS（line 78-80）。只**新增** 3 个 path + 爱心眼，用新 class `mouth--xxx`。

在 `pet.html` 现有 `mouth-o` circle 之后（line 321 后）新增：

```svg
<!-- 情绪嘴（默认隐藏，由 body class 联动）-->
<path class="mouth--happy" d="M70 88 Q 80 100 90 88" fill="none" stroke="#0f172a" stroke-width="2.5" stroke-linecap="round"/>
<path class="mouth--flat" d="M74 92 L 86 92" fill="none" stroke="#0f172a" stroke-width="2.5" stroke-linecap="round"/>
<path class="mouth--awe" d="M 73 94 A 7 9 0 0 0 87 94 A 7 9 0 0 0 73 94 Z" fill="none" stroke="#0f172a" stroke-width="2.5"/>
```

- [ ] **Step 2: 新增爱心眼组（默认隐藏）**

在现有眼睛元素后（line 315 后）新增：

```svg
<g class="eyes-love">
  <path d="M61 64 C 58 60 53 60 53 65 C 53 70 61 74 61 74 C 61 74 69 70 69 65 C 69 60 64 60 61 64 Z" fill="#fb7185"/>
  <path d="M99 64 C 96 60 91 60 91 65 C 91 70 99 74 99 74 C 99 74 107 70 107 65 C 107 60 102 60 99 64 Z" fill="#fb7185"/>
</g>
```

- [ ] **Step 3: 新增配饰容器组（5 个子组，默认隐藏）**

在 SVG 闭合 `</svg>` 前（line 332 前）新增：

```svg
<g class="accessories">
  <!-- 雨伞 -->
  <g class="acc acc--umbrella">
    <path d="M52 8 Q 80 -4 108 8 Q 108 14 80 14 Q 52 14 52 8 Z" fill="#fb7185"/>
    <line x1="80" y1="14" x2="80" y2="34" stroke="#94a3b8" stroke-width="2"/>
    <path d="M75 34 Q 80 30 85 34" fill="none" stroke="#94a3b8" stroke-width="2"/>
  </g>
  <!-- 围巾 -->
  <g class="acc acc--scarf">
    <path d="M48 122 Q 80 132 112 122 L 114 132 Q 80 142 46 132 Z" fill="#dc2626"/>
    <path d="M106 130 L 116 148 L 108 148 L 100 132 Z" fill="#b91c1c"/>
  </g>
  <!-- 墨镜 -->
  <g class="acc acc--shades">
    <rect x="48" y="60" width="24" height="16" rx="5" fill="#1e293b"/>
    <rect x="88" y="60" width="24" height="16" rx="5" fill="#1e293b"/>
    <line x1="72" y1="66" x2="88" y2="66" stroke="#1e293b" stroke-width="2.5"/>
  </g>
  <!-- 口罩 -->
  <g class="acc acc--mask">
    <path d="M56 86 Q 80 96 104 86 L 104 104 Q 80 112 56 104 Z" fill="#e2e8f0" stroke="#cbd5e1" stroke-width="1.5"/>
    <line x1="56" y1="88" x2="48" y2="82" stroke="#cbd5e1" stroke-width="2" stroke-linecap="round"/>
    <line x1="104" y1="88" x2="112" y2="82" stroke="#cbd5e1" stroke-width="2" stroke-linecap="round"/>
  </g>
  <!-- 预警感叹号 -->
  <g class="acc acc--alert">
    <circle cx="80" cy="4" r="10" fill="#fbbf24" stroke="#fff" stroke-width="1.5"/>
    <text x="80" y="9" text-anchor="middle" font-size="13" font-weight="900" fill="#1e293b" font-family="Arial, sans-serif">!</text>
  </g>
</g>
```

- [ ] **Step 4: 加情绪/配饰 CSS 切换规则**

> 现有 `.mouth-o` / `body.pet--thinking .mouth-smile` 等规则（line 78-80）**保留不动**。新增规则只针对新增 class + body class 联动。

在 `pet.html` 的 `<style>` 内（SVG 动画区后，line 84 附近）新增：

```css
/* ===== 情绪表情 ===== */
/* 新增 mouth 默认隐藏（mouth-smile / mouth-o 由现有规则管）*/
.mouth--happy, .mouth--flat, .mouth--awe { display: none; }
.eyes-love { display: none; }

/* happy：大笑 + 眯眼 */
body.pet--happy .mouth-smile { display: none; }
body.pet--happy .mouth--happy { display: block; }
body.pet--happy .eye { transform: scaleY(.5); }

/* mellow：抿嘴 + 半睁 */
body.pet--mellow .mouth-smile { display: none; }
body.pet--mellow .mouth--flat { display: block; }
body.pet--mellow .eye { transform: scaleY(.7); }

/* alert：惊讶大 O + 眼球上移 + 新增眉毛 */
body.pet--alert .mouth-smile { display: none; }
body.pet--alert .mouth--awe { display: block; }
body.pet--alert .pupil { transform: translateY(-3px); }

/* love（临时 0.6s）：爱心眼 + 大笑 */
body.pet--love .mouth-smile { display: none; }
body.pet--love .mouth--happy { display: block; }
body.pet--love .eye { display: none; }
body.pet--love .eyes-love { display: block; }

/* react-happy（收到消息叠加 0.5s）*/
body.pet--react-happy .mouth-smile { display: none; }
body.pet--react-happy .mouth--happy { display: block; }
body.pet--react-happy .eye { transform: scaleY(.5); }

/* ===== 天气配饰 ===== */
.acc { display: none; }
body.acc-umbrella .acc--umbrella,
body.acc-scarf .acc--scarf,
body.acc-shades .acc--shades,
body.acc-mask .acc--mask,
body.acc-alert .acc--alert { display: block; }
```

- [ ] **Step 5: 验证**

DevTools Console 临时测试：
```js
document.body.className = 'pet--happy'       // 眯眼 + 大笑
document.body.className = 'pet--mellow'      // 半睁 + 抿嘴
document.body.className = 'pet--alert'       // 惊讶 + 眼球上移
document.body.className = 'pet--love'        // 爱心眼
document.body.className = 'acc-umbrella'     // 雨伞
document.body.className = 'acc-scarf'        // 围巾
document.body.className = 'acc-shades'       // 墨镜
document.body.className = 'acc-mask'         // 口罩
document.body.className = 'acc-alert'        // 感叹号
```
每种状态视觉确认无错位（坐标可能需微调，偏差 > 5px 才调）。

- [ ] **Step 6: 暂停等审核**

报告：Task 3 完成，5 情绪 + 5 配饰 CSS 联动 OK。**不 commit**。

---

## Task 4: main.js 接入天气联动（情绪/配饰切换 + greeting 渲染）

**Files:**
- Modify: `apps/desktop/src/pet/main.js`（import weather-logic + 新增 applyWeatherState + greeting 渲染分支）

- [ ] **Step 1: 顶部 import weather-logic**

在 `pet/main.js:6`（`const $ = ...` 前）新增：

```js
import { parseWeatherRaw, classifyWeather, getGreeting } from './weather-logic'
```

> ⚠️ `pet.html:380` 是 `<script type="module" src="/src/pet/main.js">`，ESM import 可直接用相对路径。

- [ ] **Step 2: 新增 applyWeatherState 函数**

在 `pet/main.js` 的 `/* ---------- 窗口展开 / 收起 ---------- */` 块前新增：

```js
/* ---------- 天气联动 ---------- */

let currentWeather = null
let currentScene = 'unknown'

function refreshWeather() {
  const raw = localStorage.getItem('weather')
  currentWeather = parseWeatherRaw(raw)
  const cls = classifyWeather(currentWeather)
  currentScene = cls.scene
  // 情绪 class
  document.body.classList.remove('pet--idle', 'pet--happy', 'pet--mellow', 'pet--alert')
  document.body.classList.add('pet--' + cls.emotion)
  // 配饰 class（预警独占，其他互斥）
  document.body.classList.remove('acc-umbrella', 'acc-scarf', 'acc-shades', 'acc-mask', 'acc-alert')
  if (cls.accessory) document.body.classList.add('acc-' + cls.accessory)
}
```

- [ ] **Step 3: 改 toggleChat 调用 refreshWeather**

把 `pet/main.js:444-448`（`toggleChat` 内 `if (chatOpen)` 块）改为：

```js
  if (chatOpen) {
    config = loadConfig()
    refreshWeather()
    updateMeta()
    setTimeout(() => inputEl.focus(), 260)
  }
```

- [ ] **Step 4: 改 render() 空对话分支，用天气 greeting**

把 `pet/main.js:302-308`（`render()` 的空对话分支）替换为：

```js
  if (messages.length === 0) {
    const empty = document.createElement('div')
    empty.className = 'chat-empty msg--greeting'
    const greeting = getGreeting(currentWeather, currentScene)
    empty.innerHTML = `<span class="empty-emoji">🤖✨</span>${greeting}`
    listEl.appendChild(empty)
    return
  }
```

> ⚠️ Task 5 会把 `.chat-empty` 升级为带小头像 + 建议 prompt 的欢迎卡。本步先接 greeting 文案。

- [ ] **Step 5: 改 SYSTEM_HINT 用 buildSystemHint（Task 1 的 AI 注入）**

把 `pet/main.js:364` 的 `const SYSTEM_HINT = '...'` 整行删除，改为在 `send()` 内动态构建。

把 `pet/main.js:396`（`send()` 内 `messages: [...]` 行）里的 `SYSTEM_HINT` 引用改为 `buildSystemHint(currentWeather)`：

```js
import { parseWeatherRaw, classifyWeather, getGreeting, buildSystemHint } from './weather-logic'
```
（更新 Step 1 的 import 行，加 `buildSystemHint`）

`send()` 内：
```js
messages: [{ role: 'system', content: buildSystemHint(currentWeather) }, ...messages.slice(-30).map(({ role, content }) => ({ role, content }))],
```

- [ ] **Step 6: 启动时也调一次 refreshWeather（初始情绪）**

在 `pet/main.js:539`（`updateMeta()` 前）加：

```js
refreshWeather()
```

- [ ] **Step 7: 验证**

启动 desktop dev。主窗口 TopBar 确认有天气数据。打开 pet 窗口：
- Z宝 表情/配饰对应天气（如晴天 → 笑脸无配饰、雨天 → 撑伞抿嘴）
- 展开聊天，空对话显示天气问候语
- DevTools Console 手动改 localStorage 测试：
  ```js
  localStorage.setItem('weather', JSON.stringify({data:{now:{weather:'雪',temp:-2,aqi:50},updatedAt:Date.now(),alarms:[]}}))
  ```
  再点 Z宝 收起→展开，确认变围巾 + 抿嘴

- [ ] **Step 8: 暂停等审核**

报告：Task 4 完成，天气联动情绪/配饰/greeting 接通。**不 commit**。

---

## Task 5: 空状态 greeting 卡 + 建议 prompt

**Files:**
- Modify: `apps/desktop/pet.html`（`.chat-empty` CSS 重做 + `.prompt-chips` 新样式）
- Modify: `apps/desktop/src/pet/main.js`（`render()` 空对话分支渲染 prompt 按钮 + click 发送）

- [ ] **Step 1: 改 CSS `.chat-empty` + 新增 `.prompt-chips`**

把 `pet.html:148-149` 的 `.chat-empty` 样式块替换/扩展为：

```css
.chat-empty { margin: auto; text-align: center; color: var(--ink-faint); font-size: 12.5px; line-height: 1.9; padding: 16px 14px; }
.chat-empty .empty-avatar {
  width: 48px; height: 48px; border-radius: 50%; margin: 0 auto 10px;
  background: linear-gradient(135deg, #fff, #e8f3ff);
  box-shadow: 0 4px 14px rgba(56, 189, 248, .25), inset 0 -2px 6px rgba(56, 189, 248, .12);
  display: flex; align-items: center; justify-content: center; font-size: 26px;
}
.chat-empty .empty-greeting { color: var(--ink); font-size: 13.5px; font-weight: 600; margin-bottom: 4px; }
.chat-empty .empty-sub { color: var(--ink-faint); font-size: 12px; margin-bottom: 14px; }
.prompt-chips { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 6px; }
.prompt-chip {
  display: flex; align-items: center; gap: 5px; padding: 9px 11px;
  border: 1px solid var(--line); border-radius: 12px; background: rgba(255,255,255,.7);
  font-size: 12px; color: var(--ink-soft); cursor: pointer; font-family: inherit;
  transition: all .15s; -webkit-app-region: no-drag;
}
.prompt-chip:hover { border-color: var(--warm); color: var(--warm); background: #fff; transform: translateY(-1px); }
.prompt-chip:active { transform: scale(.96); }
.prompt-chip .pc-icon { font-size: 14px; flex: none; }
```

- [ ] **Step 2: 改 render() 空对话分支渲染头像 + greeting + prompt 按钮**

把 Task 4 Step 4 写的空对话分支替换为：

```js
  if (messages.length === 0) {
    const empty = document.createElement('div')
    empty.className = 'chat-empty msg--greeting'
    empty.innerHTML = `
      <div class="empty-avatar">🤖</div>
      <div class="empty-greeting">${getGreeting(currentWeather, currentScene)}</div>
      <div class="empty-sub">点下面快捷问法，或直接输入</div>
    `
    const chipsWrap = document.createElement('div')
    chipsWrap.className = 'prompt-chips'
    for (const p of suggestPrompts(currentScene)) {
      const chip = document.createElement('button')
      chip.className = 'prompt-chip'
      chip.innerHTML = `<span class="pc-icon">${p.icon}</span><span>${p.text}</span>`
      chip.addEventListener('click', () => {
        inputEl.value = p.text
        send()
      })
      chipsWrap.appendChild(chip)
    }
    empty.appendChild(chipsWrap)
    listEl.appendChild(empty)
    return
  }
```

更新 import（加 `suggestPrompts`）：
```js
import { parseWeatherRaw, classifyWeather, getGreeting, buildSystemHint, suggestPrompts } from './weather-logic'
```

- [ ] **Step 3: 验证**

启动 desktop dev，清空对话（点 btnClear）→ 展开 chat：
- 看到 🤖 头像 + 天气问候 + 4 个 prompt 按钮（2 固定 + 2 随天气/时段）
- 点 prompt → 自动填入 input + 发送，AI 回复正常
- DevTools 改 `localStorage.weather` 为雨/雪/预警，重新展开，确认 prompt 动态变化
- 改本地时间到 22 点后（或 mock `Date`），确认夜晚覆盖第二条 prompt 为 🌙 睡前故事

- [ ] **Step 4: 暂停等审核**

报告：Task 5 完成，空状态欢迎卡 + 动态 prompt。**不 commit**。

---

## Task 6: 入场动画 f

**Files:**
- Modify: `apps/desktop/pet.html`（`.hi-bubble` HTML + CSS keyframes + `.pet--entering` 样式）
- Modify: `apps/desktop/src/pet/main.js`（启动时播 + toggleChat 提前清气泡 + sessionStorage 防重）

- [ ] **Step 1: 加 `.hi-bubble` HTML**

在 `pet.html` 的 `.pet-stage` 内（line 264 后，`.pet-inner` 前）新增：

```html
<div class="hi-bubble" id="hiBubble">嗨～</div>
```

- [ ] **Step 2: 加 CSS `.hi-bubble` + 入场 keyframes + `.pet--entering` 样式**

在 `pet.html` `<style>` 末尾（line 258 `</style>` 前）新增：

```css
/* ===== 入场动画 ===== */
.hi-bubble {
  position: absolute; top: -6px; left: 50%; transform: translateX(-50%) scale(.6);
  padding: 6px 14px; border-radius: 14px; z-index: 25;
  background: linear-gradient(135deg, var(--warm), var(--warm-soft)); color: #fff;
  font-size: 13px; font-weight: 700; white-space: nowrap;
  box-shadow: 0 6px 18px rgba(251, 113, 133, .4);
  opacity: 0; pointer-events: none; -webkit-app-region: no-drag;
}
.hi-bubble::after {
  content: ''; position: absolute; bottom: -5px; left: 50%; transform: translateX(-50%);
  border: 6px solid transparent; border-top-color: var(--warm-soft); border-bottom: 0;
}
body.pet--entering .hi-bubble {
  animation: hi-bubble-in .3s cubic-bezier(.34, 1.56, .64, 1) .6s forwards,
             hi-bubble-out .3s ease-in 2.3s forwards;
}
@keyframes hi-bubble-in {
  from { opacity: 0; transform: translateX(-50%) scale(.6) translateY(8px); }
  to { opacity: 1; transform: translateX(-50%) scale(1) translateY(0); }
}
@keyframes hi-bubble-out {
  to { opacity: 0; transform: translateX(-50%) scale(.8) translateY(-4px); }
}
body.pet--entering .pet-svg {
  animation: pet-enter .6s cubic-bezier(.34, 1.56, .64, 1) forwards;
}
@keyframes pet-enter {
  from { opacity: 0; transform: translateX(-50%) translateY(60px); }
  to { opacity: 1; transform: translateX(-50%) translateY(0); }
}
/* 入场期间禁用 pet-float（避免动画冲突）*/
body.pet--entering .pet-svg { animation: pet-enter .6s cubic-bezier(.34, 1.56, .64, 1) forwards; }
```

- [ ] **Step 3: main.js 启动时播 + 2.6s 后清理**

在 `pet/main.js` 的 `/* ---------- 启动 ---------- */` 块（line 537）改为：

```js
/* ---------- 启动 ---------- */

refreshWeather()
updateMeta()
render()

// 入场动画（同一会话只播一次）
if (!sessionStorage.getItem('zplayer-pet-entered')) {
  document.body.classList.add('pet--entering')
  sessionStorage.setItem('zplayer-pet-entered', '1')
  setTimeout(() => {
    document.body.classList.remove('pet--entering')
    const bubble = document.getElementById('hiBubble')
    if (bubble) bubble.remove()
  }, 2700)
}
```

- [ ] **Step 4: toggleChat(true) 提前清气泡（避免跟 chat-panel 重叠）**

在 `pet/main.js` 的 `toggleChat` 函数内（`if (chatOpen)` 块，Task 4 Step 3 改过的地方）加一行：

```js
  if (chatOpen) {
    const bubble = document.getElementById('hiBubble')
    if (bubble) { bubble.remove(); document.body.classList.remove('pet--entering') }
    config = loadConfig()
    refreshWeather()
    updateMeta()
    setTimeout(() => inputEl.focus(), 260)
  }
```

- [ ] **Step 5: 验证**

启动 desktop dev：
- pet 窗口首次出现：Z宝 从下方弹跳上来 + 0.6s 后弹出"嗨～"气泡 + 2.3s 气泡淡出
- 隐藏宠物（右键 → 隐藏）再显示（如果 IPC 支持，或重启窗口）：sessionStorage 在则不重播
- 入场 2.6s 内点 Z宝 展开聊天：气泡立即消失（不跟 chat-panel 重叠）
- 清 sessionStorage 后重启：再次播放

- [ ] **Step 6: 暂停等审核**

报告：Task 6 完成，入场动画 + 防重 + 提前清气泡。**不 commit**。

---

## Task 7: 浮动快捷按钮 i

**Files:**
- Modify: `apps/desktop/pet.html`（`.pet-actions` HTML + CSS）
- Modify: `apps/desktop/src/pet/main.js`（click handler，复用现有 data-act 逻辑）

- [ ] **Step 1: 加 `.pet-actions` HTML**

在 `pet.html` 的 `.pet-stage` 内（`.hi-bubble` 之后、`.pet-inner` 之前）新增：

```html
<div class="pet-actions" id="petActions">
  <button class="pa-btn" data-act="main" aria-label="打开主窗口" title="打开主窗口">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>
  </button>
  <button class="pa-btn" data-act="chat" aria-label="打开聊天" title="打开聊天">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>
  </button>
  <button class="pa-btn" data-act="hide" aria-label="隐藏宠物" title="隐藏宠物">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>
  </button>
</div>
```

- [ ] **Step 2: 加 CSS `.pet-actions` + hover 浮现 + stagger**

在 `pet.html` `<style>` 内（浮动按钮注释位置，line 86 附近）新增：

```css
/* ===== 浮动快捷按钮 ===== */
.pet-actions {
  position: absolute; top: 0; left: 50%; transform: translateX(-50%);
  width: 220px; height: 70px; z-index: 22; pointer-events: none;
  -webkit-app-region: no-drag;
}
.pa-btn {
  position: absolute; bottom: 8px; left: 50%;
  width: 34px; height: 34px; border-radius: 50%; border: 1px solid var(--line);
  background: rgba(255,255,255,.95); color: var(--ink-soft); cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  box-shadow: 0 4px 12px rgba(15, 23, 42, .10);
  opacity: 0; transform: scale(.7) translateY(8px); pointer-events: none;
  transition: all .22s cubic-bezier(.22, 1, .36, 1);
  -webkit-app-region: no-drag;
}
.pa-btn svg { width: 16px; height: 16px; }
.pa-btn:hover {
  background: #fff; color: var(--warm); border-color: var(--warm);
  box-shadow: 0 6px 18px rgba(251, 113, 133, .35);
}
/* 三个按钮半圆排列：左上 / 正上 / 右上 */
.pa-btn[data-act="main"]  { transform: translateX(-72px) translateY(2px) scale(.7); }
.pa-btn[data-act="chat"]  { transform: translateX(-50%) translateY(-12px) scale(.7); }
.pa-btn[data-act="hide"]  { transform: translateX(40px) translateY(2px) scale(.7); }
/* hover pet-stage 时浮现 */
.pet-stage:hover .pa-btn { opacity: 1; pointer-events: auto; }
.pet-stage:hover .pa-btn[data-act="main"] { transform: translateX(-72px) translateY(0) scale(1); transition-delay: 0s; }
.pet-stage:hover .pa-btn[data-act="chat"] { transform: translateX(-50%) translateY(-16px) scale(1); transition-delay: .05s; }
.pet-stage:hover .pa-btn[data-act="hide"] { transform: translateX(40px) translateY(0) scale(1); transition-delay: .1s; }
```

- [ ] **Step 3: main.js 加浮动按钮 click handler**

在 `pet/main.js` 的菜单 click handler（line 522-530）后新增：

```js
/* 浮动快捷按钮（复用 data-act 分发）*/
document.getElementById('petActions').addEventListener('click', (e) => {
  e.stopPropagation()
  const btn = e.target.closest('button')
  if (!btn) return
  const act = btn.dataset.act
  if (act === 'main') window.electronAPI.invoke('pet-window:open-main')
  else if (act === 'chat') toggleChat(true)
  else if (act === 'hide') window.electronAPI.invoke('pet-window:hide')
})
```

- [ ] **Step 4: 验证**

启动 desktop dev：
- hover Z宝：3 个按钮淡入（左/上/右，stagger 0.05s），pointer 生效
- 点开主窗口按钮 → 主窗口聚焦
- 点开聊天按钮 → chat 展开
- 点隐藏按钮 → 宠物隐藏
- hover 按钮：边框/字色变 `--warm`，有暖色阴影
- 确认按钮 click **不**触发 petSvg 的 click（不会误展开 chat）—— 由 `stopPropagation` 保证
- 拖拽 Z宝 不受按钮干扰（按钮 `-webkit-app-region: no-drag`）

- [ ] **Step 5: 暂停等审核**

报告：Task 7 完成，浮动按钮 + hover 浮现 + 暖色 hover。**不 commit**。

---

## Task 8: 响应式微表情 h

**Files:**
- Modify: `apps/desktop/pet.html`（CSS `pet--blink-once` keyframe）
- Modify: `apps/desktop/src/pet/main.js`（send 成功触发 react-happy；send 开始 + 卡片 click 触发 blink-once）

- [ ] **Step 1: 加 CSS `pet--blink-once` + `pet--react-happy` 临时态规则**

在 `pet.html` `<style>` 的情绪表情块（Task 3 Step 4 加的）后补：

```css
/* 一次性眨眼（发送/卡片点击）*/
@keyframes pet-blink-once {
  0%, 100% { transform: scaleY(1); }
  50% { transform: scaleY(.08); }
}
body.pet--blink-once .eye {
  animation: pet-blink-once .2s ease-in-out;
}
/* react-happy 已在 Task 3 Step 4 定义（0.5s 嘴角上扬 + 眯眼）*/
```

> ⚠️ `body.pet--react-happy` 规则已在 Task 3 Step 4 写过，不重复。

- [ ] **Step 2: main.js 加 blinkOnce + reactHappy 辅助函数**

在 `pet/main.js` 的 `/* ---------- 天气联动 ---------- */` 块后新增：

```js
/* ---------- 响应式微表情 ---------- */

function blinkOnce() {
  document.body.classList.add('pet--blink-once')
  setTimeout(() => document.body.classList.remove('pet--blink-once'), 220)
}

function reactHappy() {
  document.body.classList.add('pet--react-happy')
  setTimeout(() => document.body.classList.remove('pet--react-happy'), 500)
}
```

- [ ] **Step 3: send() 开始终结 blinkOnce；成功收到回复触发 reactHappy**

在 `pet/main.js` 的 `send()` 函数内：
- `setThinking(true)` 后（line 384 附近）加 `blinkOnce()`
- AI 回复成功 push 到 messages 后（line 411 `messages.push(msg)` 后）加 `reactHappy()`

具体：
```js
  messages.push({ role: 'user', content: text })
  inputEl.value = ''
  saveMessages()
  setThinking(true)
  blinkOnce()

  try {
    // ... fetch ...
    const msg = { role: 'assistant', content }
    messages.push(msg)
    reactHappy()
    if (!/^⚠️/.test(content)) {
      await attachRecommendations(msg)
    }
  }
```

- [ ] **Step 4: 卡片 click 触发 blinkOnce**

在 `pet/main.js` 的 4 个 `createXxxCard` 函数（createMovieCard / createNovelCard / createComicCard / createMusicCard）的 `card.addEventListener('click', ...)` 回调内，**第一行**加 `blinkOnce()`。

例如 createMovieCard（line 215-218）：
```js
  card.addEventListener('click', () => {
    blinkOnce()
    window.electronAPI.invoke('pet-window:open-detail', { id: movie.id })
    toggleChat(false)
  })
```
4 个 card 函数同样处理。

- [ ] **Step 5: 验证**

启动 desktop dev：
- 发送一条消息：Z宝 用力眨一下眼（0.2s）→ AI 回复到达 → 嘴角上扬眯眼 0.5s
- 点推荐卡片：Z宝 眨一下眼（0.2s）→ 卡片跳转
- 多次快速发送：眨眼不卡死（class 移除 timer 220ms）

- [ ] **Step 6: 暂停等审核**

报告：Task 8 完成，3 种微表情触发。**不 commit**。

---

## Task 9: 卡片 + chat list 样式重做

**Files:**
- Modify: `apps/desktop/pet.html`（CSS：`.media-card` 海报比例 + hover 暖色 + fallback emoji + mc-name + 音乐卡圆按钮 + chat-list 间距 + AI bubble hover + 滚动条）

- [ ] **Step 1: 改卡片 CSS（比例 + hover + fallback + 字号 + 音乐卡按钮）**

把 `pet.html:175-227`（`.media-card` 全部相关样式）按以下逐项改：

| 选择器 | 属性 | 改动 |
|---|---|---|
| `.media-card:hover` | `box-shadow` | 改 `0 8px 20px rgba(251, 113, 133, .3)`；`border-color: var(--warm)` |
| `.media-card .mc-poster` | `aspect-ratio` | `2 / 3` → `3 / 4` |
| `.media-card .mc-poster .mc-fallback` | `font-size` | `26px` → `32px` |
| `.media-card .mc-name` | `font-size` | `11.5px` → `12px` |
| `.media-card--music .mc-play` | 整块样式 | 改成圆按钮（见下） |

`.media-card--music .mc-play` 替换为：
```css
.media-card--music .mc-play {
  position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
  opacity: 0; transition: opacity .15s;
}
.media-card--music .mc-play::before {
  content: ''; width: 28px; height: 28px; border-radius: 50%;
  background: rgba(255, 255, 255, .92);
  box-shadow: 0 4px 12px rgba(15, 23, 42, .25);
}
.media-card--music .mc-play::after {
  content: '▶'; position: absolute; left: 50%; top: 50%; transform: translate(-45%, -50%);
  color: var(--accent-dark); font-size: 12px;
}
```
（删原 `.media-card--music:hover .mc-play { opacity: 1 }` 的文字版，保留 hover 显示规则；原 `.mc-play` 的 `font-size: 15px` 删）

补充 hover 显示（如原 line 224 还在则保留）：
```css
.media-card--music:hover .mc-play { opacity: 1; }
```

- [ ] **Step 2: 改 chat-list 间距 + AI bubble hover + 滚动条**

| 选择器 | 属性 | 改动 |
|---|---|---|
| `.chat-list`（line 144） | `gap` | `12px` → `14px` |
| `.chat-list::-webkit-scrollbar` / `.media-row::-webkit-scrollbar` | `width`/`height` | `4px` → `3px` |
| `.msg-ai .bubble`（line 163-166） | 加 `transition: border-color .15s;` |
| 新增 `.msg-ai .bubble:hover` | `border-color: var(--warm-soft);` |

新增规则：
```css
.msg-ai .bubble { transition: border-color .15s; }
.msg-ai .bubble:hover { border-color: var(--warm-soft); }
```

- [ ] **Step 3: 验证**

启动 desktop dev，触发推荐（让 AI 推荐"电影：《xxx》"）：
- 电影/小说/漫画卡海报比例 3:4（更敦实，不再瘦长）
- 卡片 hover：边框 + 阴影变桃粉
- 海报加载失败：fallback emoji 32px
- 音乐卡 hover：封面变暗 + 圆形播放按钮（白底 + ▶）+ 暖色阴影
- 消息间距更透气（14px）
- hover AI 气泡：边框变浅桃粉
- 滚动条更细（3px）

- [ ] **Step 4: 暂停等审核**

报告：Task 9 完成，卡片 + chat list 样式重做。**不 commit**。

---

## Task 10: a11y + 代码组织 + 最终验收

**Files:**
- Modify: `apps/desktop/pet.html`（aria-label + CSS 注释分组）
- Modify: `apps/desktop/src/pet/main.js`（JS 注释分块）
- Modify: `apps/desktop/src/pet/weather-logic.js`（确认注释完整）

- [ ] **Step 1: pet.html 加 aria-label + role**

- `<svg class="pet-svg">`（line 269）加 `role="img"`（`aria-label` 已有）
- `#btnClear`（line 344）加 `aria-label="清空对话"`
- `#btnClose`（line 347）加 `aria-label="收起聊天"`
- `#btnSend`（line 355）加 `aria-label="发送"`
- 浮动按钮 `#petActions` 内 3 个按钮已在 Task 7 加 `aria-label`

- [ ] **Step 2: CSS 注释分组（沿用 `/* ===== xxx ===== */` 风格）**

确认 `pet.html` `<style>` 内以下 5 块各有分组注释（Task 3/6/7/8 已加，查漏补缺）：
- `/* ===== 宠物角色 ===== */`（现有）
- `/* ===== 情绪表情 ===== */`（Task 3 加）
- `/* ===== 天气配饰 ===== */`（Task 3 加）
- `/* ===== 浮动快捷按钮 ===== */`（Task 7 加）
- `/* ===== 入场动画 ===== */`（Task 6 加）
- `/* ===== 聊天面板 ===== */`（现有）

- [ ] **Step 3: main.js 注释分块（沿用 `/* ---------- xxx ---------- */` 风格）**

确认以下分块注释（按出现顺序）：
- `/* ---------- 配置 / 消息持久化 ---------- */`（现有）
- `/* ---------- 天气联动 ---------- */`（Task 4 加）
- `/* ---------- 响应式微表情 ---------- */`（Task 8 加）
- `/* ---------- 内容推荐 ---------- */`（现有）
- `/* ---------- 渲染 ---------- */`（现有）
- `/* ---------- 卡片 ---------- */`（现有）
- `/* ---------- 聊天 ---------- */`（现有）
- `/* ---------- 窗口展开 / 收起 ---------- */`（现有）
- `/* ---------- 点 Z宝 开聊 / 拖拽移动 ---------- */`（现有）
- `/* ---------- 事件绑定 ---------- */`（现有）
- `/* ---------- 启动 ---------- */`（现有）

- [ ] **Step 4: 最终验收（对照 spec §11）**

启动 desktop dev（用户手动 + 真机看），逐条验收：

- [ ] 1. 启动 → Z宝 弹跳入场 + "嗨～" 气泡，2.6s 消失；隐藏→显示不重播
- [ ] 2. 主窗口有天气 → 点 Z宝 展开：表情/配饰对应天气；空对话 greeting 天气问候
- [ ] 3. 发送 → 收到回复 → Z宝 嘴角上扬 0.5s
- [ ] 4. 点推荐卡片 → Z宝 眨眼 0.2s
- [ ] 5. hover Z宝 → 3 浮动按钮淡入，点击对应动作触发
- [ ] 6. 浮动按钮 / 菜单 / 卡片 hover 用 `--warm` 桃粉
- [ ] 7. 空对话建议 prompt 按天气/时段动态；点击自动发送
- [ ] 8. 媒体卡片海报 3:4，hover 暖色边框
- [ ] 9. CSS bug 修复（`.menu` 无重复、placeholder 无多余空格）
- [ ] 10. 无天气数据不报错，回退默认 + idle

边界验收：
- [ ] localStorage.weather 为空 → 默认问候 + idle + 无配饰
- [ ] localStorage.weather 超 6 小时 → 当作无数据
- [ ] 入场 2.6s 内展开 chat → 气泡立即消失
- [ ] 预警天气 → 感叹号独占，其他配饰隐藏
- [ ] DevTools 手动改 `body.className` 切情绪/配饰无报错

- [ ] **Step 5: 暂停等审核 + 整体提交决策**

报告：Task 10 完成，全部 10 条验收标准 + 5 条边界验收通过。**不 commit**。

询问用户：
- 是否整体 review 通过？
- 通过的话，要不要我提交（用 `git commit -- <path>` 限定 4 个文件）？还是你自己 commit？

---

## 总结

| Task | 范围 | 验收方式 |
|---|---|---|
| 1 | weather-logic 纯函数 + 单测 | vitest 19 用例 |
| 2 | CSS 变量 + 3 bug | 启动看无报错 |
| 3 | SVG 情绪 mouth + 爱心眼 + 5 配饰 | DevTools 切 class 看视觉 |
| 4 | main.js 天气联动接通 | 真机看表情/配饰/greeting |
| 5 | 空状态欢迎卡 + 动态 prompt | 真机看空对话 |
| 6 | 入场动画 | 真机看首次出现 |
| 7 | 浮动快捷按钮 | 真机 hover + 点 |
| 8 | 响应式微表情 | 真机发消息 + 点卡片 |
| 9 | 卡片 + chat list 重做 | 真机看推荐卡片 |
| 10 | a11y + 注释 + 最终验收 | 10+5 条验收清单 |

**预计代码量**：weather-logic.js ~110 行、weather-logic.test.js ~90 行、main.js +200 行、pet.html +270 行。
