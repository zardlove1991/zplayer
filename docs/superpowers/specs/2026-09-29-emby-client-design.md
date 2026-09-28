# Emby/Jellyfin 客户端 — 设计文档

日期：2026-09-29
范围：`packages/shared/src/emby`（新增 shared 模块）+ `packages/shared/src/video`（新增 `emby` Site 类型与 adapter）+ desktop 设置页/源管理接线
状态：实施中（用户已授权开发）
前置调研：Emby/Jellyfin 认证与核心端点契约（2026-09-29，官方文档 + 社区实测 curl 形态，见 §1.1）

---

## 1. 背景与目标

市面媒体库播放器（VidHub/SenPlayer/Infuse）的立身之本是 **Emby/Jellyfin 个人媒体服务器客户端**——这是 zplayer 内容源层最大的空白（功能对比结论：第一档首位）。Emby 在国内聚合圈生态庞大（大量「公益服」），zplayer 用户重叠度极高。

目标：给 desktop 新增 Emby/Jellyfin 服务器客户端——添加服务器（URL+账密）→ 浏览媒体库 → 详情/季集 → 直连播放 → 服务端进度回传。**进 Site 体系**（新增 `emby` Site 类型）：白嫖现有 Home/Detail/Player/搜索/收藏/历史全链路（bilibili adapter 先例：非 CMS 源以 Site 类型存在完全可行）。

### 1.1 API 契约（2026-09-29 文档形态；实施期以真实服务器实测校准）

| 能力 | 端点/形态 | 备注 |
|---|---|---|
| 登录 | `POST {base}/Users/AuthenticateByName`，header `X-Emby-Authorization: MediaBrowser Client="zplayer", Device="...", DeviceId="<稳定id>", Version="..."` | **Emby body `{Username, Password}`；Jellyfin body `{Username, Pw}`**——两套字段都发（`Pw`/`Password` 并存）双兼容 |
| 响应 | `{ AccessToken, User: { Id, Name }, ... }` | 后续请求带 `X-Emby-Token: <AccessToken>`（Emby/Jellyfin 通吃） |
| 媒体库 | `GET /Users/{userId}/Views` | → `Items[]`（Name/Id/CollectionType）映射为 adapter 分类 |
| 列表 | `GET /Users/{userId}/Items?ParentId=&SortBy=SortName&SortOrder=Ascending&IncludeItemTypes=Movie,Series&Recursive=true&Fields=ProductionYear,Overview&StartIndex=&Limit=` | → `{ Items[], TotalRecordCount }`；分页 StartIndex/Limit |
| 搜索 | 同上 + `searchTerm=`、`SortBy=SortName` | |
| 详情 | `GET /Users/{userId}/Items/{id}` | Movie：单条；Series：另拉 `GET /Shows/{id}/Seasons` + `GET /Shows/{id}/Episodes?SeasonId=` 组装季/集 |
| 海报 | `{base}/Items/{id}/Images/Primary?maxWidth=400` | vod_pic 直接用（无需 token，公开可读；如 401 加 api_key） |
| 播放 | `POST /Items/{itemId}/PlaybackInfo`（body `{ UserId, AutoOpenLiveStream: true, MaxStreamingBitrate: 1e9 }`）→ `MediaSources[0]` | v1 只做 DirectStream：`{base}/Videos/{itemId}/stream?Static=true&MediaSourceId={msId}&api_key={token}`；`TranscodingUrl` 存在说明需转码 → v1 标注不支持 |
| 进度 | `POST /Sessions/Playing/Progress`（`{ ItemId, PositionTicks(=秒×1e7), PlaySessionId }`）+ `.../Stopped` | M2 |
| 直链兜底 | 部分库可直接 `GET /Videos/{id}/stream?static=true&api_key=` | 实测校准 |

兼容性基座：Jellyfin 是 Emby 的开源 fork，核心端点同构；差异集中在认证 body 字段（§上）与个别参数名。client 层做宽容解析（字段缺失视为空，不 throw）。

## 2. 设计原则

1. **进 Site 体系最大化复用**：`type: 'emby'` 的 Site（`site.url = baseUrl`）+ `EmbyAdapter implements ICmsAdapter`——Home/Detail/Player/搜索/收藏/历史/换源零改动。adapter 的模型映射：getCategories=媒体库 Views、getVideoList=Items 分页、getVideoDetail=Item(+Seasons/Episodes 组装季集)、getPlayUrl=PlaybackInfo+stream 直链
2. **凭据与 Site 分离**：服务器凭据（accessToken/userId/deviceId）存独立 `emby` store（**仅存本机、不进 useSync**——凭据不同步是隐私红线，同 torrent-search 先例，测试加防回归断言）；`site.ext = { serverId }` 引用。理由：token 会过期/重登，塞 site 里会污染 WebDAV 同步 LWW
3. **DirectStream 优先**：v1 不做转码（DeviceProfile 交白卷），需转码的媒体明确报错而非黑屏
4. **双兼容**：Emby 优先（国内生态大），Jellyfin 差异点（auth body）双发兼容；实测校准后收紧
5. **仓库零内置服务器**：服务器由用户添加（URL+账密），延续全局基调

## 3. 数据模型

```ts
// packages/shared/src/emby/types.ts
export interface EmbyServer {
  id: string                  // crypto.randomUUID()
  name: string                // 用户可读（默认取 /System/Info/Public 的 ServerName）
  baseUrl: string             // https://emby.example.com:8096（去尾 /，无 /emby 后缀——client 自动兼容两种部署路径）
  username: string
  accessToken?: string        // 登录后回填；过期由 401 处理器清空提示重登
  userId?: string
  deviceId: string            // 稳定设备 id（持久化一次，Auth 头必需）
  serverType: 'auto' | 'emby' | 'jellyfin'  // auto=登录时探测（响应含 ServerId 判 emby / Policy 判 jellyfin），仅影响 auth body 差异
  lastSyncAt?: number
}
```

Site 形态：`{ id: 'emby_<serverId>', name, url: baseUrl, type: 'emby', enabled: true, ext: { serverId } }`——adapter 构造时从 emby store 读完整凭据。

## 4. 架构

```
┌────────────────────────────────────────────────────────────┐
│ desktop：设置页「Emby」分区（服务器 CRUD/登录测试）+ 源管理     │
│   「添加 Emby 服务器」入口（自动生成 emby Site）                │
└──────────────┬─────────────────────────────────────────────┘
               │ useEmbyServers()（shared）
               ▼
┌────────────────────────────────────────────────────────────┐
│ packages/shared/src/emby/（照 pan 四件套）                    │
│   types.ts / client.ts（auth+Views+Items+PlaybackInfo）/     │
│   stores/emby.ts（servers[]，persist，不进 useSync）/         │
│   composables/useEmbyServers.ts                              │
└──────────────┬─────────────────────────────────────────────┘
               │ EmbyAdapter implements ICmsAdapter（video/adapters/emby.ts）
               ▼
   factory.ts 注册 `type: 'emby'` → Home/Detail/Player/搜索/收藏/历史全复用
```

## 5. 里程碑

1. **M1（已实施，2026-09-29）**：shared emby 模块（types/client/store/composable）+ `emby` Site 类型 + EmbyAdapter（Views/Items/Detail(+季集)/PlaybackInfo 直连播放）+ desktop 设置页服务器管理 + 源管理接线。验收：单测 17/17 + 双端 typecheck；**契约待用户真实服务器实测校准**
2. **M2（已实施，2026-09-29）**：服务端进度回传——`emby/progress.ts` 回报会话（Playing 起播 / Progress 10s 节流 / Stopped 结束清会话，换集自动补旧会话 Stopped）；adapter `getPlayUrl` 起会话 + **PlaybackInfo 带 DeviceProfile**（Electron video 支持面白名单，让服务器对真不支持的媒体返回 TranscodingUrl——审查修正：交白卷时服务器对一切报 direct-play-ok，转码守卫永不触发）；Player `saveProgress`/`onUnmounted` 接线（按 site.type==='emby' 判定）。已看标记列表侧随 M1（`last` 字段）。继续观看位（IsResumable 聚合）归 M3（与第四档 Home 继续观看位合并设计）
3. **M3（待做）**：继续观看位（与 Home continue watching 合并）、Jellyfin 实测差异校准、转码会话基础

## 6. 风险与边界

- **契约未经真实服务器验证**：文档形态可信但字段细节（如 Views 返回结构、DirectStream 参数）需实测校准——spec §1.1 标注项在 M1 验收时逐条 curl 落档
- **token 过期**：401 → 清 accessToken、提示重登（不做自动重登，密码不落盘）
- **转码需求媒体**：DirectStream 失败（TranscodingUrl 出现）→ 明确报错「该媒体需转码，暂不支持」；v2 再评估
- **多设备**：凭据不同步（隐私红线）；site.url(=baseUrl) 同步但另一台设备需自配服务器——M2 后评估「配置二维码带服务器（不含密码）」
