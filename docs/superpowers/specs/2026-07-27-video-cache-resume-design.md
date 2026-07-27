# 视频缓存恢复下载设计

**日期**:2026-07-27
**状态**:Draft(待实现)
**关联模块**:`src/composables/useVideoCache.ts` / `src/utils/cache-video/` / `src/pages-sub/my-video-cache/` / `src/App.vue`

## 1. 背景与目标

### 1.1 现状
视频缓存模块已有 `_meta.json` 作为磁盘 source of truth(启动扫盘靠它重建 store entries),字段齐全(`status` / `segmentUris` / `downloadedSegments` / `interruptReason` / `error`)。但**状态变更的写入时机不完整**:

- `download()` 外层 catch 块(网络异常)只改 store 内存,**不写 _meta.json**
- `cancel()` 函数(用户取消)只改 store 内存,**不写 _meta.json**
- `App.vue::reconcileVideoCacheOnBoot` 启动核对**不处理 `'downloading'` 孤儿状态**(只处理 `corrupted ↔ completed`)

### 1.2 核心痛点
任何 `_meta.json` 卡在 `'downloading'` 的 entry,app 重启后**假死** —— UI 显示脉动圆点 + 进度条(像在下载),但实际没有下载任务在跑,用户只能手动删除。多种场景会触发(对应场景矩阵 4/5/6/7/8b):用户取消后杀 app / 断网后杀 app / 下载中强杀 / 后台被系统杀 / 崩溃等 —— 共同点是 JS 进程意外终止,catch 来不及执行。

### 1.3 目标
让 app 在任何中断场景(用户取消 / 断网 / 强杀 / 系统杀 / 崩溃)下重启后:
1. 缓存 entry 状态正确(无假死 `'downloading'`)
2. 用户能通过 UI 主动恢复下载(`partial` 状态提供"继续下载"按钮)
3. m3u8 类型精准续下(跳过已下段);HTML 类型整集重下

## 2. Scope

### 2.1 在 scope 内
- **状态机一致性**:_meta.json 在所有状态变更点同步写盘
- **启动校准**:重启时扫盘校准段数 + 清理孤儿 `'downloading'`
- **手动续下入口**:`partial` 状态加"继续下载"按钮,`downloading` 状态加"取消"按钮

### 2.2 Out of scope(YAGNI,后续可加)
- **网络感知**:断网即时 toast + 网络恢复提示(体验增强,非恢复能力本身)
- **自动续下**:app 启动后自动恢复所有 `partial` 任务(有流量风险,需"仅 WiFi"配置)
- **HTML 资源级续下**:HTML 类型整集重下(资源少,重下成本低)
- **过期 partial 自动清理**:长期未续下的 partial 自动删除(产品决策)

## 3. 方案选择

### 3.1 候选方案
- **方案 1:仅启动校准** — 改动最小(1 文件),但运行时 _meta.json 跟 store 不一致(调试困惑)
- **方案 2:仅 catch/cancel 写盘** — 强杀场景漏(catch 不执行),假死未解决
- **方案 3:启动校准 + catch/cancel 写盘 + UI 入口** — 两者互补,最稳健

### 3.2 选定方案:方案 3
- 方案 2 单独不行(强杀是原始痛点)
- 方案 1 功能完整但运行时不一致
- catch/cancel 写盘成本极低(read + patch + write 几行),让运行时 `_meta.json` 也是对的
- 启动校准是终极兜底(段文件是铁证,扫盘一定准),覆盖所有"catch 没机会执行"的场景

## 4. 状态机设计

### 4.1 5 种 status
`'downloading'` | `'completed'` | `'partial'` | `'corrupted'` | `'failed'`

### 4.2 核心不变量
**启动后 `'downloading'` 是非法状态**(app 刚启动不可能有活跃下载任务)。所有 `'downloading'` 必须在启动校准时降级为 `'partial'`。

### 4.3 状态转换规则
| 触发条件 | 新 status | interruptReason | 写盘? |
|---|---|---|---|
| download 开始 | `downloading` | null | ✅(现状) |
| download 完成 | `completed` | null | ✅(现状) |
| catch(网络/超时) | `partial` | `'network'` | ✅(新增) |
| cancel(用户) | `partial` | `'user'` | ✅(新增) |
| 启动校准:孤儿 `downloading` | `partial` | `'network'`(默认归因) | ✅(新增) |
| 启动校准:段全在下完 + manifest 存在 | `completed` | null | ✅(新增) |
| 启动校准:段全在下完 + manifest 缺失 | `partial` | `'network'`(默认归因) | ✅(新增) |
| 启动校准:目录丢失 + 原 completed | `corrupted` | 不变 | ✅(现状) |

## 5. 后端核心实现

### 5.1 关键决策

**决策 A:catch 写盘用"改法 B"**
外层 catch(`useVideoCache.ts::download` 的 catch 块)算 metaPath(`episodeMetaPath(input...)`)→ `readEpisodeMeta` → patch status/interruptReason/downloadedSegments → `writeEpisodeMeta`。**不破坏 download() / downloadM3U8() / downloadHtml() 分层架构**(不把 catch 移到内层)。

**决策 B:catch/cancel 写盘失败静默 fallback**
read/write 包 try/catch,失败时只改 store 内存(现状),不阻塞 UI。启动校准是终极兜底。

**决策 C:进度数字(downloadedSegments)不定期写**
download 过程 onProgress 只改 store 内存(现状不变)。`_meta.json` 的 downloadedSegments 只在 3 个状态变更点写:开始(=0)/ catch(=扫盘算)/ 完成(=N)。**启动校准时**扫盘算真实段数,更新 store + _meta.json。
理由:**段文件是 source of truth**,定期写 _meta.json 是过度设计(增加 IO + 无法消除被杀窗口)。

**决策 D:cancel 用 fire-and-forget**
cancel 保持同步(void 返回),内部 `writeEpisodeMeta(...).catch(()=>{})` fire-and-forget。cancel 语义是"立即停止 + 标记",写盘失败由启动校准兜底,不必让 UI 等待 IO。

**决策 E:catch 用 await(非 fire-and-forget)**
catch 块里 `await readEpisodeMeta` + `await writeEpisodeMeta`,让状态变更可靠完成才返回。理由:catch 是异常路径(不在主性能路径),用户已经看到下载失败 toast,多等几百 ms 写盘可接受;可靠性优先于速度。跟 cancel 的 fire-and-forget 形成 contrast —— cancel 是用户主动操作(要即时反馈),catch 是被动异常(可等)。

### 5.2 catch 写盘伪代码
```ts
catch (err) {
  const e = store.lookup(input.siteId, input.videoId, input.epKey)
  if (e) {
    e.status = 'partial'
    if (e.interruptReason !== 'user') e.interruptReason = 'network'
    e.error = (err as Error).message
  }
  // 新增:同步写 _meta.json(改法 B)
  try {
    const metaPath = episodeMetaPath(input.videoName, input.videoId, input.epIndex, input.epName)
    const prev = await readEpisodeMeta(metaPath)
    if (prev) {
      let downloaded = prev.downloadedSegments ?? 0
      if (prev.type === 'm3u8') {
        const dir = episodeDir(input.videoName, input.videoId, input.epIndex, input.epName)
        downloaded = (await scanDownloadedSegments(dir)).length
      }
      await writeEpisodeMeta(metaPath, {
        ...prev,
        status: 'partial',
        interruptReason: e?.interruptReason ?? 'network',
        error: (err as Error).message,
        downloadedSegments: downloaded,
      })
      console.log(`[cache-dl] catch 写盘 ${input.epKey} status=partial downloaded=${downloaded}`)
    }
  }
  catch (writeErr) {
    console.warn(`[cache-dl] catch 写盘失败(启动校准兜底): ${writeErr}`)
  }
  return { ok: false, reason: (err as Error).message }
}
```

### 5.3 cancel 写盘伪代码
```ts
function cancel(siteId: string, videoId: string, epKey: string): void {
  downloadQueue.cancel(epKey)
  const e = store.lookup(siteId, videoId, epKey)
  if (!e) return
  e.status = 'partial'
  e.interruptReason = 'user'
  // 新增:fire-and-forget 写盘
  const metaPath = episodeMetaPath(e.videoName, e.videoId, e.epIndex, e.epName)
  readEpisodeMeta(metaPath).then((prev) => {
    if (!prev) return
    writeEpisodeMeta(metaPath, { ...prev, status: 'partial', interruptReason: 'user' })
      .then(() => console.log(`[cache-dl] cancel 写盘 ${epKey}`))
      .catch(err => console.warn(`[cache-dl] cancel 写盘失败(启动校准兜底): ${err}`))
  }).catch(() => {})
}
```

## 6. 启动校准逻辑(App.vue)

### 6.1 抽纯函数 reconcileEntry(便于测试,放 `src/utils/cache-video/reconcile.ts`)
```ts
interface ScanResult {
  segmentIndices: number[]      // segments/ 下的段 index 列表(m3u8 用)
  manifestExists: boolean       // manifest.m3u8 是否存在(m3u8 用)
}

interface ReconcileResult {
  entry: CachedEpisode          // 校准后的 entry(写回 store)
  meta: EpisodeMeta | null      // 校准后的 meta(写回 _meta.json,null=未改)
  changed: boolean              // 是否有变化(避免无谓 IO)
}

/**
 * 校准单个 entry。返回 changed=true 时调用方写回 _meta.json + store。
 * - m3u8:scanFn 扫 segments/ 算段数 + 检查 manifest
 *   - 段数 = 总段数 + manifest 存在 → completed(被杀在"下完段、写 completed"窗口)
 *   - 段数 = 总段数 + manifest 缺失 → partial(manifest 没写,播放会失败;用户点继续下载时 downloadM3U8 会补写 manifest + 完成)
 *   - 0 < 段数 < 总段数 → partial + 校准 downloadedSegments
 *   - 段数 = 0 + 原 downloading → partial(孤儿降级,interruptReason 默认 network)
 *   - 段数 = 0 + 原 failed/corrupted → 保留不动(changed=false)
 * - HTML:scanFn 不扫盘,status=downloading → partial;其它不动(changed=false)
 *
 * 调用方写盘路径:`episodeMetaPath(entry.videoName, entry.videoId, entry.epIndex, entry.epName)`
 */
async function reconcileEntry(
  entry: CachedEpisode,
  scanFn: (dir: string) => Promise<ScanResult>,
): Promise<ReconcileResult>
```

### 6.2 调用时机(慢路径 + 快路径统一走 reconcileEntry)
- **慢路径**(schemaVersion 不一致,扫盘重建):扫盘读 _meta.json → 用 meta 重建 entry(含 status)→ 对每个 entry 调 reconcileEntry 校准 → changed=true 的写回 _meta.json + 用校准后 entry 重建 store
- **快路径**(schemaVersion 一致):对每个 store entry 调 reconcileEntry 校准 → changed=true 的写回 _meta.json + 更新 store
- 两条路径**校准逻辑统一**(都是 reconcileEntry),区别只是 entry 来源(慢路径从 _meta.json 重建,快路径从 store 持久化读)

### 6.3 性能:多 entry 并发限流
partial entry 多时(几十个),串行扫盘慢。用 concurrency=4 的并发限流(Promise.all + chunk)。reconcile 异步执行,不阻塞首屏(onLaunch 已 catch 异步)。

### 6.4 日志
- `[cache-reconcile] 校准 {epKey}: {oldStatus} → {newStatus} (段 {downloaded}/{total})`
- `[cache-reconcile] 校准写盘失败 {epKey}: {err}`(warn)

## 7. UI 设计(CacheItem.vue)

### 7.1 actions 区按钮矩阵
| status | 按钮 |
|---|---|
| `completed` | 播放 + 删除 |
| `downloading` | **取消(新)** + 删除 |
| `partial` | **继续下载(新)** + 播放 + 删除 |
| `corrupted` / `failed` | 删除 |

### 7.2 实现:直接调 composable(跟 removeOne 一致)
```ts
const { removeOne, download, cancel } = useVideoCache()

async function onResume() {
  const r = await download({
    siteId: props.entry.siteId,
    videoId: props.entry.videoId,
    videoName: props.entry.videoName,
    epIndex: props.entry.epIndex,
    epName: props.entry.epName,
    playFlag: props.entry.playFlag,
    playUrl: props.entry.playUrl,
    epKey: props.entry.key,
    pic: props.entry.pic,
  })
  if (!r.ok) uni.showToast({ title: r.reason, icon: 'none' })
}

function onCancel() {
  cancel(props.entry.siteId, props.entry.videoId, props.entry.key)
  uni.showToast({ title: '已暂停,可继续下载', icon: 'none' })
}
```

download 内部走 `scanDownloadedSegments` resume 逻辑(m3u8 跳过已下段)。store entry 响应式更新,CacheItem 自动重渲染。

### 7.3 onTapRow 行为不变
`isPlayable`(completed/partial)点 row 触发播放。**保持不变** —— partial 用户点 row = 播放已下段,继续下载走专门按钮。两种意图分离。

### 7.4 interruptReason 文案
- `statusMeta.partial.label` 保持"**不完整**"(简洁,不动)
- interruptReason 在 toast 里反映(可选):onResume 时 `interruptReason='network'` → toast "网络中断,继续下载中...";`'user'` → "继续下载中..."

### 7.5 按钮样式
- `btn-resume`:胶囊形(类 `btn-play`),icon ↻ 或下载箭头,文案"继续"
- `btn-cancel`:圆形(类 `btn-del`),icon ✕ 或 ⏸
- 尺寸/色值参照现有 `btn-play` / `btn-del` 风格,具体在实现时定

## 8. 场景验证矩阵(修复后全覆盖)

| # | 场景 | 修复路径 | _meta.json 最终 status | 重启后 entry |
|---|---|---|---|---|
| 1 | 正常完成 | downloadM3U8/Html 完成 | `completed` | 已缓存 ✅ |
| 2 | 用户取消(前台) | cancel 写盘 | `partial` + user | 不完整 ✅ |
| 3 | 前台断网 | catch 写盘 | `partial` + network | 不完整 ✅ |
| 4 | 取消后杀 app | cancel 已写盘 | `partial` + user | 不完整 ✅ |
| 5 | 断网后杀 app | catch 可能没执行 → 启动校准 | `partial` + network | 不完整 ✅ |
| 6 | 下载中强杀 | 启动校准兜底 | `partial` + network | 不完整 ✅ |
| 7 | 后台被系统杀 | 启动校准兜底 | `partial` + network | 不完整 ✅ |
| 8 | 段全在下完、未写 completed、manifest 已写 | 启动校准:段数=总段数 + manifest 存在 | `completed`(校准升级) | 已缓存 ✅ |
| 8b | 段全在下完、manifest 未写 | 启动校准:manifest 缺失 → 不升 completed | `partial` | 不完整,点继续补写 manifest ✅ |

## 9. 测试策略

### 9.1 vitest 单元测试(node 环境,mock plus.io)
- **paths.test.ts**:已有不动
- **新增 reconcile 测试**(`__tests__/reconcile.test.ts`):
  - 孤儿 `downloading` + m3u8 + 段部分下 → `partial` + 段数校准
  - 段全在下完、status≠completed → `completed`
  - HTML 类型 + `downloading` → `partial`(不扫盘)
  - `corrupted` 不被错误升级
- **新增 catch/cancel 写盘测试**(`__tests__/useVideoCache.test.ts`,新文件):
  - mock `writeEpisodeMeta`,验证 catch 调用 + 参数(status/interruptReason/downloadedSegments)
  - cancel fire-and-forget 不阻塞
  - 写盘失败静默 fallback(store 内存仍正确)

### 9.2 真机验证(Android 10+)
按场景矩阵跑 8 个场景。关键 log:
- 已有:`[cache-reconcile] boot: cacheRoot=...` / `[cache-fs] 扫盘...` / `[cache-dl] scanSegments...` / `[cache-dl] detectCacheType →`
- 新增:`[cache-reconcile] 校准 {epKey}: {old} → {new} (段 X/Y)` / `[cache-dl] catch 写盘 {epKey}` / `[cache-dl] cancel 写盘 {epKey}`

## 10. 改动文件清单

| 文件 | 改动 | 估计行数 |
|---|---|---|
| `src/utils/cache-video/reconcile.ts` | **新文件**:导出 `reconcileEntry` 纯函数 | ~50 行 |
| `src/App.vue` | `reconcileVideoCacheOnBoot` 升级:调用 reconcileEntry 校准所有 entry | ~25 行 |
| `src/composables/useVideoCache.ts` | catch 块写盘(改法 B)+ cancel 函数写盘(fire-and-forget) | ~25 行 |
| `src/pages-sub/my-video-cache/components/CacheItem.vue` | 加继续下载/取消按钮 + `onResume`/`onCancel` + 样式 | ~30 行 |
| `src/utils/cache-video/__tests__/` | 新增 `reconcile.test.ts` + `useVideoCache.test.ts` | ~100 行 |

**总改动 ~230 行(含测试)**。无新依赖,reconcileEntry 抽到独立文件便于测试。

## 11. 风险与缓解

| 风险 | 缓解 |
|---|---|
| 启动校准多 entry 扫盘慢(几十个 partial) | 并发限流(concurrency=4)+ 异步执行不阻塞首屏 |
| catch 写盘失败(IO 异常) | 静默 fallback 到 store 内存,启动校准兜底 |
| cancel fire-and-forget 写盘丢失 | 启动校准兜底(段文件是铁证) |
| reconcile 抽函数引入 bug | 单元测试覆盖 4 种校准场景 |
| UI 按钮误触(onTapRow vs onResume) | onTapRow 不变,按钮 `@tap.stop` 阻止冒泡(跟现有 btn-play/btn-del 一致) |

## 12. 决策记录(ADR)

### ADR-1:Scope 选 A(状态正确 + 手动续下),不含网络感知/自动续下
- **理由**:YAGNI。核心痛点(假死)A 已解决。网络感知是体验增强,自动续下有流量风险(需"仅 WiFi"配置),都是独立产品决策,先做 A 真机用一段时间再评估。

### ADR-2:HTML 类型整集重下,不做资源级续下
- **理由**:YAGNI。HTML 类型在 CMS 源占比小,单集资源数少(< 20),重下成本可控。m3u8 才是缓存大头(几百段),精准续下价值高,已实现。

### ADR-3:方案 3(启动校准 + catch/cancel 写盘)
- **理由**:方案 2 单独漏强杀场景(原始痛点),方案 1 运行时不一致。两者互补:catch/cancel 减少不一致窗口,启动校准是终极兜底(段文件是铁证)。

### ADR-4:cancel 用 fire-and-forget 而非 async
- **理由**:cancel 语义是"立即停止 + 标记",UI 不应等 IO。写盘失败由启动校准兜底。

### ADR-5:进度数字(downloadedSegments)不定期写
- **理由**:段文件是 source of truth,定期写是过度设计(增加 IO + 无法消除被杀窗口)。

## 13. 真机验证清单

1. HBuilderX 重新打包 APK
2. Android 10+ 真机,跑 8 个场景:
   - 场景 1:正常下一集 → 完成 → 重启 → 已缓存
   - 场景 2:下载中点"取消" → 重启 → 不完整 + 继续 按钮
   - 场景 3:下载中断网(等 queue 重试失败)→ 重启 → 不完整
   - 场景 4:取消后立刻杀 app → 重启 → 不完整
   - 场景 5:断网后杀 app → 重启 → 不完整
   - 场景 6:下载中强杀(任务管理器划掉)→ 重启 → 不完整
   - 场景 7:下载中切后台等系统杀 → 重启 → 不完整
   - 场景 8:下完段但杀在写 completed 之前 → 重启 → 已缓存(校准升级)
3. 每个场景看 log 确认状态机正确
4. iOS 也跑一次(确认 writeTextViaAndroidIO 降级路径不影响)

## 14. 关联文档与上下文

- 既有 spec:`docs/superpowers/specs/2026-06-15-video-cache-design.md`(视频缓存初始设计)
- 同时段修复(本会话):
  - Android 10+ 缓存根用沙盒 `_doc/`(memory `project-android-scoped-storage-cache-root.md`)
  - HLS 段名三函数约定一致(memory `project-video-cache-segment-name-mismatch.md`)
- 排查经验:`CLAUDE.md` "视频缓存列表找不到诊断进度"(memory `project-video-cache-list-missing.md`)
