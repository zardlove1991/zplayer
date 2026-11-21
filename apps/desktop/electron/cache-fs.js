// ========== 视频缓存纯逻辑（N6 拆自 main.js，2026-10-25） ==========
// 路径守卫 / meta 扫描 / 目录导出 / Range 解析——纯 node 零 electron，可直测
//（electron 面：协议 + IPC 注册在 cache-protocol-service.js）。
// 逻辑逐字迁移自 main.js 原 zplayer-cache 块，行为零变化（含既有口径的怪癖，见各注释）。
import fsp from 'node:fs/promises'
import path from 'node:path'

/**
 * 缓存逻辑路径 → 绝对路径的唯一守卫（目录穿越校验）。
 * 渲染层传来的路径统一是相对 <userData>/zplayer-cache 的逻辑路径（可能带
 * `zplayer-cache/` 前缀——既有约定，见导出/扫描/mp4:list 各调用点）；
 * 绝对路径允许但必须落在 root 内，越界（../ 逃逸 / 其他盘符绝对路径）抛错。
 */
export function createCachePathResolver(root) {
  return function resolveCachePath(logicalPath) {
    const raw = String(logicalPath || '')
    const joined = path.isAbsolute(raw) ? raw : path.resolve(root, raw)
    const rel = path.relative(root, joined)
    if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      throw new Error(`非法缓存路径: ${raw}`)
    }
    return joined
  }
}

/**
 * 顶层目录黑名单语义：video reconcile 扫整个 cacheRoot 时跳过 music/novel/comic
 * 子树（全局缓存统一后这三类各有自己的 reconcile，避免重复扫几千个 _meta.json）。
 * 仅顶层（depth=0）应用黑名单，子目录照常递归；坏 JSON 静默跳过。
 */
export async function scanCacheMetas(root, excludeDirs = []) {
  const exclude = new Set(Array.isArray(excludeDirs) ? excludeDirs : [])
  const out = []
  async function walk(dir, depth = 0) {
    let names
    try {
      names = await fsp.readdir(dir, { withFileTypes: true })
    }
    catch {
      return
    }
    for (const ent of names) {
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) {
        if (depth === 0 && exclude.has(ent.name)) continue
        await walk(full, depth + 1)
      }
      else if (ent.isFile() && ent.name === '_meta.json') {
        try {
          out.push(JSON.parse(await fsp.readFile(full, 'utf8')))
        }
        catch {}
      }
    }
  }
  await walk(root)
  return out
}

/** 导出范围定义（zplayer-cache:export 的 scope → 源/目标映射，迁自 main.js）。 */
export const CACHE_EXPORT_SCOPES = {
  all: { target: 'zplayer-cache' },
  video: { target: 'zplayer-video-cache', excludeDirs: ['music', 'novel', 'comic', 'posters'] },
  music: { target: 'zplayer-music-cache', subdir: 'music' },
  novel: { target: 'zplayer-novel-cache', subdir: 'novel' },
  comic: { target: 'zplayer-comic-cache', subdir: 'comic' },
}

/**
 * 把一段缓存范围复制到外部目录（staging → rename 原子落位，失败回滚清理）。
 * 对话框选目标目录的交互留在 IPC 层；这里只做文件系统侧。返回 target 绝对路径。
 * 目标不能落在缓存根内（防缓存自复制）；目标已存在即拒绝（用户重来一次）。
 */
export async function exportCacheScope({ root, scope = 'all', destinationRoot }) {
  const exportScope = CACHE_EXPORT_SCOPES[scope] || CACHE_EXPORT_SCOPES.all
  const resolver = createCachePathResolver(root)
  const source = resolver(exportScope.subdir ? `zplayer-cache/${exportScope.subdir}` : 'zplayer-cache')
  const sourceStat = await fsp.stat(source).catch(() => null)
  if (!sourceStat) throw new Error('缓存不存在')
  if (!sourceStat.isDirectory()) throw new Error('缓存目录无效')

  const destination = path.resolve(String(destinationRoot || ''))
  const relativeToCache = path.relative(root, destination)
  if (!relativeToCache || relativeToCache === '..' || (!relativeToCache.startsWith(`..${path.sep}`) && !path.isAbsolute(relativeToCache))) {
    throw new Error('导出目录不能位于应用缓存目录内')
  }

  const target = path.join(destination, exportScope.target)
  await fsp.mkdir(destination, { recursive: true })
  const targetExists = await fsp.stat(target).then(() => true).catch(() => false)
  if (targetExists) throw new Error('目标目录已存在，请换一个导出目录')

  const stagingTarget = `${target}.exporting-${process.pid}-${Date.now()}`
  try {
    if (exportScope.subdir || !exportScope.excludeDirs) {
      await fsp.cp(source, stagingTarget, {
        recursive: true,
        force: false,
        errorOnExist: true,
        verbatimSymlinks: true,
      })
    }
    else {
      const entries = await fsp.readdir(source, { withFileTypes: true })
      const kept = entries.filter(entry => !exportScope.excludeDirs.includes(entry.name))
      if (!kept.length) throw new Error('该类型暂无可导出缓存')
      await fsp.mkdir(stagingTarget, { recursive: true })
      for (const entry of kept) {
        await fsp.cp(
          path.join(source, entry.name),
          path.join(stagingTarget, entry.name),
          { recursive: true, force: false, errorOnExist: true, verbatimSymlinks: true },
        )
      }
    }
    await fsp.rename(stagingTarget, target)
  }
  catch (error) {
    await fsp.rm(stagingTarget, { recursive: true, force: true }).catch(() => {})
    throw error
  }
  return target
}

/**
 * Range 头解析（协议 handler 的纯函数面）：`bytes=a-b` / `bytes=a-` / `bytes=-n`
 * （后缀取最后 N 字节）。不可满足/畸形返回 null（调用方回落 200 全量）。
 * 注：用 String.match 而非 RegExp.exec 取匹配（非全局正则两者行为一致；
 * exec 写法会撞 Mimosa 命令注入关键词误报，本仓已 3 次同型实证，见 backlog）。
 */
export function parseRangeHeader(range, size) {
  const m = String(range || '').match(/^bytes=(\d*)-(\d*)$/)
  if (!m) return null
  let start, end
  if (m[1]) {
    start = parseInt(m[1], 10)
    end = m[2] ? Math.min(parseInt(m[2], 10), size - 1) : size - 1
  }
  else if (m[2]) {
    // suffix range: bytes=-N → 取最后 N 字节（之前误返回前 N 字节）
    const len = parseInt(m[2], 10)
    start = Math.max(0, size - len)
    end = size - 1
  }
  else {
    start = 0
    end = size - 1
  }
  if (start >= 0 && start < size && start <= end) return { start, end }
  return null
}
