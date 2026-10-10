/**
 * _meta.json 读写 + 扫盘编排 —— C11 机制层收编。
 *
 * 纯编排层：所有 IO 走 fsIo 注入（platform.ts），本文件零平台 API。
 * 两端原实现（desktop fs.ts:104-138 / mobile fs.ts:489-584）语义逐字保留：
 * - readEpisodeMeta：内容为空/不存在返回 null，JSON 解析失败 warn 后返回 null
 * - writeEpisodeMeta：写前刷 updatedAt（磁盘 source of truth 的时间戳口径），失败 warn 不抛
 * - scanAllEpisodeMetas：desktop 主进程递归透传 / mobile 两级目录遍历（差异在 adapter）
 * - parseSegmentIndices：段文件名 00000.ts → index（两端 composable/App.vue 各有一份
 *   同构实现，归一到此；曾用 `^segments(\d{5})\.ts$` 匹配 `segments00000.ts` 永远扫不到
 *   → 续下失效的历史 bug 由 `/^(\d{5})\.ts$/` 锁死）
 */
import { getVideoCachePlatform } from './platform'
import type { EpisodeMeta } from './types'

/** 读单个 episode 目录的 _meta.json。返回 null = 不存在或解析失败。 */
export async function readEpisodeMeta(metaPath: string): Promise<EpisodeMeta | null> {
  const content = await getVideoCachePlatform().fsIo.readTextFile(metaPath)
  if (!content) return null
  try {
    return JSON.parse(content) as EpisodeMeta
  }
  catch (e) {
    console.warn(`[cache-meta] readEpisodeMeta JSON 解析失败: ${(e as Error).message}`)
    return null
  }
}

/** 写 _meta.json。写前刷 updatedAt；失败 warn 不抛（启动校准兜底）。 */
export async function writeEpisodeMeta(metaPath: string, meta: EpisodeMeta): Promise<void> {
  meta.updatedAt = Date.now()
  await getVideoCachePlatform().fsIo.writeTextFile(metaPath, JSON.stringify(meta)).catch((e) => {
    console.warn(`[cache-meta] writeEpisodeMeta 失败: ${(e as Error).message}`)
  })
}

/**
 * 扫盘：收集 rootPath 下所有 _meta.json，返回成功解析的 meta 列表。
 * 遍历策略的平台差异（主进程递归 vs plus.io 两级遍历）在 adapter，这里只透传。
 */
export async function scanAllEpisodeMetas(
  rootPath: string,
  excludeDirs?: string[],
): Promise<EpisodeMeta[]> {
  return getVideoCachePlatform().fsIo.scanMetas(rootPath, excludeDirs)
}

const SEGMENT_NAME_RE = /^(\d{5})\.ts$/

/** 段文件名 → index。匹配 `00000.ts`（segments/ 子目录下 5 位零填充、无前缀），partial 文件被过滤。 */
export function parseSegmentIndices(names: string[]): number[] {
  const out: number[] = []
  for (const n of names) {
    const m = n.match(SEGMENT_NAME_RE)
    if (m) out.push(Number.parseInt(m[1], 10))
  }
  return out
}

/** 二进制下载便捷封装（等价于旧端侧 fs.ts::downloadBinary 的模块函数形态）。
 *  跨域消费者（comic-cache 等）直接调用；视频分片走 queue（token 关联取消）。
 *  opts.keepPart 语义见 platform.ts::VideoCacheFsIo.downloadBinary。 */
export function downloadBinary(
  url: string,
  destPath: string,
  timeoutMs?: number,
  token?: string,
  opts?: { keepPart?: boolean },
): Promise<number> {
  return getVideoCachePlatform().fsIo.downloadBinary(url, destPath, timeoutMs, token, opts)
}

// ==================== 文件 IO 便捷封装（等价于旧端侧 fs.ts 的模块函数形态） ====================
// 跨域消费者（music/comic/novel cache）与编排层直接按函数调用；平台差异在 fsIo adapter。

export function ensureDir(path: string, timeoutMs?: number): Promise<void> {
  return getVideoCachePlatform().fsIo.ensureDir(path, timeoutMs)
}

export function writeTextFile(path: string, content: string, timeoutMs?: number): Promise<void> {
  return getVideoCachePlatform().fsIo.writeTextFile(path, content, timeoutMs)
}

export function readTextFile(path: string): Promise<string | null> {
  return getVideoCachePlatform().fsIo.readTextFile(path)
}

export function fileExists(path: string): Promise<boolean> {
  return getVideoCachePlatform().fsIo.fileExists(path)
}

/** 列出目录下条目名（文件和目录都返回，不递归）。目录不存在返回 []。 */
export function listDir(path: string): Promise<string[]> {
  return getVideoCachePlatform().fsIo.listDir(path)
}

/** 递归删除目录（幂等：不存在也成功）。mobile 端 fire-and-forget 语义在 adapter。 */
export function removeDirRecursively(path: string): Promise<void> {
  return getVideoCachePlatform().fsIo.removeDirRecursively(path)
}
