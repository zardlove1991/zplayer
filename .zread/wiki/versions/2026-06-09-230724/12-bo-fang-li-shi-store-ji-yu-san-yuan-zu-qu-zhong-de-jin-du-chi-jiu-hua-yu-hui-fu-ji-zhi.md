播放历史 Store 是 zplayer 播放体验闭环的关键纽带——它不仅记录用户"看过什么"，更精确到"每一集看到第几秒"。通过 **三元组去重**（`id + siteId + playFlag`）和 **集级进度映射表**（`episodeProgressMap`）的双重设计，该 Store 在播放器、详情页和历史列表三个场景之间建立起一套完整的进度持久化与恢复机制，让用户在切换集数、切换线路甚至跨会话后都能无缝续播。

Sources: [history.ts](src/stores/history.ts#L1-L81)

## 数据模型：HistoryItem 与 EpisodeProgress

整个历史系统的核心数据结构由两个 TypeScript 接口定义。`EpisodeProgress` 是一个轻量值对象，仅包含 `progress`（当前播放秒数）和 `duration`（视频总时长），作为集级粒度的进度快照。`HistoryItem` 则承载一条历史记录的全部上下文：

| 字段 | 类型 | 职责 |
|---|---|---|
| `id` | `string` | 影视资源的唯一标识，来自 CMS 适配器返回的 `CmsVideoDetail.id` |
| `name` | `string` | 影视名称，用于历史列表展示 |
| `pic` | `string?` | 封面图 URL |
| `siteId` | `string` | 所属数据源的站点 ID，与 [站点管理 Store](11-zhan-dian-guan-li-store-shu-ju-yuan-zeng-shan-gai-cha-yu-mo-ren-yuan-chu-shi-hua) 中的 `Site.id` 对应 |
| `playFlag` | `string` | 播放线路标识，来自 `CmsVideoDetail.playFlags` 数组 |
| `episodeIndex` | `number` | 当前正在播放的集数索引 |
| `episodeName` | `string` | 当前集数名称 |
| `playUrls` | `string[]` | 该线路下的全部播放地址，用于历史列表直接跳转播放器 |
| `progress` | `number` | 当前集的播放进度（秒） |
| `duration` | `number` | 当前集的视频总时长（秒） |
| `updatedAt` | `number` | 最后更新时间戳（`Date.now()`） |
| `episodeProgressMap` | `Record<number, EpisodeProgress>?` | **集级进度映射表**，键为 `episodeIndex`，值为该集的进度快照 |

三元组 `(id, siteId, playFlag)` 的设计值得注意：同一个影视资源在不同数据源（站点）下可能有不同的 ID，同一站点下又可能有多条播放线路（如"线路1"、"线路2"）。三元组确保了"同一影片 + 同一站点 + 同一线路"的唯一性，避免不同源或不同线路之间的进度互相覆盖。

Sources: [history.ts](src/stores/history.ts#L4-L23)

## upsert 算法：三元组去重与进度合并

`upsert` 是整个 Store 最核心的写操作方法，它同时承担"插入新记录"和"更新已有记录"两种职责，并通过 **进度映射表合并** 策略确保跨集播放时不会丢失历史进度。算法流程如下：

```mermaid
flowchart TD
    A["调用 upsert(item)"] --> B["三元组查找：<br/>id + siteId + playFlag"]
    B --> C{找到匹配记录?}
    C -->|是| D["合并 episodeProgressMap：<br/>existing ∪ incoming"]
    D --> E["移除旧记录 splice(idx, 1)"]
    E --> F["将当前集进度写入 map<br/>item.episodeProgressMap[episodeIndex]<br/>= { progress, duration }"]
    C -->|否| G["初始化空 episodeProgressMap<br/>（如果不存在）"]
    G --> F
    F --> H["unshift 插入数组头部"]
    H --> I{数组长度 > 500?}
    I -->|是| J["截断至 MAX_HISTORY"]
    I -->|否| K["完成"]
    J --> K
```

**合并策略**的关键在于 `{ ...existing.episodeProgressMap, ...item.episodeProgressMap }` 这行展开运算——它将已有记录中所有集的进度快照保留，仅用新传入的进度覆盖对应集。这意味着用户在第 3 集暂停后跳到第 5 集，第 3 集的进度仍然被完整保留在映射表中。

另一个细节是 **先移除再插入** 的策略：当找到已有记录时，先通过 `splice(idx, 1)` 将其从原位置移除，然后通过 `unshift` 将更新后的记录插入数组头部。这保证了历史列表按"最近播放"排序的语义正确性。

Sources: [history.ts](src/stores/history.ts#L30-L52)

## 进度恢复：getProgress 与详情页的续播定位

`getProgress` 方法提供精确到单集粒度的进度查询能力。它接收完整的三元组参数 `(id, siteId, playFlag)` 加上目标 `episodeIndex`，从匹配记录的 `episodeProgressMap` 中取出对应集的 `progress` 值。如果记录不存在或该集没有进度数据，返回 `0` 表示从头播放。

```mermaid
sequenceDiagram
    participant Player as 播放器页面
    participant History as History Store
    participant Detail as 详情页
    
    Note over Player: 用户进入播放器
    Player->>History: getProgress(id, siteId, flag, epIndex)
    History-->>Player: saved progress (秒)
    Player->>Player: saved > 5 ? seekTo(saved) : 从头播放
    
    Note over Detail: 用户进入详情页
    Detail->>History: history.find(id + siteId + flag)
    History-->>Detail: HistoryItem 或 undefined
    Detail->>Detail: 计算 historyEpIndex
    Detail->>Detail: CTA 显示"继续播放 第X集"
    Detail->>Detail: 自动滚动到上次集数
```

在播放器页面中，`onLoad` 生命周期调用 `getProgress` 获取该集的已保存进度，并应用一个 **5 秒门槛**：只有当保存的进度超过 5 秒时才执行 seekTo 恢复，避免短时间误触导致从非零位置开始播放。在详情页中，`historyEpIndex` 计算属性利用相同的三元组查找逻辑定位到上次播放的集数索引，进而驱动 CTA 按钮文案（"继续播放 第X集" vs "立即播放"）和选集列表的自动滚动定位。详情页甚至会在 `loadDetail` 完成后自动切换到上次使用的播放线路（`activeFlagIndex`），确保续播体验的一致性。

Sources: [history.ts](src/stores/history.ts#L54-L61), [player/index.vue](src/pages-sub/player/index.vue#L166-L187), [detail/index.vue](src/pages-sub/detail/index.vue#L56-L84)

## 进度写入：播放器页面的节流保存策略

播放器页面在三个时机触发 `historyStore.upsert`，分别对应不同的保存语义：

| 触发时机 | 方法 | 节流策略 | 语义 |
|---|---|---|---|
| `handleTimeUpdate` | `timeupdate` 事件回调 | 5 秒节流（`now - lastSaveTime < 5000`） | 实时进度快照 |
| `handleEnded` | 视频播放结束 | 无节流，立即保存 | 精确记录结束时刻 |
| `onUnmounted` / `goBack` / `switchEpisode` | 页面销毁 / 返回 / 切集 | 无节流，立即保存 | 确保离开前进度不丢失 |

**节流机制**的设计考量在于 `timeupdate` 事件的高频特性（约每 250ms 触发一次）。如果不做节流，每次触发都会执行一次 `findIndex` 查找 + 对象展开 + 数组 splice/unshift + Pinia 持久化写入，造成不必要的性能开销。5 秒间隔在"进度精度"与"写入频率"之间取得了合理平衡。值得注意的是，`hasResumed` 标志位确保了 seekTo 恢复过程中不会将恢复前的旧时间写入 Store——只有当播放器实际播放到 seekTo 位置的 50% 以上时，才开始记录真实进度。

Sources: [player/index.vue](src/pages-sub/player/index.vue#L240-L313)

## 历史列表展示与操作

收藏/历史页面通过 Tab 切换展示历史记录列表。列表以 `history` 数组的自然顺序（最近播放在前）渲染，每条记录的 `key` 使用 `${item.id}-${item.siteId}-${item.playFlag}` 三元组组合确保唯一性。列表项展示封面、名称、来源站点、集数名称、更新时间和播放进度百分比。

**直接跳播**是一个实用的交互设计：当历史记录中包含 `playUrls` 数据时，点击历史项会直接携带完整的播放参数跳转到播放器页面，跳过详情页的中转。只有当 `playUrls` 为空（如旧版本数据缺失）时，才降级为跳转详情页。此外，点击历史项时还会自动切换到该记录所属的数据源（`siteStore.setCurrentSite(item.siteId)`），确保播放器能正确解析视频地址。

`clearHistory` 和 `removeHistory` 提供了两种粒度的删除能力：`removeHistory` 按 `(id, siteId)` 二元组删除某部影片的全部历史（覆盖所有线路），`clearHistory` 则清空整个数组。清除操作前通过 `uni.showModal` 弹出确认对话框，防止误操作。

Sources: [favorites/index.vue](src/pages/favorites/index.vue#L35-L136)

## 持久化与容量控制

Store 通过 `persist: true` 配置项接入 [Pinia 持久化插件](27-pinia-chi-jiu-hua-pei-zhi-yu-uni-app-storage-gua-pei)，底层使用 `uni.setStorageSync` / `uni.getStorageSync` 将完整的 `history` 数组序列化为 JSON 存入本地存储。每次 `upsert` 调用后，Pinia 插件自动检测状态变化并触发同步写入。

**容量上限**设为 `MAX_HISTORY = 500`。当 `upsert` 导致数组长度超过 500 时，通过 `splice(MAX_HISTORY)` 截断尾部（即最旧的记录）。考虑到每条 `HistoryItem` 包含 `playUrls` 数组（可能包含数百个播放地址字符串），500 条上限在存储空间与历史深度之间做了务实的取舍。

```mermaid
graph LR
    subgraph "Pinia Store (内存)"
        H["history: HistoryItem[]"]
        EM["episodeProgressMap<br/>集级进度映射"]
    end
    subgraph "uni.Storage (持久化)"
        S["history key<br/>JSON 序列化"]
    end
    H --- "| persist: true<br/>自动双向同步" --- S
    EM -.-> "| 嵌套在 HistoryItem 内<br/>随 upsert 更新" .- H
```

Sources: [history.ts](src/stores/history.ts#L25-L80), [main.ts](src/main.ts#L1-L21)

## 架构总结：三层协作的数据闭环

播放历史系统不是一个孤立的 Store，而是与播放器页面、详情页和历史列表页紧密协作的三层架构：

- **写入层**（播放器页面）：通过 `upsert` 以 5 秒节流 + 离开时立即保存的方式，持续将播放进度写入 Store
- **查询层**（详情页）：通过 `getProgress` 和直接查找 `history` 数组，实现续播定位和线路自动切换
- **展示层**（收藏/历史页面）：渲染历史列表，支持直接跳播、单条删除和全部清除

这套机制的起点和终点都是三元组 `(id, siteId, playFlag)`——它既是去重判据，也是查询索引，还是列表渲染的 key。理解了这个三元组，就理解了整个历史系统。

Sources: [history.ts](src/stores/history.ts#L1-L81)

---

**下一步阅读**：了解其他 Store 的实现细节，请参阅 [收藏、播放器设置、主题设置 Store 详解](13-shou-cang-bo-fang-qi-she-zhi-zhu-ti-she-zhi-store-xiang-jie)；了解历史进度如何驱动详情页的完整交互，请参阅 [影视详情页：播放线路切换、历史续播定位与收藏联动](19-ying-shi-xiang-qing-ye-bo-fang-xian-lu-qie-huan-li-shi-xu-bo-ding-wei-yu-shou-cang-lian-dong)；了解 Pinia 持久化的底层配置，请参阅 [Pinia 持久化配置与 uni-app Storage 适配](27-pinia-chi-jiu-hua-pei-zhi-yu-uni-app-storage-gua-pei)。