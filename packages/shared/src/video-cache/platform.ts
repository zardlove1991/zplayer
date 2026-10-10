// video-cache 平台注入点 —— 照 core/http.ts setPlatformHttp 先例（C11 commit 1 定形，
// commit 2 扩机制缝：fsIo 全量文件 IO + httpIo（fetchText/headContentType）+ networkIo）。
// 端侧在 renderer 入口模块顶层注册（desktop src/main.js / mobile src/main.ts，与
// setPlatformHttp 同位）——早于任何 store/queue 使用。未注册即抛语义化错误：
// 缓存路径派生是数据兼容红线，宁可不启动也不允许静默落错根目录。
//
// shared 源码零 #ifdef 条件编译：平台差异全部收进端侧 adapter（同 EdgeTransport
// 运行时能力检测先例）。三缝方法清单见设计定稿 C11 节。

import type { EpisodeMeta } from './types'

export interface VideoCacheFsIo {
  /** 缓存根逻辑目录名：desktop 'zplayer-cache' / mobile '_doc/zplayer/下载'（原值，勿改）。 */
  cacheRoot(): string
  /** 磁盘容量（bytes）。探测失败返回 { total: 0, free: 0 }（语义与两端 disk.ts 一致）。 */
  readDiskInfo(): Promise<{ total: number, free: number }>
  /** 确保目录存在（递归创建，幂等）。timeoutMs 仅供 mobile plus.io 超时兜底，desktop 忽略。 */
  ensureDir(path: string, timeoutMs?: number): Promise<void>
  /** 写文本文件（覆盖）。timeoutMs 同上。 */
  writeTextFile(path: string, content: string, timeoutMs?: number): Promise<void>
  /** 读文本文件。不存在返回 null（不抛错）。 */
  readTextFile(path: string): Promise<string | null>
  /**
   * 文件存在性。mobile 实现吸收 cover.ts:184-205 的 quirk 防护：某些 5+ runtime 对
   * 不存在路径不调 failure 而返回最近存在父目录 entry，必须 isFile + name 二次验证。
   */
  fileExists(path: string): Promise<boolean>
  /** 列目录条目名（不递归）。目录不存在返回 []。mobile 吸收 java.io.File.list + seen-tracking。 */
  listDir(path: string): Promise<string[]>
  /** 递归删除目录（幂等：不存在也成功）。mobile 端为 fire-and-forget（立即 resolve）。 */
  removeDirRecursively(path: string): Promise<void>
  /**
   * 下载远程 URL 到指定路径（二进制），返回下载字节数，失败 reject。
   * desktop：主进程 IPC 流式写盘（zplayer-cache:download）——`.part` 断点续传
   * 内建（stat .part → Range 续传；416=part 已完整直接收尾；200-非-206 丢旧 part
   * 防拼接坏文件），keepPart 让**非取消失败**也保留 .part 供下次续传。
   * mobile：吸收 queue.ts:39-107 已真机验证的 uni.downloadFile + 祖父 getDirectory(create:true)
   * + moveTo + getMetadata 模式（quirk-safe），token → task Map 供 cancelDownload 取消。
   * opts.keepPart 仅 desktop 消费：mobile 无追加写语义（uni.downloadFile 整下覆盖），
   * 忽略即整下重试，不假装续传。
   */
  downloadBinary(
    url: string,
    destPath: string,
    timeoutMs?: number,
    token?: string,
    opts?: { keepPart?: boolean },
  ): Promise<number>
  /** 取消一次进行中的下载（按 token 匹配，无则忽略）。 */
  cancelDownload(token: string): Promise<void>
  /**
   * 扫盘收集 _meta.json。desktop：主进程递归遍历透传（zplayer-cache:scan-metas，零改动红线）；
   * mobile：plus.io 两级目录遍历（cacheRoot/<一级>/<二级>/_meta.json，音乐/小说同构复用）。
   * excludeDirs 仅 desktop 消费（video reconcile 排除 music/novel/comic 子树）。
   */
  scanMetas(rootPath: string, excludeDirs?: string[]): Promise<EpisodeMeta[]>
}

/** 文本抓取缝：desktop 走 zplayer:fetch IPC（完整 Chromium 直连）；mobile 走 uni.request。 */
export interface VideoCacheHttpIo {
  /** GET 抓文本，返回 { statusCode, data }。timeoutMs 仅 desktop 消费（IPC 透传）。 */
  fetchText(url: string, timeoutMs?: number): Promise<{ statusCode: number, data: unknown }>
  /** HEAD 探测 Content-Type。失败返回 undefined（不抛错）。 */
  headContentType(url: string): Promise<string | undefined>
}

/** 网络类型缝：desktop 恒 'wifi'（不计费流量）；mobile uni.getNetworkType（失败 'unknown'）。 */
export interface VideoCacheNetworkIo {
  getCurrentNetworkType(): Promise<string>
}

/** UI 缝（commit 3）：scope A 流量保护确认弹窗。desktop 注入恒 true（不计费流量，语义不变）。 */
export interface VideoCacheUiIo {
  confirmMeteredDownload(): Promise<boolean>
}

export interface VideoCachePlatform {
  fsIo: VideoCacheFsIo
  httpIo: VideoCacheHttpIo
  networkIo: VideoCacheNetworkIo
  ui: VideoCacheUiIo
  /** 缓存能力是否可用：desktop 检查 electronAPI / mobile 仅 APP-PLUS（H5 无沙盒 IO）。 */
  isSupported(): boolean
  /** v1 旧缓存目录（cleanupLegacyCache 消费）：desktop 空数组（恒 no-op）/
   *  mobile ['_doc/zplayer-cache-video']。 */
  legacyCacheDirs(): string[]
}

let platform: VideoCachePlatform | null = null

export function setVideoCachePlatform(p: VideoCachePlatform): void {
  platform = p
}

export function getVideoCachePlatform(): VideoCachePlatform {
  if (!platform) {
    throw new Error('video-cache 平台未注册：请在应用入口 setVideoCachePlatform(...)（照 setPlatformHttp 同位）')
  }
  return platform
}

/** 测试辅助：清掉注册（纯 Node 单测隔离用）。生产代码勿调。 */
export function resetVideoCachePlatformForTests(): void {
  platform = null
}
