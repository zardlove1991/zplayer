# 设置页整合设计（26 项 → 13 项）

> 状态：**已实施**（2026-11-20 用户拍板方案 A + 聚合插件归内容源 hub + 顶部横向 pill tab；2026-11-21 全部 4 阶段落地，深链回归 27 例 + 导航 13 项审计绿，门禁 desktop-ui 379 + app-core 14 + 双 typecheck 干净；Electron/Tauri 真机验收清单见实施计划 Task 11，待跑）。
> 本文档是设计稿，实施计划另出（writing-plans）。
> 起因：用户反馈「配置页面散落、配置格外多，能不能整合到一起方便管理」，痛点三项全中：
> 相关功能被拆散 / 「通用」组 13 项大杂烩 / 26 项导航总量压迫。

---

## 1. 现状盘点

设置 rail 共 **26 项 7 组**（`SettingsNav.vue`），section 组件合计约 5050 行：

| 组 | 项 | 规模（行） |
|---|---|---|
| 资源 (2) | 源管理（SourceManager 内联）、源诊断 | RuleDebug 311 |
| 通用 (13) | 首页、外观主题、全局快捷键、壁纸、数据同步、配置二维码、AI 助手、网盘搜索、新闻、Emby、扫码分享、浏览器插件、网络 | Sync 614 / News 281 / Pan 230 / Ai 191 / Emby 190 / ConfigQr 131 / Share 128 / ExtensionBridge 123 / Appearance 122 / Home 108 / Shortcuts 108 / Network 108 |
| 视频 (6) | 播放设置、TMDB 配置、数据管理、磁力下载、磁力搜索、TVBox 导入 | MagnetSearch 691 / Torrent 403 / Playback 343 / Tvbox 267 / VideoData 127 / Tmdb 63 |
| 音乐 (1) | 播放与数据（**已整合单页，先例**） | Music 113 |
| 小说 (2) | 阅读设置、数据管理 | Novel 96 / NovelData 81 |
| 缓存 (1) | 缓存管理（CacheManager 内联） | — |
| 其他 (1) | 关于 | About 125 |

散落证据：磁力下载/搜索两页、数据管理散三处（video-data / novel-data / cache）、
同步/二维码/分享三入口、TMDB 63 行独占一页。

### 1.1 硬约束（整合不得破坏）

1. **深链** `?section=<id>`：消费方全在仓库内——Sidebar（about/sources）、TopBarUpdate（about）、
   NewsView（news）、MagnetSearch（magnet-search）、PanSearch（pan）、Home 空态备选卡（tvbox/sync）、
   router `/sources` 重定向、RuleDebug→sources / VideoData→sync 的 navigate。
   外部无消费方（extension 未深链设置）。旧 id 须永久可解析（书签/历史 URL）。
2. **capability 过滤**（`settings-sections.ts::SECTION_REQUIRES`，P4 发布门槛 ADR 0004）：
   Tauri 壳（legacyServices=false）隐藏 torrent/share/pan/extension-bridge/tvbox/wallpaper；
   shortcuts 依赖 globalShortcuts；cache 依赖 videoCache。整合后过滤粒度须从 section 级
   细化到 **tab 级**（hub 内部分 tab 可用时 hub 仍显示）。
3. **KeepAlive 状态存活**（Settings.vue 内层 KeepAlive）：未保存表单编辑 / torrent 事件订阅 /
   TV 配对会话跨 section 切换存活。整合后等价语义须保持。
4. **config-qr 表单快照中转**：SyncSettings/AiSettings/TmdbSettings 经 transfer 事件上报实时表单值
   （watch immediate），Settings.vue 持三个 ref 传给 ConfigQrSettings；初值取各 store 兜住
   「深链直达 config-qr、源 section 尚未挂载」。整合后此链路须等价。
5. **白名单单一事实源**：`settings-sections.ts` 同时服务默认值、深链解析、capability 过滤、
   导航标注——整合不得引入第二份白名单。
6. 死组件 `DiscoverSettings.vue`（96 行，无任何引用，discover 早已移出白名单）顺手清理。

---

## 2. 方案 A：媒体分组 + 组内合页（推荐）

保留视频/音乐/小说媒体分组（用户心智不变），「通用」拆成三个功能 hub + 两个独立项，
组内相关页合并为 **tab 页**。26 → **13 项**：

```
资源 (1)
  内容源 [hub·4tab]      源管理 | TVBox 导入 | 聚合插件导入 | 源诊断
通用 (5)
  外观与首页 [hub·3tab]  外观主题 | 壁纸 | 首页
  同步与分享 [hub·3tab]  数据同步 | 配置二维码 | 扫码分享
  扩展与集成 [hub·5tab]  AI 助手 | 网盘搜索 | Emby | 浏览器插件 | 新闻
  全局快捷键             （独立，capability: globalShortcuts）
  网络                   （独立）
视频 (3)
  播放与元数据 [hub·2tab] 播放设置 | TMDB 配置
  磁力 [hub·2tab]        磁力下载 | 磁力搜索
  数据管理               （video-data 独立）
音乐 (1)
  播放与数据             （已整合，不动）
小说 (1)
  阅读与数据 [hub·2tab]  阅读设置 | 小说数据管理
缓存 (1)
  缓存管理               （独立，跨媒体，不并入数据 hub）
其他 (1)
  关于
```

### 2.1 各 hub 聚合理由

- **内容源**：获取（TVBox 订阅 / 聚合插件批量导入）+ 管理（源管理）+ 诊断（源诊断）——
  「源的一生」在同一页。聚合插件块从 SyncSettings 抽出为独立组件（见 §4.4）。
- **外观与首页**：主题色 / 壁纸 / 首页布局都是「应用长什么样」。
- **同步与分享**：WebDAV/GitHub 同步 + 配置二维码（载荷就是 sync/ai/tmdb 快照）+ 扫码分享——
  「数据怎么进出设备」。二维码与同步相邻后，快照中转链路最短。
- **扩展与集成**：AI / 网盘 / Emby / 浏览器插件 / 新闻全是「外部服务接入」，5 tab 最大 hub。
- **播放与元数据**：TMDB 63 行独占一页过碎，它是播放/详情刮削的配置，并入播放设置。
- **磁力**：下载（任务管理）+ 搜索（搜索源）同一领域两页，合并。
- **阅读与数据**：对齐音乐「播放与数据」先例，小说两页合一。

### 2.2 capability 过滤示例（Tauri 壳）

| hub | 隐藏的 tab | 剩余 |
|---|---|---|
| 内容源 | TVBox 导入 | 源管理 / 聚合插件 / 源诊断 |
| 扩展与集成 | 网盘搜索 / 浏览器插件 | AI / Emby / 新闻 |
| 磁力 | 磁力下载 | 磁力搜索 |
| 外观与首页 | 壁纸 | 外观主题 / 首页 |
| 全局快捷键 | 整项隐藏（globalShortcuts=false） | — |

hub 可用判定：**任一 tab 可用则 hub 显示**；深链命中被隐藏 tab 时回退 hub 首个可用 tab。

---

## 3. 方案 B：功能 hub 优先（已否决，留档对比）

按功能重组，媒体只留音乐/小说两个已整合 hub。26 → **8 项**：

```
内容源        源管理 | TVBox | 聚合插件 | 源诊断 | 磁力搜索
播放与观影    播放设置 | TMDB | 全局快捷键 | 网络
数据与同步    视频数据 | 小说数据 | 缓存管理 | 数据同步 | 配置二维码 | 扫码分享
扩展与集成    AI | 网盘 | Emby | 浏览器插件 | 新闻 | 磁力下载
外观与首页    主题 | 壁纸 | 首页
音乐          播放与数据
小说          阅读设置
关于
```

**代价（如实列出）**：
- 小说数据管理被拆到「数据与同步」、阅读设置留在「小说」——媒体心智被打断。
- 磁力搜索归「内容源」、磁力下载归「扩展与集成」——同一领域被 taxonomy 撕开（下载是任务管理，
  硬塞哪边都别扭）。
- 8 项虽精简，但每个 hub 平均 4~6 tab，tab 深度换导航短，找具体配置仍要扫 tab。
- 用户需重新学习导航位置。

---

## 4. 技术设计（A/B 共用）

### 4.1 通用 hub 容器 + tab 注册表

新增 `components/settings/SettingsHub.vue`（唯一容器组件，数据驱动）：

```ts
interface SettingsTab {
  id: string                 // canonical tab id（沿用旧 section id，如 'tvbox'）
  label: string
  icon: Component
  component: Component       // 现有 section 组件，原样挂载
  requires?: SettingsSectionRequires
}
```

- tab 注册表放 `settings-sections.ts`（单一事实源延伸）：`SETTINGS_HUBS: Record<HubId, SettingsTab[]>`。
- 渲染：顶部横向 pill tab bar（active 走 `--accent-gradient`，对齐 redesign 分类 bar 形态）+
  `<KeepAlive><component :is="activeTab.component" /></KeepAlive>`。
- **tab 惰性挂载 + 访问后保活**：与现状「section 首次进入才挂载、KeepAlive 缓存」语义等价。
- hub 自身被 Settings.vue 的 KeepAlive 缓存 → activeTab 跨 section 切换存活。
- tab bar 形态**已定：顶部横向 pill**（active 走 `--accent-gradient`，对齐 redesign 分类 bar），
  自绘或复用 app-core TabBar 由实施计划定，视觉形态不变。

### 4.2 深链兼容（别名映射，永久保留）

`settings-sections.ts` 演进：

```ts
// canonical id = 13 个 hub/独立项；旧 26 id 全部进别名表
const SECTION_ALIASES: Record<string, { section: SettingsSection, tab?: string }> = {
  tvbox: { section: 'content-sources', tab: 'tvbox' },
  sources: { section: 'content-sources', tab: 'sources' },
  'rule-debug': { section: 'content-sources', tab: 'rule-debug' },
  sync: { section: 'sync-share', tab: 'sync' },
  ai: { section: 'integrations', tab: 'ai' },
  tmdb: { section: 'playback-meta', tab: 'tmdb' },
  // …其余旧 id 同理；独立项旧 id 直接映射自身
}
resolveSettingsSection(value)  // 旧 id → hub id（Settings.vue 分发不变）
resolveSettingsTab(value)      // 旧 id → tab id（新增）
```

- Settings.vue：hub 分支接 `:initial-tab="resolveSettingsTab(route.query.section)"`；
  watch route.query.section → 同步 hub 内 tab（同路由参数变化，vue-router 最佳实践）。
- 仓内深链消费方（§1.1 清单）机会主义更新为 canonical id，**别名永久兜底**。
- `isSectionAvailable`：hub 查「任一 tab 可用」；独立项不变。

### 4.3 KeepAlive 与状态等价

| 现状 | 整合后 | 等价性 |
|---|---|---|
| section 首次进入挂载 | tab 首次点击挂载 | ✓ 惰性一致 |
| 访问过的 section 跨切换保活 | hub 内 KeepAlive 保活已访问 tab | ✓ |
| activeSection 跨页面存活 | hub 被 Settings KeepAlive 缓存，activeTab 随之存活 | ✓ |
| torrent 事件订阅在组件 setup | 组件原样搬入 tab，setup 不变 | ✓ |

### 4.4 config-qr 快照中转 + 聚合插件抽出

- **聚合插件块抽出**：SyncSettings（614 行）内 aggregatePlugin 区块（表单 + 导入导出）抽为
  `AggregatePluginSettings.vue`，挂内容源 hub。SyncSettings 留 WebDAV/GitHub。
- **快照链路**：Settings.vue 三个 transfer ref 不动；hub 容器把 tab 组件的
  `transfer-change` / `ai-change` / `tmdb-change` 事件**向上转发**（hub emits 同名事件）。
  aggregatePlugin 快照改由 AggregatePluginSettings 上报（字段形状不变：{enabled, filename}）。
- 「深链直达 config-qr、源 tab 未挂载」兜底不变（初值取 store）。
- 回归测试：config-qr 载荷逐字段比对（含未保存编辑态）。

### 4.5 导航与清理

- SettingsNav：7 组 13 项（方案 A），icon 沿用 @vicons/ionicons5；capability 过滤走 hub 判定。
- 删除死组件 DiscoverSettings.vue。
- OD 设计稿 rail（tvbox-import.html 等原型帧）画的是旧 26 项 rail——实施后同步更新
  SettingsNav 落地形态，原型帧标注过期（不阻塞实施）。

### 4.6 测试策略

| 层 | 用例 |
|---|---|
| settings-sections.test | 26 旧 id 别名解析全覆盖；hub capability 判定（Tauri 组合）；白名单单一事实源 |
| SettingsNav.test | 13 项渲染；capability 隐藏；深链选中态 |
| SettingsHub.test（新） | tab 切换 / 惰性挂载 / KeepAlive 保活 / initial-tab 深链 / 隐藏 tab 回退 |
| 深链回归 | 每个旧 ?section= id → 正确 hub + tab（参数化 26 例） |
| config-qr 回归 | 快照载荷逐字段（含 aggregate 抽出后） |
| 各 hub 冒烟 | 挂载 + tab 全切换不抛错 |

门禁：desktop-ui 全量 + app-core + shared tvbox + desktop-ui/apps-tv typecheck。

---

## 5. 迁移顺序（每阶段独立可发布，别名保中途兼容）

| 阶段 | 内容 | 风险点 |
|---|---|---|
| P1 | 基础设施：SettingsHub + tab 注册表 + 别名映射 + Settings.vue 分发；**内容源 hub** 落地（含聚合插件抽出 + 快照改线） | 聚合抽出回归（config-qr 测试兜底） |
| P2 | **同步与分享** + **扩展与集成** hub（transfer 事件转发层） | 快照中转跨 hub 转发 |
| P3 | **外观与首页** + **播放与元数据** + **磁力** + **阅读与数据** hub | 低风险纯搬运 |
| P4 | SettingsNav 13 项收口；死组件清理；深链消费方更新 canonical；文档/原型帧标注 | 导航测试更新 |

P1 完成即验证容器模式与最难的抽出重构；P2/P3 是模式复制。任一阶段叫停，
别名表保证旧深链与导航仍工作（已搬的走 hub，未搬的走旧 section）。

---

## 6. 风险与缓解

1. **tab 发现性**：扁平 26 项变 13 项 + tab，老用户找配置多一次点击。
   缓解：hub 命名直白（内容源/同步与分享）+ tab 带 icon + 深链别名直达 tab。
2. **保活内存**：hub 内已访问 tab 全保活，组件实例数与现状等价（现状访问过的 section 也全保活），
   不新增量级。
3. **聚合插件抽出**：唯一真重构（其余纯搬运）。config-qr 载荷测试 + 同步页回归兜底。
4. **capability 粒度变化**：tab 级过滤是新逻辑，Tauri 壳须实测（P1 验收含 Tauri 组合单测）。

## 7. 验收标准

- 导航 13 项，「通用」大杂烩消失。
- 26 个旧 ?section= 深链全部落到正确 hub + tab。
- Tauri capability 过滤 tab 级正确，hub 不出现空壳。
- config-qr 载荷与整合前逐字段一致。
- 各 section 内容视觉零回归（组件原样搬运）。
- 门禁全绿（§4.6）。

## 8. 决策记录（2026-11-20 用户拍板）

1. **方案 A**：媒体分组 + 组内合页，26→13 项。理由：媒体心智不变 + 三痛点全解 +
   磁力/小说不被 taxonomy 撕开。方案 B 否决留档（§3）。
2. **聚合插件归内容源 hub**：「导入」心智，与 TVBox 订阅并列、与 Home 空态备选卡文案一致；
   接受从 SyncSettings 抽出 + config-qr 快照改线的重构成本（§4.4）。
3. **hub tab 形态：顶部横向 pill**：对齐 redesign 分类 bar，不占横向空间。
4. **缓存管理保持独立**：跨媒体、体量大，不并入数据 hub。