# zplayer 浏览器接管插件 — 设计文档

日期：2026-10-13
范围：`apps/extension/`（新增 app）+ 复用 `@zplayer/shared`（video adapter 层 / useSourceSwitch / normalizeTitle / tvbox）+ `@zplayer/m3u8-strip`；桌面端零改动（深链现成）
状态：设计定稿（grill-me 11 题拷问全过，未开工）
前置调研：skill 生态筛选（googlechrome 官方 chrome-extensions skill 已装）、桌面深链链路探源（见 §7）

---

## 1. 背景与产品定义

zplayer 到目前所有内容入口都在 app 内部（CMS 采集源、手动加源、TVBox 订阅导入）。浏览器插件补的是**内容发现的入口**：用户在浏览器里逛到的任何剧集页，都能被 zplayer 的能力接管。

**产品定义（用户原话定调）**：

> 接管当前的网站——用户即使不安装桌面端也能接管网站，比如要 VIP 的现在不要了；如果安装了桌面端，功能就越强大。

两层叙事：

- **第一层（只装插件，独立可用）**：任意网站剧集页**原地接管**站内播放器——识别出《剧名》第N集 → 从聚合源跨源搜同名内容 → 用插件自己的覆盖层播放器在原播放器位置开播。VIP 站（爱优腾芒）的付费墙场景是招牌：播的是聚合源的流，**天然绕开 DRM**（不碰官方加密流）。m3u8 广告过滤（m3u8-strip）、倍速、换源全部内嵌。
- **第二层（装了桌面端，自动变强）**：MVP 只兑现一个——覆盖层播放器的「用桌面端打开」按钮走 `zplayer://play` 深链（全链路已存在，§7）。源配置同步等放大能力放二批。

**插件是独立产品，不是桌面端的遥控器。**

### 1.1 硬约束：不做 Chrome Web Store 上架

VIP 付费墙绕过与商店政策互斥（明确禁止 bypass 付费内容）。分发走**开发者模式加载 unpacked / 自有渠道**。这与 zplayer 本体「公开仓库无预置源」定位一致；副作用是 host_permissions 无审核顾虑，不必为权限最小化妥协功能。

## 2. 设计原则

1. **第一层独立可用**：任何核心体验不依赖桌面端在线；桌面联动全是锦上添花。
2. **复用 shared，不重写**：adapter 层无框架依赖（`createAdapter(site)` 吃纯 Site 对象，不碰 Pinia）——插件 SW `import '@zplayer/shared/video'` + `setPlatformHttp` 注入 fetch 实现 + `chrome.storage` 存 `Site[]`，引擎原样转。识别（normalizeTitle）、选源（useSourceSwitch）、源导入（tvbox 模块）同理由。
3. **无预置源**：插件开箱源列表为空，用户手动加 / TVBox 订阅导入（延续本体政策红线）。
4. **不做对抗军备**：浮条/覆盖层是注入 UI，站点改版即失效属预期——规则跟着更新，不做反反注入。
5. **静默失败要可观察**：识别失败不显示入口（如实没有）；选源全自动但换源按钮常驻（候选带分数）；彻底无源时面板如实列搜索结果并提示加源。
6. **砍损线清晰**：三批按风险递进，前一批不通过后一批不动工。

## 3. 关键决策记录（grill-me 定稿）

| # | 分叉 | 决定 | 备选与否决理由 |
|---|---|---|---|
| 1 | 产品框 | 纯接管播放（MVP）；下载/移动端出界 | 下载要桌面端新入口；mobile 无接收端 |
| 2 | VIP 免费路径 | **B：复用聚合源跨源搜同名** | A 解析接口整包砍出 MVP（生态形态杂、维护重、最灰）；C 站点 mobile 接口否决（逐站脆弱） |
| 3 | 源获取 | MVP=手动表单 + TVBox 订阅导入；桌面同步二批 | tvbox parse 是纯函数零成本复用 |
| 4 | 识别范围 | 四大 VIP 站内置规则 + 通用标题启发式兜底 | 通用兜底把可接管面从 4 站放大到全网剧集页，成本≈0 |
| 5 | 接管形态 | 自动浮条 + shadow DOM 覆盖层原地接管；popup 第二入口；浮条可关 | 新标签页播放否决（丢了"接管"叙事） |
| 6 | 选源自动化 | 全自动选优（含降级链）+ 换源按钮常驻 | 纯手选丢爽感；纯自动无自救（国语/台配/枪版区分度） |
| 7 | 解析接口归属 | 完全出 MVP（连设置框不留） | 二批看真实反馈再定形态，可能永远不需要 |
| 8 | 工程放置 | `apps/extension/` + Vite 6 + CRXJS | 独立仓库丢 workspace 直编；裸 Vite 手配四上下文负担大 |
| 9 | 桌面联动 MVP | 覆盖层「用桌面端打开」按钮（深链） | 零成本兑现双层叙事；不做安装检测，如实降级 |
| 10 | 验证 | 单测锁纯函数 + 手动验收矩阵；不上 Playwright | 站点改版即红 + VIP 登录态难自动化 |
| 11 | 批次 | 三批按风险递进（数据层→注入面→粘合层） | 见 §9 |

## 4. 架构总览

四种扩展上下文，职责单一：

```
┌─ options 页 ──────────── 源管理：手动表单 + TVBox 订阅导入（Site[] → chrome.storage）
┌─ popup ───────────────── 手动搜索/接管第二入口（与浮条等价的触发器）
┌─ content script ──────── 识别（URL/标题规则）+ 浮条 UI + shadow DOM 覆盖层播放器
└─ service worker ──────── 聚合搜索/选源/adapter 执行（setPlatformHttp 注入 fetch）+ 消息路由
```

数据流：

```
content script 识别 {title, episode, siteHint}
  → SW：全源并发 searchAlternatives（复用 useSourceSwitch 的候选与打分逻辑）
  → scoreVideoMatch 选优 → 降级链逐个试 getVideoDetail/getPlayUrl
  → 命中 {sourceUrl(m3u8), episodeList, currentIndex}
  → content script：覆盖层播放器开播（hls.js + stripM3u8Ads 内嵌）
```

**为什么搜索跑在 SW**：popup/content script 生命周期短，长搜索会被关闭中断；SW 有 host_permissions 无 CORS；adapter 层本来就是 HTTP 抽象注入的，SW 是它天然的第三个宿主（前两个：mobile UniHttpClient / desktop FetchHttpClient）。

## 5. 模块设计

### 5.1 源管理（批1）

- **存储**：`chrome.storage.local` 存 `Site[]`（结构与 shared 的 Site 一致：id/name/url/type/ext/enabled）。不用 Pinia——插件侧无 Vue app，直接 JSON 读写 + 内存缓存。
- **手动表单**：名称 + CMS API 地址 + 类型下拉（t0/t1/t3-alist/t3-appys-v2/t4-catvod/t4-drpyjs0/t4-drpys/bilibili/emby）。加源时可探测（拉一次分类做健康检查，复用 shared 的源健康探测）。
- **TVBox 订阅导入**：粘订阅 URL → 复用 `@zplayer/shared/tvbox` 的 parse 映射器（纯函数）→ 点播源落 `Site[]`。**注意**：桌面端 drpy 网关（type 3 drpy 源翻译）是 Electron 本地进程，插件里没有——`drpyGatewayUrl` 传 undefined，该类源跳过并标注原因（与桌面端「网关未就绪时跳过」同策略）。lives 直播源不进 MVP。
- **无预置**：首次打开 options 显示引导（如何获取 TVBox 订阅 / CMS API 格式说明），不带任何内置源。

### 5.2 识别层（批2）

输入：`location.href` + `document.title`（+ 四站补充 DOM 选择器，标题拿不全时用）。

- **四站内置规则**（爱奇艺/腾讯视频/优酷/芒果TV）：URL pattern（剧集页路由结构）+ 标题格式（"剧名第N集-站点名"）提取 `{title, episode}`。规则表数据驱动（数组可维护），不写死 if-else 链。
- **通用启发式兜底**（任何站）：`document.title` → `normalizeTitle`（shared，中文噪声词无边界剥离）→「剧名 + 第N集/第N话/更新至N集」模式匹配。匹配出 `{title, episode?}` 即显示接管入口；识别失败不显示，不硬猜。
- 识别结果带 `confidence`（内置规则=high，启发式=medium），仅用于浮条文案（"已识别《X》第N集" vs "疑似《X》，试试接管"），不改变链路。

### 5.3 接管层（批2）

- **浮条**：识别成功后在视口顶部（或播放器附近）弹小浮条——"zplayer 可接管 ·《XXX》第N集"。默认开，options 可关。点击 = 触发接管。
- **覆盖层播放器**：点击接管后，定位站内 `<video>` 或最大播放器容器 → 记录其位置尺寸 → 在其正上方插入 shadow DOM 容器（`position: absolute` + 同尺寸，resize 跟随）→ 原播放器 `pause()` 并视觉隐藏（不 remove，防站点 JS 异常）。shadow DOM 内：`<video>` + hls.js + **m3u8-strip 内嵌**（`import { stripM3u8Ads } from '@zplayer/m3u8-strip'`，custom loader 同 desktop ad-strip-loader 思路）+ 轻量控制条（播放/暂停/进度/音量/倍速/换源/桌面接力/关闭）。关闭 = 移除覆盖层、恢复原播放器。
- **hls.js 加载**：打进 content script bundle（isolated world 不受站点 CSP 限制），不走 CDN。
- **Referer/UA 坑位**：部分 CMS 源防盗链校验 Referer/UA。扩展侧请求头控制用 `declarativeNetRequest` 动态规则（接管会话期间按需注册，session rules，结束移除）——不是 Electron 的 session 层，别照抄 desktop。批2 实测哪个源需要再补，先留接口。

### 5.4 选源层（批3）

- **只复用纯函数 `scoreVideoMatch`**（shared，标题/集数/季标记打分，无 Pinia 依赖）。**注意 `useSourceSwitch().searchAlternatives` 是 Pinia 耦合的**（内部 `useSource()`/`useFilm()` 走 site store），插件不能直接调——跨源并发编排在插件侧薄重写（~30 行），语义照抄 `useFilm().crossSourceSearch`：每源 20 条、整体 8s 超时、capabilities.search 门控、单源失败静默空结果，输入源列表来自 chrome.storage。
- **自动选优**：候选按分数排序 → 逐个 `getVideoDetail` 验证集数存在 → `getPlayUrl` 拿流地址 → 首个成功即开播；失败降级下一个（全过程状态在覆盖层加载态里可见："正在从 N 个源寻找…第 2 源"）。集数对齐逻辑（集名精确相等 → 集号指纹 → 下标钳制）同样从 `loadSwitchTarget` 移植（也是 store 耦合，逻辑照搬）。
- **换源按钮**：控制条常驻，点开候选列表（源名 + 匹配分数 + 集数范围），点击切换重播当前集。
- **彻底无源**：面板如实列出已搜源与结果数，提示「源里没有这部内容，试试在设置里加源」。

### 5.5 桌面接力（批3）

覆盖层控制条「用桌面端打开」按钮 → `location.href = 'zplayer://play?url=' + encodeURIComponent(src) + '&name=' + encodeURIComponent(title)`。不做安装检测：未装时浏览器弹原生「打开 zplayer？」提示，取消即可。

## 6. 工程结构

```
apps/extension/
├─ manifest.config.ts        # CRXJS（manifest 驱动构建）
├─ vite.config.ts            # CRXJS 插件 + workspace 别名
├─ src/
│  ├─ background/           # SW：搜索编排 + adapter 宿主 + 消息路由
│  ├─ content/              # 识别 + 浮条 + 覆盖层播放器（shadow DOM）
│  ├─ popup/                # 搜索/接管第二入口
│  ├─ options/              # 源管理（表单 + TVBox 导入）
│  ├─ shared/               # 插件内公共（chrome.storage Site[] 仓库、消息协议类型）
│  └─ recognition/          # 识别规则表 + 启发式（纯函数，单测主战场）
└─ package.json             # @zplayer/extension，依赖 @zplayer/shared + @zplayer/m3u8-strip（workspace:*）+ @crxjs/vite-plugin + hls.js
```

- **CRXJS v2.4.0**（Vite 3~8 兼容，仓库 desktop/tv 是 Vite 6）：content script/popup/options/SW 全 HMR，manifest 驱动产物。开工时装 `samber/cc-skills@crxjs` skill。
- shared/m3u8-strip 走 `workspace:*` 直编 src，与 desktop/tv 同待遇。
- 加载方式：`chrome://extensions` 开发者模式 → 加载已解压 `apps/extension/dist`。

## 7. 桌面深链事实（已探源，零开发）

| 环节 | 位置 | 现状 |
|---|---|---|
| 协议注册 | `apps/desktop/electron/main.js::registerDeepLink`（约 :1954） | `zplayer://` 已注册（mac open-url / win second-instance 双路径） |
| play 动作 | `main.js::handleDeepLink`（:1925） | `zplayer://play?url=<http(s)>&name=` 解析 + 协议白名单校验（审计 3.2）→ `deep-link:play` 发渲染层 |
| 渲染层消费 | `apps/desktop/src/App.vue`（:299） | 路由 `/player`，`urls=[url]`、`flag='直链'`、name 作标题 |
| 直链直通 | `usePlaybackSource.ts::DIRECT_MEDIA_URL`（:8） | URL 带媒体扩展名（m3u8/mpd/mp4/flv/mkv/webm）绕过 CMS 解析直接播 |

**已知缺口（接力路径的已知边界，如实接受）**：① 带 sign 的 m3u8 URL 不以 `.m3u8` 结尾 → 直通正则漏 → 落进 CMS 解析链失败。批3 如实标注「该源桌面端暂不支持」或后续小批加深链 `direct=1` 强制直通参数。② 深链只传 url+name 不传 Referer → 防盗链源在桌面端可能 403（host-policy 是 Electron session 层，深链进来的 URL 默认无定制头）。

## 8. 验证策略

- **单测（vitest，`apps/extension/src/**/__tests__`）**：识别层为主战场——四站 URL/标题正则样例集、通用启发式（剧名+集数各形态：`第12集`/`更新至36集`/`第2话`/无集数电影）、normalizeTitle 噪声剥离回归、选源适配接缝（Site[] → searchAlternatives 输入映射）。m3u8-strip 本体已有 33 用例不重测，测「内嵌进 custom loader 的接线」。
- **手动验收矩阵（批3 收尾跑一遍）**：
  - 四大 VIP 站各一部在播剧：浮条出现 → 接管 → 自动选优出画面 → 换源 → 接力按钮拉起桌面端
  - 两个通用采集站：启发式识别 → 接管
  - TVBox 订阅导入全链路：粘 URL → 源列表出现 → 搜索可用
  - 浮条开关、覆盖层关闭恢复原播放器
- **交付前 checklist**：过一遍 chrome-extensions skill 的输出清单（图标真实文件、`host_permissions` 明确声明、SW 无全局状态、`return true` 保活消息通道等）。
- 不上 Playwright（决策 #10）。

## 9. 批次计划

| 批次 | 内容 | 验收面 | 风险 |
|---|---|---|---|
| **批1 数据层** | `apps/extension/` 骨架（CRXJS + manifest + 四上下文空壳）+ options 源管理（表单 + TVBox 导入 + 健康探测）+ popup 搜索列表 | popup 搜剧名 → 聚合源结果列表（标题/源/年份）。**零页面注入** | 最低（纯数据链路） |
| **批2 注入面** | 识别层（四站规则 + 启发式）+ 浮条 + shadow DOM 覆盖层播放器（hls.js + m3u8-strip + 基础控制条） | 爱奇艺剧集页：浮条出现 → 点击接管 → 出画面（手动选源临时 UI 即可） | **集中区**：站点注入对抗、定位原播放器、hls.js 在 content script world、Referer/DNR |
| **批3 粘合层** | 自动选优 + 降级链 + 换源按钮 + popup 接管入口 + 桌面接力按钮 + 浮条开关 | §8 手动矩阵全跑 | 低（全是粘合） |

每批独立提交、独立审核；批1 不过批2 不动工。

## 10. 二批展望（不在本 MVP）

- **解析接口路径（A）再评估**：等批3 后真实反馈——哪些 VIP 内容聚合源找不到。形态待定（自定义接口输入框 / 内置接口列表），可能永远不需要。
- **桌面源同步（c）**：桌面端与插件源配置互通（本地 HTTP 端点，照 share-server 模式）。
- **深链增强**：`direct=1` 强制直通参数（补签名 URL 正则漏）、Referer 透传。
- **Playwright 自动化**：接管链路稳定后再评估。
- **移动端接力**：mobile 无接收端，需从零做（深链/剪贴板方案再议）。
