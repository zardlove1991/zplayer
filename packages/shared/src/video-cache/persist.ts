/**
 * _meta.json patch helper。读 → patch → 写回。
 *
 * catch / cancel / 启动校准写盘统一走这里(DRY)。
 * 详见 docs/superpowers/specs/2026-07-27-video-cache-resume-design.md 章节 5。
 *
 * C11 收编：两端 persist.ts 逐字节相同（cmp 实证），readEpisodeMeta/writeEpisodeMeta
 * 改走 fs-core（fsIo 编排）。
 */
import type { EpisodeMeta } from './types'
import { readEpisodeMeta, writeEpisodeMeta } from './fs-core'

/**
 * 读 _meta.json → patch 字段 → 写回。
 * - 读失败(prev=null)→ 静默跳过(不抛错)。文件可能没创建(下载还没开始就崩)
 * - 写失败 → 抛错给调用方。调用方决定 fallback:
 *   - catch 块:try/catch 包,失败 warn(启动校准兜底)
 *   - cancel 函数:.catch(()=>{}) fire-and-forget(启动校准兜底)
 */
export async function patchEpisodeMeta(
  metaPath: string,
  patch: Partial<EpisodeMeta>,
): Promise<void> {
  const prev = await readEpisodeMeta(metaPath)
  if (!prev) return
  await writeEpisodeMeta(metaPath, { ...prev, ...patch })
}
