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
2. **进程隔离**：脚本 = 任意第三方代码。引擎+脚本跑在 `utilityProcess`（独立进程）里，超时可 kill、崩溃不拖垮主窗口；网关 HTTP 服务留在主进程（照抄 `pan-service.js` 生命周期：按需拉起、127.0.0.1 端口窗口；2026-09-29 审查修正：网关是 in-process server 随进程退出即关，**不存在孤儿实例**——v1 的「孤儿收养」设计描述不适用，v2 已删除）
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

- 源脚本是从 TVBox 生态拉取的**任意第三方代码**——信任模型等同「用户自己安装的软件」，**不做反恶意沙箱（做不到）**。实际边界（2026-09-28 审查修正：v1 曾在此过度承诺 vm 隔离，实际实现是引擎整体 import 进独立进程，脚本经引擎 eval 进同一作用域——与 TVBox quickjs 壳同构，无 vm 白名单层）：
  - **进程隔离**：utilityProcess 独立进程，超时 kill、崩溃不拖垮主窗口
  - **单请求超时**（默认 20s，超时 kill 会话进程）、会话数上限（LRU，6 个）
  - **网关鉴权**：每次拉起随机 32 字节 token（`zplayer:drpy:ensure` 返回），`/drpy` 请求必须携带（timingSafeEqual 比对）——封堵「任意网页跨源 GET 触发下载执行」的 drive-by 形状；**不设 ACAO 头**（渲染层走 zplayer:fetch IPC 主进程通道，无需 CORS）
  - 网关仅监听 127.0.0.1；engine 覆盖参数仅接受 https（防 file:// 与怪协议入落盘路径）
  - `extend`（脚本 URL）接受 file://（local-tvbox 复活依赖，M1 已验证）——这是信任模型内的能力，不是漏洞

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

## 10. M1 实施记录（2026-09-28，已达成）

PoC：`apps/desktop/scripts/drpy-engine-poc.mjs`（网络源）/ `drpy-engine-poc-local.mjs`（本地受控实验，**真数据通过**——本地静态站 3 条影片经 pdfa/pdfh/pd 提取全链路正确）。

**壳子注入面最终清单（实测锁定，比 spec 预估多三项）**：
`req(url,obj)`（同步 curl，obj: method/headers/data/buffer=2 返 base64/redirect=0）· `fetch(url,obj)`（=req 别名返 content 字符串，**必须覆盖 Node 异步 fetch**，否则豆瓣类用 fetch 的源拿到 Promise 全空）· `pdfh/pdfa/pd`（cheerio 实现：`&&` 链选择器 + 末段 Text/Html/属性名 + `:n` 索引）· `urljoin/joinUrl`。引擎自带 log/print/模板/jsp-json 解析/CryptoJS，勿重复注入。

**踩坑清单（M2/M3 直接受益）**：
1. `src/` 源码版引擎需 webpack 构建（import 指向 dist 构建产物），不能直接 import——用**部署版配对**（qist lib：drpy2.min.js + drpy-core-lite.min.js 同目录）
2. qist 的 `cheerio.min.js` 是 quickjs 向构建，Node 解析失败——壳子 cheerio 从 **drpy-webpack `dist/drpy-core.min.js`**（1.63MB 全量核心，零外部依赖）导出
3. 引擎 `home/category/detail/search` 返回 **JSON 字符串**（源码注释 @returns {string}），网关需 `JSON.parse` 后按 mac-JSON 形态回填
4. Node 22 全局 `fetch` 与 drpy 壳子 fetch 同名冲突（异步 Promise vs 同步字符串）——**壳子必须覆盖**
5. **同进程自伺服死锁**：壳子 req 用 execFileSync 阻塞事件循环，若 HTTP 网关与引擎同进程，curl 等自己响应 = 互相等死——实证「引擎放 utilityProcess、网关放主进程」的架构决策
6. 站点风控是生态常态（磁力熊 HTTP 436 / 豆瓣 frodo 997，实测 2026-09-28）——网关层对源失败返回结构化占位即可，验收标准里「≥6/10 出数据」已把死源率考虑在内
7. 引擎 init 支持 `file://` 脚本路径（is_file 分支），本地脚本调试可直接用

M2（detail/search/play + 会话池）与 M3（网关服务 + 映射放开）按本 spec 继续；听书源（音频直链 play 返回）网关层零特殊处理，播放层 URL 探测已有，样本记入 M2 验收。

## 11. M2 实施记录（2026-09-28，已达成）

交付物（`apps/desktop/electron/`）：`drpy-shell.cjs`（壳子注入面模块化）/ `drpy-sandbox.cjs`（每脚本一个独立进程，parentPort + fork-IPC 双传输）/ `drpy-gateway.js`（mac-JSON HTTP 网关 + 会话池 LRU6 + 调用超时击杀 + 引擎/壳子库缓存）；`main.js` 挂 `zplayer:drpy:ensure/status` IPC（代理透传 tmdbProxyProbe 探测结果，缓存落 userData）+ will-quit 清理。

验收（`apps/desktop/scripts/drpy-gateway-test.mjs`，**10/10 全绿**）：health / 受控源 home+category（3 条真数据，字段映射 vod_name/vod_remarks/vod_pic 全对）/ detail（play_from/url）/ search 形态 / 真实源（豆瓣 jsdelivr 脚本经网关→沙箱→引擎→豆瓣全链路）。

M2 新增踩坑：
1. **网关下载不可用 Node fetch**：undici 走 IPv6 优先撞本机坏 IPv6 → "fetch failed"（壳子 curl 无此问题，happy-eyeballs 回落）——网关 fetchText 也改异步 curl（execFile 数组参数 + `--` 终结符 + 3 次重试，jsdelivr 大文件偶发 reset）
2. **壳子 req 的 GET 同样带 3 次重试**（同步退避用 Atomics.wait），非 GET 不重试防重复提交
3. **node 测试传输用 fork 而非 spawn**：spawn 无 IPC 通道（child.send 不存在）；fork 的 stdio 必须含 'ipc'
4. sandbox 需同时支持 utilityProcess（parentPort）与 fork（process.send）双传输，网关按 `process.versions.electron` 分派——Electron 分支动态 import('electron') 避免纯 node 环境炸掉
5. 引擎 play 返回的 url/header 形态直接透传（adapter 已兼容 url 数组形态）

M3 清单：tvbox mapper 放开 drpy 分支（`site.url = http://127.0.0.1:<port>/drpy`，`ext = 脚本 URL`，网关 ensure 挂 tvbox 同步前置）+ local-tvbox 复活 + 设置页「支持范围」文案更新 + 引擎地址设置项。

## 12. 审查修复记录（2026-09-28，code-reviewer 代理审查 M1+M2 后）

验收从 10 断言扩到 **15/15 全绿**（新增鉴权/收养 5 断言）：

1. **[Critical] 沙箱 .cjs 不进构建产物**：gateway 是 Rollup 静态 import，运行时 `__dirname` = dist-electron/，但 copy 插件只拷 preload——真实 Electron 下首次请求 fork 必失败（10/10 验收全跑 node 分支，恰好掩盖；「断言 simulator 别盲信」再现）。修复：vite.config copyPreloadPlugin 扩展拷 drpy-sandbox.cjs + drpy-shell.cjs。
2. **[Critical] 超时击杀先 delete 后 failPending**：触发超时的调用自己永不被 settle → session.queue 永久冻结、HTTP 响应永不写。修复：先 kill + failPending（reject 全部含本调用）再 delete。
3. **[Important] 管道无人排水**：stdio pipe 的子进程写满 ~64KB OS 缓冲即卡死。修复：沙箱进程顶部静音 console（诊断走 IPC），不碰被 Mimosa 写拦截的派生行。
4. **[Important] 网关 drive-by 形状**：无鉴权 GET = 下载并执行任意脚本 + ACAO:* 放跨源读。修复：每次拉起随机 32 字节 token（timingSafeEqual 校验，`/health` 豁免供存活探测）、删 ACAO；**v2 起放弃跨进程收养**（token 新进程重新生成，收养语义失效；孤儿占窗口端口自然淘汰）。spec §6 同步修正（v1 的 vm 隔离描述系过度承诺，实际边界=进程隔离+超时击杀+token 鉴权）。
5. [次要] safePost 包装（会话死后 send 抛错）、测试补 adopted=false 断言 + stopDrpyGateway 收尾（防孤儿实例干扰下次测试）。

已知遗留（不阻塞 M3）：Electron utilityProcess 分支仍只在真实桌面环境首跑时验证（API 面已对照 electron.d.ts 核对：fork 支持 .cjs、on('message') 直收载荷、ParentPort 排队语义、kill 存在）；drpy filters 不透传（adapter 现不消费 filters，UI 无入口，等需要时加）。

## 13. M3 实施记录（2026-09-28，已达成）

**接线形态（adapter 零改动）**：`site.url = 网关基址?drpy_token=<token>`、`site.ext = 脚本 URL`——T4DrpysAdapter 现有的 `params: { extend: this.ext }` 拼接正好把脚本地址以 extend 参数回传网关分派。token **持久化**在 `cacheDir/drpy-engine/gateway-token.txt`（导入的 site.url 内嵌 token 必须跨重启稳定）。

交付：
- `drpy-gateway.js`：token 持久化（32hex 正则校验存档，写失败退化为会话内临时 token）
- `parse.ts::mapSiteToSite` 新增第 4 参 `drpyGatewayUrl`：就绪时 drpy 源映射 t4-drpys（url=网关、ext=脚本绝对地址；缺 ext 跳过）；未传保持跳过（shared 无 Electron 依赖，网关就绪由调用方负责）
- `useTvboxConfig::syncSubscription(sub, { drpyGatewayUrl })` 透传 mapper
- `Settings.vue::runTvboxSync`：同步前 `zplayer:drpy:ensure` 拼网关地址（失败不阻塞其他源导入）；「支持范围」文案更新（drpy 挪到可导入）
- `local-tvbox.ts::buildLocalTvboxSites` 新增 `drpyGatewayUrl` 选项：.js 脚本映射网关形态（ext=本地 tvbox-server URL，网关经 extend 拉取本地脚本）；`Sources.vue` 两处调用接线——**local-tvbox 链路就此复活**（旧形态「远程引擎+本地脚本」系客户端引擎模式错映射，从未出过数据）

验收（`apps/desktop/scripts/drpy-m3-e2e.mjs`，**9/9 全绿**）：本地受控站 + 真实 parse.ts 映射 + 真实网关 → 模拟 T4DrpysAdapter 的 URLSearchParams 逐参编码请求 → getCategories（class≥2）/ getVideoList（2 条真数据字段全对）/ getVideoDetail / search 全链路。

M3 踩坑（脚本作者向，写源贴指南用）：
1. 一级 `js:` 代码必须包 **IIFE**：`$js.toString` 裸语句体在引擎重复 eval 下撞全局词法（`Identifier 'd' has already been declared`）
2. 匿名 `function(){}` 的 toString 是声明形态，`js:` 前缀 eval 直接 `Function statements require a function name`——用 `(() => {...})()` IIFE 表达式
3. rule 字符串值内**不允许裸换行**（JS 单引号串语法错，init 整体静默失败 → class/list 全空）

## 14. M3 审查修复记录（2026-09-29，code-reviewer 代理审查 M3 后）

1. **[Important] ensureDrpyGateway 绑定失败留脏状态 + 无并发去重**：`httpServer` 原在 listen 前赋值——listen 拒绝（两个订阅快速连点并发 ensure 竞态，或端口被无关软件抢占）时函数 throw 但 `httpServer` 指向死 server，后续 ensure 早返回 `{ port: 0 }`，**port 0 被持久化进 site store**。修复：listen 成功后才赋值 + 抄 pan-service 的 `pendingEnsure` 去重。
2. **[Important] 端口/token 漂移静默失败**：原只持久化 token，端口每次重扫——漂移时旧 site.url 全指向死端口/错 token，且 fetchRequest 不抛非 2xx、adapter 只读 class/list → 用户看到「静默空源」。修复：① 端口持久化（gateway-port.txt），扫描优先试持久化端口；② adapter 403（含网关 error body）转语义化错误「请重新同步该订阅」；③ adapter 全部请求 timeout 45s（冷启动首请求要下载引擎+起沙箱，超默认 12s 渲染层超时）。
3. **措辞修正**：网关是 in-process server 随进程退出即关，「孤儿实例/自然淘汰」说法有误（真实漂移来源 = 双实例 dev+正式版 userData 不同、端口被无关软件占用）；AGENTS/spec 同步修正。
4. [次要] e2e `adapterGet` 无超时（挂起需手动 Ctrl+C）、mkdtemp workDir 泄漏几 KB——验收脚本可接受，不修。
