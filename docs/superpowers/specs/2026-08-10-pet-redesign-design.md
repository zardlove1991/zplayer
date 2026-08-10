# Z宝 桌宠深度重设计（C 方案）— 设计文档

日期：2026-08-10
范围：`apps/desktop/pet.html`（HTML/CSS/SVG）+ `apps/desktop/src/pet/main.js`（vanilla JS 逻辑）
状态：待评审

---

## 1. 背景与目标

`apps/desktop/pet.html` 是 Electron 透明悬浮窗的桌宠 AI 助手渲染入口（vanilla JS，无 Vue 依赖）。当前形态：

- **收起态 200×220**：只显示 SVG 角色 Z宝（白蓝机器人 + 天线 + 肚子 Z 屏），支持拖拽移动窗口
- **展开态 380×560**：聊天面板 + AI 对话 + 推荐卡片（电影/小说/漫画/音乐）
- 动画已有：漂浮 / 呼吸 / 眨眼 / 手臂摆动 / 天线发光 / 思考点点

**用户诉求**：样式优化 + "符合桌宠的设计"，并希望"根据天气安排出场对话"（桌面端已具备天气能力，commit `a40aad0`）。

**目标（C 深度重设计）**：

1. **视觉精致化**：保留蓝白主调，加暖色辅助点缀（呼应已有腮红/天线球），让 Z宝 更亲和
2. **天气联动**（a+b+c+e）：
   - a 出场台词（按天气切换问候语）
   - b 角色配饰（雨伞/围巾/墨镜/口罩/预警感叹号）
   - c 情绪表情（晴→开心、雨→抿嘴、预警→惊讶）
   - e AI 上下文注入（让 AI 真的"知道"今天天气，回答应景）
3. **动态行为**（f+h+i）：
   - f 入场动画（窗口创建时弹跳 + "嗨～" 气泡，一次性）
   - h 响应式微表情（收到消息嘴角上扬 / 卡片点击眨眼 / 发送时用力眨眼）
   - i 浮动快捷按钮（hover Z宝 时浮现 3 个圆按钮：开聊天/开主窗口/隐藏）
4. **空状态 + 卡片重做**：空对话时显示带天气问候 + 建议 prompt 的欢迎卡；媒体卡片海报比例、hover 配色重做
5. **CSS bug 修复 + 细节**：`.menu` 重复声明、悬空注释、placeholder 多余空格等

**非目标**：
- ❌ 不做陪伴型功能（g 空闲情绪 / 打哈欠 / 睡眠）—— AI 助手不是电子宠物
- ❌ 不做拖拽残影反馈（j）—— Electron 拖窗走 IPC 有延迟，反馈易错位
- ❌ 不做空状态天气小卡（d）—— 与主窗口 TopBar 冗余，header meta 也已占位
- ❌ 不重写 SVG 角色 —— 现有结构完整，推倒浪费
- ❌ 不拆 `pet.html` 单文件 —— Electron 透明悬浮窗单文件加载最快

## 2. 实现策略：A 单文件渐进增强

保留 `pet.html` 单文件结构（HTML + CSS + SVG + 引用 `pet/main.js`），在现有基础上叠加：

- 新 CSS class（情绪状态 `.pet--happy` / `.pet--mellow` / `.pet--alert` / `.pet--love`）
- 新 SVG `<g>` 组（4 套新 mouth path + 爱心眼 + 5 个配饰组）
- 新 JS 模块（天气读取 / 情绪切换 / 入场动画 / 浮动按钮 / 微表情触发）

**不修改现有 SVG path 坐标**，新增元素是纯叠加。`pet.html` 预计 382 → ~650 行，`pet/main.js` 541 → ~750 行，单文件仍可控。

**砍掉方案 B（模块化拆分）**的理由：需调整 ESM 引入方式，可能撞 Electron `file://` 协议的 CORS 限制；改动面大，跟"样式优化"原始诉求偏离。

## 3. 设计决策总览

| 决策 | 选择 | 备选 |
|---|---|---|
| 风格基调 | **C 混合**（保留蓝白机器人 + 萌系元素 + 暖色点缀） | A 萌系 / B 精致科技 |
| 天气联动深度 | **a+b+c+e**（台词/配饰/情绪/AI 注入） | +d 空状态天气卡（砍） |
| 动态行为 | **f+h+i**（入场/微表情/浮动按钮） | +g 空闲情绪 +j 拖拽反馈（都砍） |
| 卡片点击反馈 | **Z宝眨一下眼** | 飞心（太花，砍） |
| 实现策略 | **A 单文件渐进增强** | B 模块化拆分（砍） |
| 暖色选择 | **桃粉 `#fb7185`**（呼应已有腮红 `#fda4af`） | 橘黄 / 樱花粉 |
| 入场气泡文案 | **固定"嗨～"**（不按时段切换） | 时段问候易与天气台词打架 |

## 4. Section 1：配色 + 视觉基调

**调整原则**：保留蓝白主调（pet 跟主窗口要协调，不动 ZPlayer 品牌色），把现有暖色信号（腮红 `#fda4af`、天线球 `#f472b6`）系统化为辅助色。

### CSS 变量改动

```css
:root {
  /* 主色：不动 */
  --accent: #3b82f6;
  --accent-light: #38bdf8;
  --accent-dark: #2563eb;

  /* 新增：暖色辅助 */
  --warm: #fb7185;                          /* 浮动按钮、卡片 hover 边框 */
  --warm-soft: #fda4af;                     /* 跟腮红同色系，AI bubble hover 边框 */
  --warm-glow: rgba(251, 113, 133, .35);    /* 肚子屏 Z 字周围光晕 */

  /* 文字：不动 */
  --ink: #1e293b;
  --ink-soft: #64748b;
  --ink-faint: #94a3b8;

  /* 阴影：冷黑 → 微暖灰 */
  --shadow: 0 20px 50px rgba(80, 60, 80, .13),
            0 6px 20px rgba(80, 60, 80, .06);
  --radius: 18px;
}
```

### 暖色用在 4 处（克制，不滥用）

1. **肚子屏 Z 字周围** 加一圈 `--warm-glow` 光晕（角色标志性增强）
2. **AI bubble 边框 hover** → `--warm-soft`
3. **浮动快捷按钮 hover glow** → `--warm`
4. **媒体卡片 hover 边框 + 阴影** → 从 `--accent-light` 换成 `--warm`

### 不改的

- ❌ 用户消息 bubble 的蓝色渐变（蓝=用户，是重要的视觉区分）
- ❌ 主品牌色（pet 跟主窗口 TopBar 同色系）
- ❌ 整体毛玻璃质感（已经是正确方向）

## 5. Section 2：SVG 角色改造（情绪 + 配饰）

现有 SVG 有 2 种嘴（smile / O）、1 种眼。扩展到 **5 种情绪 + 5 种配饰**，全部通过 `body` 上的 CSS class 切换。

### 5.1 情绪表情（5 种 + 1 临时态）

| body class | 触发场景 | 嘴 | 眼 |
|---|---|---|---|
| `.pet--idle`（默认） | 多云/阴/无数据 | 微笑（现有 `mouth-smile`） | 正常圆眼 |
| `.pet--thinking`（现有） | AI 思考中 | O 嘴（现有 `mouth-o`） | 眼球上移 |
| `.pet--happy` | 晴凉爽 / 收到 AI 消息 | **大笑**（弧度更大的 path） | **眯眼**（`scaleY(.5)`） |
| `.pet--mellow` | 雨/雪/雾霾/高温 | **抿嘴**（一条短线） | **半睁**（`scaleY(.7)`） |
| `.pet--alert` | 气象预警 | **惊讶 O**（比 thinking 大） | 眼球上移 + 新增眉毛 |
| `.pet--love`（临时 0.6s） | 点击推荐卡片 | 现有 smile | **爱心眼**（`<g class="eyes-love">`） |

### 5.2 天气配饰（5 种，SVG `<g>` 叠加层）

| 配饰 class | 触发 | 视觉位置 |
|---|---|---|
| `acc--umbrella` | weather 含"雨"/"阵雨" | 头顶天线球上方，桃粉色 `--warm` |
| `acc--scarf` | 含"雪" 或 temp < 5°C | 脖子位置（身体下半），红色 + 飘带 |
| `acc--shades` | 含"晴" 且 temp ≥ 30°C | 盖在眼睛上，深色矩形 |
| `acc--mask` | 含"雾"/"霾" 或 AQI > 150 | 盖嘴和下半脸，浅灰白 |
| `acc--alert` | `alarms[]` 非空 | 头顶上方，黄色圆 + `!` |

### 5.3 配饰优先级

**预警独占**：`acc--alert` 触发时，其他配饰隐藏，表情固定 `.pet--alert`。
非预警时，配饰按天气取一种（不会同时戴伞和围巾），表情跟着配饰走（伞→mellow、墨镜→mellow 慵懒、口罩→mellow、围巾→mellow）。

### 5.4 实现机制（不改现有 SVG 主体）

- 现有 `<svg class="pet-svg">` 结构保留，**只新增子元素**：
  - 4 个新 mouth path（`mouth--happy` / `mouth--flat` / `mouth--awe` + 现有 smile/o），CSS `display: none` 默认隐藏，由 body class 联动显隐
  - 1 个 `<g class="eyes-love">` 爱心眼组
  - 1 个 `<g class="accessories">` 容器，内含 5 个配饰子组
- JS 切换：`document.body.className = 'pet--' + emotion`，CSS 选择器自动联动嘴/眼/配饰的 display
- SVG 改动是**纯叠加**，不修改现有 path 的坐标——风险低，回滚只需删新增元素

## 6. Section 3：天气联动逻辑

### 6.1 数据读取

```js
function loadWeather() {
  try {
    const raw = localStorage.getItem('weather')
    if (!raw) return null
    const parsed = JSON.parse(raw)
    // pinia persist 结构（persist.paths: ['city', 'data']）：{ city, data: { now, alarms, ... } }
    return parsed?.data?.now ? parsed.data : parsed
  } catch { return null }
}
```

pet 窗口是独立 BrowserWindow，跟主窗口不共享 Vue/Pinia 实例，但**同源 localStorage 跨窗口共享**（已用于读 AI 配置 `localStorage.ai`，同理读 `localStorage.weather`）。

### 6.2 天气分类（优先级从高到低）

```js
function classifyWeather(w) {
  if (!w?.now) return { emotion: 'idle', accessory: null, scene: 'unknown' }
  const { weather, temp, aqi } = w.now
  const alarms = w.alarms || []

  if (alarms.length)                       return { emotion: 'alert',  accessory: 'alert',    scene: 'alert' }
  if (/雾|霾/.test(weather) || aqi > 150)   return { emotion: 'mellow', accessory: 'mask',     scene: 'haze' }
  if (/雪/.test(weather))                   return { emotion: 'mellow', accessory: 'scarf',    scene: 'snow' }
  if (temp < 5)                             return { emotion: 'mellow', accessory: 'scarf',    scene: 'cold' }
  if (/雨/.test(weather))                   return { emotion: 'mellow', accessory: 'umbrella', scene: 'rain' }
  if (/晴/.test(weather) && temp >= 30)     return { emotion: 'mellow', accessory: 'shades',    scene: 'hot' }
  if (/晴/.test(weather))                   return { emotion: 'happy',  accessory: null,       scene: 'sunny' }
  return                                          { emotion: 'idle',   accessory: null,       scene: 'mild' }
}
```

### 6.3 台词库（8 种场景，每种带天气上下文）

```js
const GREETINGS = {
  alert:  (w) => `⚠️ ${w.alarms[0].title}，尽量别出门哦～`,
  haze:   (w) => `今天空气${w.now.aqiName || '不太好'}，出门记得戴口罩😷`,
  snow:   (w) => `下雪啦❄️ 路滑慢走，注意保暖～`,
  cold:   (w) => `才 ${Math.round(w.now.temp)}°，多穿点别着凉了`,
  rain:   (w) => `下雨啦☔ 记得带伞，慢点走～`,
  hot:    (w) => `${Math.round(w.now.temp)}° 好热🥵 多喝水，小心中暑`,
  sunny:  (w) => `今天阳光真好☀️ 想看点什么、聊点什么？`,
  mild:   (w) => `${w.now.weather}${w.now.temp != null ? ' ' + Math.round(w.now.temp) + '°' : ''}，想做点什么呢？`,
  unknown: () => '你好呀，我是 Z宝<br>有什么想聊的，点下面输入框问我～',
}
```

### 6.4 AI 上下文注入（e）

每次 `send()` 时动态构建 SYSTEM_HINT（替换现有静态常量）：

```js
function buildSystemHint() {
  const base = '你是 Z宝...（现有 SYSTEM_HINT 内容）'
  const w = loadWeather()
  if (!w?.now) return base
  const ctx = [
    `当前天气：${w.city?.city || ''}，${Math.round(w.now.temp)}°，${w.now.weather}`,
    w.now.aqiName ? `空气${w.now.aqiName}` : null,
    w.alarms?.length ? `气象预警：${w.alarms[0].title}` : null,
  ].filter(Boolean).join('，')
  return `${base}\n\n${ctx}。回答可自然呼应天气（雨天推室内活动、冷天提醒保暖），但不要每句都提。`
}
```

### 6.5 应用时机 & greeting 不持久化

- **`toggleChat(true)` 时**：重新 `loadWeather()` + `classifyWeather()` → 设置 `body` class（情绪 + 配饰）
- **greeting 显示规则**：
  - 只在 `messages.length === 0`（空对话）时，`render()` 渲染一个 `.msg--greeting` 临时气泡
  - **greeting 不进 `messages` 数组、不持久化**——它是 UI 元素，不是对话历史
  - 用户发第一条消息后，greeting 自然消失（`render` 不再渲染它）
  - 每次展开聊天如果还是空对话，greeting 用**最新天气**重新生成（保证不是过期文案）
- **过期数据兜底**：`loadWeather()` 检查 `data.updatedAt`，超过 **6 小时**视为过期（主窗口 TopBar 30 分钟刷新一次，正常不会触发），回退 `unknown` 场景（默认问候 + idle 表情 + 无配饰）。避免显示几天前的"今天下雨"

## 7. Section 4：动态行为

### 7.1 f 入场动画（一次性）

**触发**：`pet/main.js` 启动后自动跑一次，~2.6s 结束。

**动画序列**：

| 时间 | 动作 |
|---|---|
| 0s | `pet-svg` 在下方 `translateY(60px)` + `opacity: 0` |
| 0.15s | 弹性曲线弹上来（`cubic-bezier(.34, 1.56, .64, 1)`）+ opacity 1 |
| 0.6s | 角色上方弹出"嗨～"气泡（桃粉圆角矩形 + 小尾巴），用 `--warm` |
| 2.6s | 气泡淡出 |

**实现**：
- CSS `@keyframes pet-enter` 驱动 SVG 主体弹入
- 气泡独立 CSS 动画（`@keyframes hi-bubble-in/out`）
- `body` 启动时加 `.pet--entering`，2.6s 后 JS 移除气泡元素
- **`sessionStorage` 标记防同一会话重复**：key 用 `zplayer-pet-entered`，窗口隐藏→显示不再播，只有首次创建窗口才播
- **chat 提前展开时**：`toggleChat(true)` 立即移除 hiBubble（避免气泡跟 chat-panel 重叠，2.6s 没到也清掉）

新增 HTML：
```html
<div class="hi-bubble" id="hiBubble">嗨～</div>
```

### 7.2 h 响应式微表情（3 种触发）

| 触发 | 反应 | 实现 |
|---|---|---|
| **收到 AI 消息** | 嘴角上扬 0.5s（比微笑更弯）+ 眯眼 | `send()` 成功后 `body.add('pet--react-happy')`，500ms 后 remove |
| **点击推荐卡片** | Z宝眨一下眼 | 卡片 click 时 `body.add('pet--blink-once')`，触发一次性的 `pet-blink-once` keyframe，200ms 后 remove |
| **发送消息** | 用力眨一次眼 | `send()` 开始时同样触发 `pet--blink-once` |

**新增 CSS**：
```css
@keyframes pet-blink-once {
  0%, 100% { transform: scaleY(1); }
  50% { transform: scaleY(.1); }
}
body.pet--blink-once .eye { animation: pet-blink-once .2s ease-in-out; }

body.pet--react-happy .mouth-smile { display: none; }
body.pet--react-happy .mouth--happy { display: block; }
body.pet--react-happy .eye { transform: scaleY(.5); }
```

### 7.3 i 浮动快捷按钮（落实 pet.html:86 悬空注释）

**触发**：hover `.pet-svg` 时浮现，离开淡出。3 个按钮在角色上方半圆排列：

```
  🏠    💬    👁️
       Z宝
```

| 按钮 | 动作 | 复用 |
|---|---|---|
| 🏠 左上 | 打开主窗口 | 现有 `pet-window:open-main` |
| 💬 正上 | 打开聊天 | 现有 `toggleChat(true)` |
| 👁️ 右上 | 隐藏宠物 | 现有 `pet-window:hide` |

**新增 HTML**（在 `.pet-stage` 内）：
```html
<div class="pet-actions" id="petActions">
  <button data-act="main" aria-label="打开主窗口"><svg>...</svg></button>
  <button data-act="chat" aria-label="打开聊天"><svg>...</svg></button>
  <button data-act="hide" aria-label="隐藏宠物"><svg>...</svg></button>
</div>
```

**实现要点**：
- `.pet-actions button` 默认 `opacity: 0; transform: scale(.8)`，`.pet-stage:hover .pet-actions button` 依次 `opacity: 1; scale(1)`，stagger `delay: 0.05s` 每个
- ⚠️ **关键**：按钮必须 `-webkit-app-region: no-drag`（`.pet-stage` 是 drag 区，否则按钮点击会被当拖窗）
- ⚠️ 按钮 click 要 `e.stopPropagation()`，否则冒泡到 petSvg 的 click → 误触发 `toggleChat(true)`
- 这 3 个动作跟右键菜单（`pet.html:362-378`）**重叠**，但形态不同：右键是"隐藏的快捷"，浮动按钮是"可见的快捷"，不冲突
- JS 复用现有 menu 的 click handler 逻辑（同样的 `data-act` 分发）

## 8. Section 5：空状态 + 卡片重做

### 8.1 空状态 → greeting 卡 + 建议 prompt

现状空状态（`pet/main.js:305`）只有 emoji + 一行字，单薄。结合 §6 的天气 greeting，重做成**有信息密度的欢迎卡**：

```
┌──────────────────────────────┐
│         [小 Z宝 脸 48px]      │
│                                │
│    今天阳光真好☀️               │
│    想看点什么、聊点什么？       │
│                                │
│   ┌──────────┐ ┌──────────┐  │
│   │🎬 推荐电影│ │📖 找本小说│  │
│   └──────────┘ └──────────┘  │
│   ┌──────────┐ ┌──────────┐  │
│   │🎵 来首歌 │ │☀️ 适合看啥│  │
│   └──────────┘ └──────────┘  │
└──────────────────────────────┘
```

- **小 Z宝 脸**：48px 圆形，复用主 SVG 的脸部子集（眼睛 + 腮红 + 天线），CSS `box-shadow` 加光晕。不重新画，用 `<svg viewBox>` 局部裁切
- **问候语**：用 §6.3 的 GREETINGS（天气驱动，每展开刷新）
- **4 个建议 prompt 按钮**：
  - 固定 2 个：🎬 推荐电影、📖 找本小说
  - 动态 2 个（按天气/时段）：

| 条件 | 动态 prompt 1 | 动态 prompt 2 |
|---|---|---|
| 晴热 (≥30°) | 🎵 来首歌 | ☀️ 推荐清爽点的 |
| 雨 | ☔ 雨天适合看啥 | 🎵 来首歌 |
| 雪/冷 (<5°) | 🔥 找部暖的 | 📖 看点长的 |
| 雾霾 | 😷 宅家推荐 | 🎬 来点轻松的 |
| 预警 | 🏠 宅家推荐 | 🎬 来点轻松的 |
| 夜晚 (≥22 点) | 🌙 睡前故事 | 🎵 安静的歌 |
| 其他（默认） | 🎵 来首歌 | ☀️ 适合看啥 |

- 点击 prompt → 自动填到 input + 直接 send
- 建议 prompt 是 **UI 元素**，不进 `messages`，跟 greeting 一起在 `messages.length === 0` 时显示

### 8.2 卡片重做

| 项 | 现状 | 改成 |
|---|---|---|
| 电影/小说/漫画卡海报比例 | `2/3`（92×138 偏瘦长） | `3/4`（96×128，更敦实友好） |
| 卡片 hover 边框 | `var(--accent-light)`（蓝） | `var(--warm)`（桃粉，呼应 §4） |
| hover 阴影 | 蓝调 | `rgba(251, 113, 133, .3)` 暖调 |
| 海报 fallback emoji | 26px | 32px + 浅渐变背景 |
| 卡片名 `mc-name` 字号 | 11.5px | 12px（小窗口可读性优先） |
| 音乐卡 hover ▶ | 单薄文字 | 半透白底圆按钮 + shadow（保持横向布局不动） |
| chat list 消息间距 | 12px | 14px（透气） |
| AI bubble hover 边框 | 无 | `var(--warm-soft)`（暗示可互动） |
| 滚动条宽 | 4px | 3px |

## 9. Section 6：CSS bug 修复 + 细节

### 9.1 必修 bug

| 处 | 问题 | 修法 |
|---|---|---|
| `pet.html:91-93` | `.menu` 重复声明 `box-shadow` / `padding` / `-webkit-app-region`（后者覆盖前者） | 删第二行，合并为单组 |
| `pet.html:86` | 悬空注释 `/* 角色周围的按钮：平时隐藏，hover 才浮现 */` 后面没代码 | §7.3 的 `.pet-actions` 落地后改成指向新代码 |
| `pet.html:354` | `placeholder="问 Z宝 点什么…（Enter 发送）"` 多余空格 | 改 `placeholder="想聊点啥…（Enter 发送）"` |

### 9.2 细节优化

| 项 | 改动 |
|---|---|
| **a11y** | 浮动按钮 / 关闭 / 清空加 `aria-label`；`<svg>` 加 `role="img"`（`aria-label` 已有） |
| **CSS 代码组织** | 新增 4 块注释分组（沿用现有 `/* ===== xxx ===== */` 风格）：`天气配饰` / `情绪表情` / `浮动快捷按钮` / `入场动画` |
| **JS 代码组织** | `pet/main.js` 新增 4 块 `/* ---------- xxx ---------- */` 分隔，保持小函数单一职责。预计文件 541 → ~750 行 |
| **GPU 性能** | 动画已全用 `transform`/`opacity`（GPU 友好），**不滥用 `will-change`**（会内存暴涨）。保持现状 |
| **`pet.html` 文件规模** | 382 → ~650 行（单文件可控范围内） |

## 10. 文件影响清单

| 文件 | 改动类型 | 预估 |
|---|---|---|
| `apps/desktop/pet.html` | HTML + CSS + SVG 改造（新增情绪 mouth/配饰 g/浮动按钮/入场气泡 + CSS bug 修复 + 卡片重做） | 382 → ~650 行 |
| `apps/desktop/src/pet/main.js` | 新增天气读取/分类/台词/AI 注入/情绪切换/入场动画/浮动按钮/微表情触发逻辑 | 541 → ~750 行 |

**不动的文件**：
- `packages/shared/src/weather/*`（仅读取 localStorage，不改 weather 模块本身）
- 主窗口 TopBarWeather.vue（pet 窗口不渲染天气，只读数据）
- `apps/desktop/electron/main.js`（窗口尺寸/IPC 都已有，不动）

## 11. 验收标准

1. 启动桌面端，pet 窗口创建时 Z宝 弹跳入场 + "嗨～" 气泡，2.6s 气泡消失；同会话隐藏→显示不再播
2. 主窗口已有天气数据时（TopBar 显示天气），点击 Z宝 展开聊天：
   - 角色配饰/表情对应天气（晴→笑脸、雨→撑伞 + 抿嘴、预警→感叹号 + 惊讶脸）
   - 空对话时 greeting 显示天气问候（"下雨啦☔ 记得带伞"）
3. 发送消息后收到 AI 回复：Z宝 短暂嘴角上扬（0.5s）
4. 点击推荐卡片：Z宝 眨一下眼（0.2s）
5. hover Z宝：3 个浮动按钮淡入（开主窗口/开聊天/隐藏），点击对应按钮触发动作
6. 浮动按钮、菜单按钮、卡片 hover 边框用 `--warm` 桃粉
7. 空对话时建议 prompt 按天气/时段动态变化；点击 prompt 自动发送
8. 媒体卡片海报比例 3:4，hover 暖色边框
9. CSS bug 修复（`.menu` 无重复声明、placeholder 无多余空格）
10. 无天气数据时不报错，回退默认台词 + idle 表情
