// host-policy.js 的类型声明（该模块被渲染层 src/api/http.ts 以 TS 引入，
// 而 tsconfig 未开 allowJs，需此相邻声明供 vue-tsc 解析；改动 host-policy.js 导出时同步维护）。

export interface HostPolicyEntry {
  /** hostname 匹配正则（needsIpc/needsProxy 行 = 原锚定正则；header 行 = includes 语义子串正则） */
  pattern: RegExp
  needsIpc: boolean
  needsProxy: boolean
  ua: string | null
  referer: string | null
  /** 仅 header 匹配用：对完整 URL 的子串判断（原 buildResourceHeaders 的 url.includes） */
  urlIncludes?: string
  reason: string
}

export declare const HOST_POLICY: HostPolicyEntry[]

/** 渲染层 fetch 是否委托主进程 Node fetch（原 http.ts IPC_HOST_PATTERNS 语义） */
export declare function hostNeedsIpc(hostname: string): boolean

/** 主进程 fetch 是否探测本地代理（原 main.js isProxyOptionalHost 语义） */
export declare function hostNeedsProxy(hostname: string): boolean

/**
 * 缓存下载 / 主进程 fetch 的逐 host 头部匹配（原 buildResourceHeaders if/else 链）。
 * 首条命中即返回该行；无命中返回 null（调用方回退 `${protocol}//${host}/` 兜底 Referer）。
 */
export declare function matchHeaderPolicy(url: string, hostname: string): HostPolicyEntry | null

/**
 * Basic 资源请求头：补默认 UA + 按 host 策略表补 Referer（P4 videoCache 桥：
 * fs-adapter 渲染层注入 Tauri 下载头与 Electron 主进程同权，单一事实源）。
 */
export declare function buildResourceHeaders(url: string, extra?: Record<string, string>): Record<string, string>
