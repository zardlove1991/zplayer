# drpy 本地引擎执行器 — 设计文档

日期：2026-09-27
范围：`apps/desktop/electron/drpy-engine.js`（新增主进程/工具进程服务）+ `packages/shared/src/video` 映射放开
状态：待评审
前置事实：2026-09-27 实测（见 tvbox-config-import spec §11 v1.1 修正）——TVBox drpy 源是客户端引擎模式，zplayer 尚无任何可用的 drpy 执行路径（t4-drpys 服务器模式适配器 + 静态 tvbox-server 均无法出数据）

---

## 1. 背景与目标

TVBox 生态里最大的一类源（qist/tvbox 配置中 223/298）是 **drpy 客户端引擎源**：配置里 `api` 指向 drpy2 引擎（`drpy*.min.js`），`ext` 指向源脚本。TVBox App 下载引擎和脚本，在 App 内的 JS 沙箱里执行脚本抓取数据。zplayer 目前的 `t4-drpys` 适配器只支持「服务器模式」（drpy-node 类部署，向 `{api}?extend=脚本` 发 mac-JSON 请求），因此 TVBox 导入的 drpy 源全部无法出数据（v1.1 已改为诚实跳过）。

本次目标：在 Electron 主进程侧实现 **drpy 本地引擎执行器 + 本地 HTTP 网关**，把「客户端引擎」能力补齐：

- 网关对外说 **mac-JSON 协议**（与 `T4DrpysAdapter` 现有请求形态完全一致）→ **adapter 零改动**
- drpy 源的 `site.url` 指向本地网关、`ext` 保留远程脚本 URL → tvbox 导入映射直接放开
- `local-tvbox.ts`（本地脚本目录扫描）随之复活——它一直是同一套缺失能力

## 2. 调研结论（2026-09-27 实测）

1. **引擎形态**：qist 的 `lib/drpy2.min.js` 与 hjdhnx/drpy-webpack 的 `src/drpy2.min.js` 都是 **ES Module**（版本 3.9.52beta3 20250801），`import { cheerio, 模板 } from "./drpy-core-lite.min.js"`（**相对依赖**，引擎必须与其依赖文件同目录），default 导出：`runMain, getRule, init, home, homeVod, category, detail, play, search, proxy, sniffer, isVideo, fixAdM3u8Ai, DRPY`
2. **脚本形态**：源脚本定义 `var rule = { title, host, homeUrl, url: '/fyclassfyfilter-(fypage-1).html', filter, filter_url, ... }` 规则对象（+可选自定义函数），引擎负责把 rule 渲染成分类/列表/详情
3. **引擎提供的运行时**（脚本依赖的全局面）：`req`（带 header/cookie/编码的 HTTP）、`pdfh/pdfa/pd`（cheerio 规则解析）、`crypto` 系列、`gbk` 编码、`setResult/setError`、`local` 等——**注入面以 drpy2.min.js 源码 diff 为准，实施期第一步跑通磁力熊（cilixiong.js）的 home**
4. **服务器模式适配器已就位**：`T4DrpysAdapter` 发 `?extend=<脚本URL>&filter=true`（分类）、`ac=videolist&t&pg`（列表）、`ac=detail&ids`（详情）、`wd`（搜索）、`flag&play`（播放）——网关按此协议对齐即可

## 3. 设计原则

1. **网关翻译，adapter 零改动**：本地 HTTP 服务把 mac-JSON 请求翻译成引擎调用；`t4-drpys` 适配器、tvbox 映射器、换源/历史/收藏全链路无感知
2. **进程隔离**：脚本 = 任意第三方代码。引擎+脚本跑在 `utilityProcess`（独立进程）里，超时可 kill、崩溃不拖垮主窗口；网关 HTTP 服务留在主进程（照抄 `pan-service.js` 生命周期：按需拉起、127.0.0.1 端口窗口、孤儿收养）
3. **引擎缓存、脚本随用随拉**：引擎（+drpy-core-lite.min.js）下载到 `userData/drpy-engine/` 一次缓存（保持相对目录结构，ESM 相对导入才能工作）；脚本按 `extend` URL 每次拉取（TVBox 生态脚本更新频繁），按 URL md5 做进程内缓存
4. **不引入 jar/pyramid**：本期只做 drpy JS 引擎；pyramid（py）与 jar（csp_）维持跳过

## 4. 架构

```
┌────────────────────────────────────────────────────────────────┐
│ 渲染层 T4DrpysAdapter（零改动）                                   │
│   GET http://127.0.0.1:<port>/drpy?extend=<脚本URL>&ac=videolist…│
└──────────────┬─────────────────────────────────────────────────┘
               │
┌──────────────▼─────────────────────────────────────────────────┐
│ 主进程 drpy-gateway（http 服务，照 pan-service 生命周期）           │
│   • 引擎/脚本缓存管理（userData/drpy-engine/ + md5 索引）          │
│   • 每个脚本 → 一个 drpy 沙箱会话（utilityProcess 池，LRU 上限）    │
└──────────────┬─────────────────────────────────────────────────┘
               │ IPC/stdio（请求-响应，带超时）
┌──────────────▼─────────────────────────────────────────────────┐
│ utilityProcess：drpy 引擎沙箱                                    │
│   import(engine dir)/vm 隔离 rule 脚本 → 注入 req/pdfh/pdfa/…     │
│   调用 home/homeVod/category/detail/search/play → mac-JSON 回填   │
└────────────────────────────────────────────────────────────────┘
```

## 5. 接口映射（网关 → 引擎）

| mac-JSON 请求（T4DrpysAdapter 现有形态） | 引擎调用 |
|---|---|
| `?extend=U&filter=true`（无 ac） | `init(rule)` + `home()` → `{ class: [...], filters }` |
| `ac=videolist&t=<tid>&pg=<n>&extend=U` | `category(tid, pg, filters)` → `{ list, page, pagecount, total }` |
| `ac=detail&ids=<id>&extend=U` | `detail(id)` → `{ list: [vod] }`（vod_play_from/url 拆分由 adapter 现有 `parsePlayInfo` 吃） |
| `wd=<关键词>&pg=<n>&extend=U` | `search(wd, quick)` → 同列表形态 |
| `flag=<playFlag>&play=<url>&extend=U` | `play(flag, id, flags)` → `{ url, header }` |
| 首页推荐（t4-drpys 未用，预留） | `homeVod()` |

`extend` 即源脚本 URL：网关拉取脚本 → md5 索引 → 命中沙箱复用 / 未命中新建。响应里补 `code:1/msg:"数据列表"` 信封以对齐 adapter 的 `resp.class/resp.list` 读取。

## 6. 沙箱与安全边界

- 源脚本是从 TVBox 生态拉取的**任意第三方代码**——信任模型等同「用户自己安装的软件」，不做反恶意沙箱（做不到），但必须：**utilityProcess 隔离**（崩溃/死循环不影响主窗口）、单请求超时（默认 15s，超时 kill 会话进程）、会话数上限（LRU，如 8 个脚本进程）
- utilityProcess 内**不开 nodeIntegration 给脚本本身**：引擎在进程内 import，脚本经 `vm.runInNewContext` 执行，只暴露引擎运行时白名单（req/pdfh/pdfa/pd/crypto/gbk/setResult/local…），不暴露 process/fs/network 原生对象
- 网关仅监听 127.0.0.1 + 路径白名单（照 `tvbox-server.js` 的回环防护惯例）

## 7. 风险与边界

- **引擎相对依赖链**：`import "./drpy-core-lite.min.js"` 要求引擎文件落盘目录保形；实施 M1 先验证 ESM 动态 import 引擎 + cheerio 可用
- **脚本依赖面广**：gbk/编码、cookie 维持、特定 UA/Referer、部分源需要网盘授权（quark/UC cookie）——M1 只承诺「磁力熊」级简单源全通，授权型源标注「需登录」后续分期
- **部分源已死/需特殊网络**：引擎通了也会有一批源无数据（TVBox 生态常态），UI 明细标注即可，不做自动验活（site-probe 已有）
- **Windows 路径/编码**：脚本落盘文件名做 sanitize + md5 前缀防撞

## 8. 里程碑

1. **M1（验证 hardest）**：主进程拉起网关 + utilityProcess 加载引擎（落盘缓存）→ 磁力熊 `home/category` 经网关返回 mac-JSON，`T4DrpysAdapter` 直连跑通
2. **M2**：`detail/search/play` 全链路 + 真实播放（含 `play` 返回 header 透传）；会话池 + 超时 kill
3. **M3（收口）**：tvbox 映射放开 drpy 分支（`site.url = 本地网关`，`ext = 脚本 URL`）+ `local-tvbox.ts` 复活 + 设置页文案更新 + smoke 脚本扩展（`tvbox-smoke.mts --drpy` 实测脚本可用性）
4. 验收：jsm.json 重新同步后，抽样 10 个 drpy 源中 ≥6 个能出分类与列表（TVBox 生态死源常态下即算达标），磁力熊/豆瓣级热门源可搜索可播

## 9. 实施期必验契约（AGENTS 惯例）

- 引擎 ESM 动态 import 的真实行为（相对 import 解析、cheerio 是否 bundle 内置）
- `runMain` 与逐函数调用的关系（优先逐函数；`runMain` 若是完整 HTTP dispatcher 则直接复用）
- 脚本 rule 的执行入口签名（init 的 extend 参数形态、category 的 filter 传参）
- play 返回的 `{ url, header }` 与 adapter `parsePlayUrl` 的对齐（含 `resp.url` 数组形态）
