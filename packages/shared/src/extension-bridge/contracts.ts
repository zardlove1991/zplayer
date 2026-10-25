// 扩展 ↔ 桌面源桥的契约常量（单一事实源）：插件探测侧（desktop-sync.ts）与桌面服务侧
// （electron/extension-bridge-service.js）共用；深链动作字面量供 overlay 拼接端与桌面
// handleDeepLink 解析端共用。纯常量零依赖——改动即两端编译期同时可见，禁止手抄副本。
// 端口窗账本：pan 28888-28909 / drpy 28910-28929 / local-media 29010-29029 /
// webdav 29030-29049 / share 29050-29069 / 本契约 29070-29089。

/** 源桥 localhost 端口窗起点（含） */
export const BRIDGE_PORT_BASE = 29070
/** 源桥端口窗大小：29070-29089 */
export const BRIDGE_PORT_SPAN = 20
/** /health 与 /api/sites 的服务身份标识（插件探测认别面，防误认窗口内其它服务） */
export const BRIDGE_SERVICE_ID = 'zplayer-ext-bridge'

/** 深链协议 scheme（zplayer://） */
export const DEEP_LINK_SCHEME = 'zplayer'
/** 深链动作字面量（hostname 位）：插件拼接端与桌面 handleDeepLink 解析端共用 */
export const DEEP_LINK_ACTIONS = {
  /** 播放指定流地址：zplayer://play?url=xxx&name=xxx（url 限 http/https） */
  play: 'play',
  /** 关键字搜索：zplayer://search?q=xxx */
  search: 'search',
  /** 打开详情：zplayer://open?id=xxx */
  open: 'open',
} as const
