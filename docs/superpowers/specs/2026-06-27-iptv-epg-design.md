# IPTV EPG 节目单 — 设计 Spec

| 字段 | 值 |
| --- | --- |
| 日期 | 2026-06-27 |
| 状态 | 待用户审阅 |
| 平台范围 | 全平台（H5 + APP-VUE） |
| 前置 | 已实现：m3u 解析（`parseM3uSource`）、`tvg-logo` 台标渲染、`IptvSource.epgUrl` 持久化 |
| 触发方式 | `syncSource()` 完成后自动加载（按 epgUrl）；手动通过 store 的 `clear()` 重置 |

---

## 1. 背景与目标

### 1.1 背景

zplayer 直播模块（`src/pages/live/index.vue`）通过 IPTV TXT 协议解析频道列表，用户在「直播」Tab 看到「央视/卫视/体育/...」分组下的频道列表。上游服务（`https://github.com/zardlove1991/migu_video`）同时输出 m3u 格式频道列表 + XMLTV 格式节目单（`playback.xml`），但 zplayer 当前的 `parseTxtSource` 吃不到这两类元数据：

- m3u 的 `tvg-logo` 字段 → 频道台标 URL（上一轮已实现）
- m3u 的 `#EXTM3U x-tvg-url="..."` → 节目单 XMLTV 地址（上一轮已存到 `IptvSource.epgUrl`）
- XMLTV 节目单内容（`<programme channel=... start=... stop=...><title>...</title></programme>`）→ 当前没有解析/展示

### 1.2 目标

- **拉取**：m3u sync 时按 `epgUrl` 自动拉 XMLTV（`< 1MB`），走 `http()` 自动经 vite 代理绕 CORS
- **解析**：纯函数 `parseXmltv(text)` 把 XMLTV 转 `EpgProgram[]`，按 `channelId` 二分查找
- **缓存**：localStorage 缓存 6 小时 TTL（文件名 hash 作为 key），避免每次开播都拉 641KB
- **展示**：直播 Tab 频道列表每项下方加一行「现在播：xxx」+ 进度条；进度条每 60s 刷新
- **降级**：拉取/解析失败时静默，不影响频道列表正常使用

### 1.3 非目标

- ❌ 播放页节目单 tab（v1 范围内不做，单独 v2）
- ❌ 节目详情弹层（点节目看 description / 演职员）
- ❌ EPG 录制 / 预约
- ❌ EPG 多天切换（migu_video 的 playback.xml 只给当天）
- ❌ 频道拖拽排序、收藏置顶（EPG 范围外）
- ❌ EPG 自动刷新（6h TTL + 手动 reset 够用）

---

## 2. 架构

### 2.1 模块边界

```
┌─────────────────────────────────────────────────────────────┐
│  页面层 (UI)                                                  │
│    直播页 (live/index.vue)  ─ 频道列表项加 EPG 行 + 进度条    │
└─────────────────────────────────────────────────────────────┘
                            │
                            ▼
┌─────────────────────────────────────────────────────────────┐
│  状态层 (Pinia Store)                                         │
│    useEpgStore()                                              │
│      - programs[]: EpgProgram[]          ─ 扁平存储          │
│      - ensureLoaded(epgUrl)               ─ 拉 + 缓存         │
│      - currentProgram(channelId)         ─ 当前节目           │
│      - nextProgram(channelId)            ─ 下一节目           │
│      - progress(program)                 ─ 进度 0~1          │
│      - clear()                           ─ 切换源时清空        │
└─────────────────────────────────────────────────────────────┘
                            │
                            ▼
┌─────────────────────────────────────────────────────────────┐
│  工具层                                                       │
│    parseXmltv(text): EpgProgram[]  ─ 正则解析，无第三方依赖   │
│    parseXmltvTime(s, tz): number    ─ YYYYMMDDHHmmss +TZ → ms│
└─────────────────────────────────────────────────────────────┘
```

### 2.2 数据流

```
syncSource(sourceId) ──fetch m3u──▶ parseM3uSource ──▶ channelStore.setChannels
                                          │
                                          └─▶ epgUrl 写 iptvStore.updateSource({ epgUrl })
                                                                              │
                                                                              ▼
                                          live/index.vue onMounted 监听 epgUrl 变化
                                                                              │
                                                                              ▼
                                                                  epgStore.ensureLoaded(epgUrl)
                                                                              │
                                                                              ▼
                                                                  1. localStorage cache hit? ─yes─▶ 用缓存
                                                                  2. 否则 http(epgUrl) ─▶ parseXmltv ─▶ 写 store + 缓存
```

### 2.3 时序

```
T=0  syncSource 完成
T=0  epgStore.ensureLoaded(epgUrl)
     └─ localStorage 命中且 < 6h ─ 直接 set programs ─ 立即可用
     └─ 未命中 ─ fetch XMLTV（~640KB）─ parse ─ set programs + 写 localStorage
T=0+ 频道列表渲染时
     └─ 每个 ch 调 epgStore.currentProgram(ch.tvgId)
        ├─ 命中 → 显示「现在播：xxx」+ 进度条
        └─ 未命中 → 显示占位（频道名 + logo，不显示 EPG 行）

T=60s  定时器触发 currentProgram 重算 + progress 重算
        └─ 节目边界时频道列表自动更新（Vue 响应式）
T=6h   下次 ensureLoaded 会重新 fetch
```

---

## 3. 数据模型

### 3.1 新增类型 (`src/types/iptv.ts`)

```ts
export interface EpgProgram {
  /** XMLTV channel id，与 Channel.tvgId 对齐 */
  channelId: string
  /** 开始时间，unix ms (UTC) */
  start: number
  /** 结束时间，unix ms (UTC) */
  end: number
  /** 节目名（已 decode XML entities） */
  title: string
}
```

### 3.2 缓存结构 (localStorage)

```
key:   iptv_epg_cache_<urlHash>
value: {
  url: string              // 校验用，避免 cache miss 但 url 已变
  fetchedAt: number        // unix ms
  programs: EpgProgram[]   // 完整节目单
}
```

`<urlHash>` = URL 去掉非字母数字字符后取末尾 32 字符（简单稳定 hash，不引 crypto 包）。

---

## 4. 关键算法

### 4.1 `parseXmltv(text)`

```ts
const re = /<programme\s+channel="([^"]+)"\s+start="(\d{14})\s*([^"]+)"\s+stop="(\d{14})\s*([^"]+)"[^>]*>([\s\S]*?)<\/programme>/g
// 提取 channelId / start / stop / tz / title
// start = parseXmltvTime(s, tz)：Date.UTC(...) - tzOffset*60*1000
// title 匹配 <title[^>]*>([^<]+)</title>，decode XML entities
```

性能预算：~640KB / ~5000 programme ≈ 50ms（在 Node 实测）。H5/APP 都用同一个 parser。

### 4.2 `currentProgram(channelId)`

```ts
const now = Date.now()
return programs.find(p => p.channelId === channelId && p.start <= now && p.end > now)
```

小数据量（5000 条）linear find 在 H5 上 < 1ms，无需二分。如果数据增长到 5 万 + 再优化。

### 4.3 `progress(program)`

```ts
if (now <= program.start) return 0
if (now >= program.end) return 1
return (now - program.start) / (program.end - program.start)
```

### 4.4 `parseXmltvTime(s, tz)`

```ts
// s = "20260627000000", tz = "+0800"
const y = +s.slice(0,4); const mo = +s.slice(4,6)-1; const d = +s.slice(6,8)
const h = +s.slice(8,10); const mi = +s.slice(10,12); const se = +s.slice(12,14)
const tzSign = tz[0] === '-' ? -1 : 1
const tzOffsetMin = tzSign * (+tz.slice(1,3)*60 + +tz.slice(3,5))
return Date.UTC(y, mo, d, h, mi, se) - tzOffsetMin * 60 * 1000
```

---

## 5. 文件改动清单

### 5.1 必改

| 文件 | 改动 |
|------|------|
| `src/utils/iptvParser.ts` | + `parseXmltv()` + `parseXmltvTime()` + `decodeXmlEntities()`（~70 行） |
| `src/stores/epg.ts` | **新建** Pinia store（~110 行） |
| `src/pages/live/index.vue` | syncSource 末尾 ensureLoaded；频道列表项加 EPG 行 + 进度条 + 定时器（~60 行） |

### 5.2 不改（v1 范围外）

- `src/pages-sub/live-player/index.vue` —— 播放页节目单 tab 推迟到 v2
- `src/composables/useEpg.ts` —— 当前 store 方法足够直接用，无需 composable 包装

---

## 6. 错误处理

| 失败点 | 处理 |
|--------|------|
| m3u 没 epgUrl | store 不被调用，频道列表正常显示（无 EPG 行） |
| fetch XMLTV 失败 | `error` 写 store，UI 静默忽略，频道列表仍可用 |
| localStorage 读失败 | try/catch 跳过缓存，直接 fetch |
| localStorage 写失败（quota） | try/catch 跳过缓存，不影响本次使用 |
| XMLTV 解析失败 | 静默忽略（未来 v2 加 fallback parser） |
| EPG 行渲染时节目已结束 | 进度条 = 1；下次定时器触发后 currentProgram 返回 undefined，行消失 |

---

## 7. 测试方案

1. **手动集成测试**（H5 `pnpm dev`）：
   - 添加 `http://192.168.9.101:1234/` 源 → 看 syncSource 是否拉 EPG
   - 频道列表每个有 tvgId 的频道下方是否显示「现在播：xxx」
   - 进度条是否按比例显示（对一下节目时间）
   - 等 60s 看进度条是否前进 / 节目切换
2. **缓存测试**：
   - 第一次拉完，刷新页面 → 第二次应该秒级出 EPG（无网络请求）
   - DevTools Application > LocalStorage 看 `iptv_epg_cache_*` 是否写入
3. **降级测试**：
   - 临时改 `epgUrl` 为不可达 URL → syncSource 应不报错，频道列表正常
4. **Type check**：`pnpm type-check` 无新增错误

---

## 8. 工作量估算

- 必改部分：~240 行新代码 + ~30 行改
- 不含 v2（播放页节目单）：~390 行
- 实际代码改动分布在 3 个文件

---

## 9. 时间

预计 1 个连续工作时间单元完成（含 type check + 手动测试）。