# 站点健康检查探测增强（P0 Spec）

> 状态：设计待 review · 2026-07-31
> brainstorming 记录：从初稿方向 A（adapter 加 healthProbe 方法）改为方向 B（health 层组合探测），理由见 §3
> 关联代码：`src/composables/useSiteHealth.ts`（**唯一改动文件**）
> 关联脚本：`scripts/diagnose-bilibili.mjs`（人工排查用，与本方案互补）
> 关联 memory：`project-bilibili-region-deprecated`、`project-bilibili-audio-cdn-referer`

## 1. 背景与问题

site-health 系统启动时对每个源调 `adapter.getCategories()` 判定健康。但 bilibili 的 `getCategories()` 返回**硬编码常量**（`PARTITION_CATEGORIES`），不联网 → 永远 healthy，列表/播放实际挂了也检测不到（「假健康」）。

| adapter | `getCategories()` 实现 | 健康检查是否真联网 |
|---|---|---|
| `bilibili.ts`（视频端） | 硬编码 `PARTITION_CATEGORIES` | ✗ **假健康** |
| `t1-json.ts` / `t0-xml.ts` | `http({ ac: 'class' })` 真联网 | ✓ |

**真实案例（2026-07-31）**：b 站下线 `/x/web-interface/dynamic/region`，视频端 B 站列表全空，但 site-health 色点仍绿，健康检查没给任何失效信号。

## 2. 方案（方向 B：health 层组合探测）

不动 adapter 接口，只在 `useSiteHealth.runCheck` 里组合调现有方法：

```
getCategories()  →  getVideoList(cats[0].id, 1)
```

- `getCategories()`：分类（t1/t0 真联网，bilibili 硬编码）
- `getVideoList(cats[0].id, 1)`：**真联网测列表主功能**（新增这一步）

bilibili 的 `getVideoList('3', 1)` 会真打 `ranking/region`，接口挂就抛错 → unhealthy。**所有 video adapter（bilibili/t1/t0/t2/t3/t4）立即受益，零 adapter 改动**。

## 3. 为什么不是方向 A / C

brainstorming 时对比三个方向：

| | A. adapter 加 `healthProbe()` | **B. health 层组合（本方案）** | C. 只修 bilibili `getCategories` 联网 |
|---|---|---|---|
| adapter 改动 | 每个 adapter 要写 | **零** | 只改 bilibili |
| 覆盖范围 | 仅实现的 adapter | **所有 video adapter** | 仅 bilibili |
| 新抽象 | ICmsAdapter +1 方法 | **无** | 无 |
| 评语 | 过度设计（YAGNI） | **主功能就是 getVideoList，统一测够用** | 污染 getCategories 语义，且只解决一个 adapter |

选 B：零改动 + 全覆盖 + 不引入新抽象。

## 4. 唯一代码改动

```ts
// src/composables/useSiteHealth.ts::runCheck
async function runCheck(site: Site): Promise<SiteHealth> {
  const t0 = Date.now()
  try {
    const adapter = createAdapter(site)
    const cats = await adapter.getCategories()
    // 新增：真联网测列表接口（解决 bilibili 假健康；所有 video adapter 统一受益）
    if (cats.length > 0)
      await adapter.getVideoList(cats[0].id, 1)
    return {
      siteId: site.id, status: 'healthy',
      latencyMs: Date.now() - t0, categoryCount: cats.length,
      checkedAt: Date.now(),
    }
  }
  catch (err) {
    return {
      siteId: site.id, status: 'unhealthy',
      error: (err as Error).message || String(err),
      checkedAt: Date.now(),
    }
  }
}
```

改动点：`runCheck` 内新增一句 `getVideoList(cats[0].id, 1)` + `cats` 为空时跳过的保护。**仅此一个文件、一处改动**。

## 5. 范围与边界

**P0 做**：
- `runCheck` 加 `getVideoList` 联网探测
- 解决 bilibili 假健康
- 所有 video adapter 受益

**P0 不做（明确盲点）**：
- WBI 签名链路挂掉（`ranking/region` 不依赖签名，列表能用则 healthy）→ P1 能力级才表达
- `search` 接口失效 → P1
- `playurl` / CDN Referer → `diagnose-bilibili.mjs` 人工排查范畴，不进 health
- music adapter 健康检查 → music 走另一个 factory（`getMusicAdapter`），不进 site-health，是独立话题

**P1/P2 展望**：
- P1：能力级粒度（list/search 分项 + `degraded` 黄色态），届时 `runCheck` 测多个方法并返回分项结果
- P2：列表为空且 list 能力 fail 时，UI 显示「接口失效」占位

## 6. 向后兼容

- adapter 接口零改动 → 老 adapter 无影响
- `SiteHealth` 类型不变 → store/UI 无影响
- 唯一行为变化：所有源启动时多一次 `getVideoList` 请求（后台 `concurrency=2`，不阻塞首屏）

## 7. 验证

| 用例 | 期望结果 |
|---|---|
| bilibili 源，ranking/region 正常 | `healthy` 绿 |
| bilibili 源，手动改坏 ranking URL | **`unhealthy` 红（P0 前是绿）** |
| t1-json 源 | 仍 healthy（getCategories + getVideoList 都过） |
| 某源 getCategories 返回空 | 跳过 getVideoList，仅靠 getCategories（退回现状） |
| App.vue 启动 checkAllInBackground | 仍后台跑，不阻塞 |

**关键验证**：手动把 `bilibili.ts::getVideoList` 里的 region URL 改错，重启后 bilibili 源色点应变红、error 含接口异常信息。

## 8. 风险与取舍

| 风险 | 应对 |
|---|---|
| 启动每源多一次 `getVideoList` 请求 | 后台 concurrency=2，列表 ps 由 adapter 定（≤20），可接受 |
| 某源 `getVideoList(tid, 1)` 特别重 | 健康检查后台跑，latency 不影响首屏；runCheck 有 try/catch 兜底 |
| `cats[0].id` 不是有效 tid | 极少见；`getVideoList` 抛错 → unhealthy，可接受（宁严不漏） |

## 9. 实施清单

- [ ] `src/composables/useSiteHealth.ts`：`runCheck` 加 `getVideoList(cats[0].id, 1)` 调用 + `cats` 空保护
- [ ] 验证：手动改坏 bilibili 的 ranking/region URL，重启后色点变红
- [ ] （仅 1 个文件 1 处改动，无类型/接口/Store 变动）
