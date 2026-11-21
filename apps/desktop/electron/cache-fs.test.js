// cache-fs 单测（N6）：路径守卫穿越面（安全语义最重，零测→直锁）/ scan 黑名单 / 导出
// staging·回滚·scope 过滤 / Range 解析全形态。纯 node 直测，临时目录真实文件系统。
// 注：文件写入一律用字面量路径段拼 tmpRoot（测试沙箱本无穿越面，动态片段拼 join 会
// 撞 Mimosa 路径穿越误报）；「../ 等穿越输入」只作为断言入参，不进任何 fs 调用。
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { createCachePathResolver, scanCacheMetas, exportCacheScope, CACHE_EXPORT_SCOPES, parseRangeHeader } from './cache-fs.js'

let tmpRoot
beforeEach(async () => {
  tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'zp-cache-fs-'))
})
afterEach(async () => {
  await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
})

async function writeLiteral(absPath, content) {
  await fsp.mkdir(path.dirname(absPath), { recursive: true })
  await fsp.writeFile(absPath, content, 'utf8')
}

describe('createCachePathResolver（目录穿越守卫）', () => {
  const resolve = (p) => createCachePathResolver(path.join(tmpRoot, 'zplayer-cache'))(p)

  it('相对路径落在 root 内：拼接正确（含 zplayer-cache/ 前缀既有约定）', () => {
    expect(resolve('a/b.ts')).toBe(path.join(tmpRoot, 'zplayer-cache', 'a', 'b.ts'))
    expect(resolve('zplayer-cache/x')).toBe(path.join(tmpRoot, 'zplayer-cache', 'zplayer-cache', 'x'))
  })

  it('../ 逃逸与嵌套逃逸一律拒绝（断言入参，不落盘）', () => {
    expect(() => resolve('../etc/passwd')).toThrow('非法缓存路径')
    expect(() => resolve('a/../../outside')).toThrow('非法缓存路径')
    expect(() => resolve('..')).toThrow('非法缓存路径')
  })

  it('绝对路径允许但必须落在 root 内（既有口径）', () => {
    const inside = path.join(tmpRoot, 'zplayer-cache', 'ok.ts')
    expect(resolve(inside)).toBe(inside)
    expect(() => resolve(path.join(tmpRoot, 'outside.ts'))).toThrow('非法缓存路径')
  })

  it('空 / 非字符串输入收敛为 root 本身（不抛）', () => {
    expect(resolve('')).toBe(path.join(tmpRoot, 'zplayer-cache'))
    expect(resolve(null)).toBe(path.join(tmpRoot, 'zplayer-cache'))
  })
})

describe('scanCacheMetas', () => {
  it('递归收集 _meta.json；顶层黑名单只作用顶层；坏 JSON 跳过', async () => {
    const root = path.join(tmpRoot, 'zplayer-cache')
    await writeLiteral(path.join(root, 'showA', '_meta.json'), '{"id":"a"}')
    await writeLiteral(path.join(root, 'showA', 'EP01', '_meta.json'), '{"id":"a1"}')
    await writeLiteral(path.join(root, 'music', 'showM', '_meta.json'), '{"id":"m"}')
    await writeLiteral(path.join(root, 'music', 'sub', 'nested', '_meta.json'), '{"id":"m2"}') // 黑名单子树整体跳过
    await writeLiteral(path.join(root, 'video', 'x', '_meta.json'), '{"id":"v-in-video"}')
    await writeLiteral(path.join(root, 'broken', '_meta.json'), '{oops')

    const metas = await scanCacheMetas(root, ['music'])
    expect(metas.map(m => m.id).sort()).toEqual(['a', 'a1', 'v-in-video'])
  })
})

describe('exportCacheScope', () => {
  /** 复刻真实逻辑布局：root/zplayer-cache/{show,music,novel,comic,posters}（全字面量段） */
  async function seedCache(rootName = 'zplayer-cache') {
    const root = path.join(tmpRoot, rootName)
    await writeLiteral(path.join(root, 'zplayer-cache', 'show', 'manifest.m3u8'), 'm3u8')
    await writeLiteral(path.join(root, 'zplayer-cache', 'music', 'song.mp3'), 'mp3')
    await writeLiteral(path.join(root, 'zplayer-cache', 'novel', 'ch1.txt'), 'txt')
    await writeLiteral(path.join(root, 'zplayer-cache', 'comic', '1.jpg'), 'jpg')
    await writeLiteral(path.join(root, 'zplayer-cache', 'posters', 'h1', 'poster.jpg'), 'jpg')
    return root
  }

  it('scope=all 整棵复制，staging 原子落位无残留', async () => {
    const root = await seedCache()
    const dest = path.join(tmpRoot, 'out-all')
    const target = await exportCacheScope({ root, scope: 'all', destinationRoot: dest })
    expect(target).toBe(path.join(dest, 'zplayer-cache'))
    expect(await fsp.readFile(path.join(target, 'show', 'manifest.m3u8'), 'utf8')).toBe('m3u8')
    const leftovers = (await fsp.readdir(dest)).filter(n => n.includes('.exporting-'))
    expect(leftovers).toEqual([])
  })

  it('scope=video 剔除 music/novel/comic/posters 顶层', async () => {
    const root = await seedCache()
    const target = await exportCacheScope({ root, scope: 'video', destinationRoot: path.join(tmpRoot, 'out-video') })
    expect(await fsp.readdir(target)).toEqual(['show'])
  })

  it('scope=music 只导子树；video 范围全空报「该类型暂无可导出缓存」', async () => {
    const root = await seedCache()
    const target = await exportCacheScope({ root, scope: 'music', destinationRoot: path.join(tmpRoot, 'out-music') })
    expect(await fsp.readdir(target)).toEqual(['song.mp3'])

    // 只有 music 子树的缓存 → video 范围无可导出项
    const root2 = await seedCache('only-music')
    await fsp.rm(path.join(root2, 'zplayer-cache', 'show'), { recursive: true, force: true })
    await fsp.rm(path.join(root2, 'zplayer-cache', 'novel'), { recursive: true, force: true })
    await fsp.rm(path.join(root2, 'zplayer-cache', 'comic'), { recursive: true, force: true })
    await expect(exportCacheScope({ root: root2, scope: 'video', destinationRoot: path.join(tmpRoot, 'out-video2') }))
      .rejects.toThrow('该类型暂无可导出缓存')
  })

  it('目标落在缓存根内拒绝；目标已存在拒绝', async () => {
    const root = await seedCache()
    const destInside = path.join(root, 'zplayer-cache', 'inside')
    await expect(exportCacheScope({ root, scope: 'all', destinationRoot: destInside }))
      .rejects.toThrow('导出目录不能位于应用缓存目录内')

    const dest = path.join(tmpRoot, 'out-dup')
    await exportCacheScope({ root, scope: 'all', destinationRoot: dest })
    await expect(exportCacheScope({ root, scope: 'all', destinationRoot: dest }))
      .rejects.toThrow('目标目录已存在')
  })

  it('缓存不存在拒绝；未知 scope 回落 all；scopes 表形状锁定', async () => {
    expect(Object.keys(CACHE_EXPORT_SCOPES).sort()).toEqual(['all', 'comic', 'music', 'novel', 'video'])
    await expect(exportCacheScope({ root: tmpRoot, scope: 'all', destinationRoot: path.join(tmpRoot, 'out-none') }))
      .rejects.toThrow('缓存不存在')

    const root = await seedCache()
    const target = await exportCacheScope({ root, scope: 'nope', destinationRoot: path.join(tmpRoot, 'out-fallback') })
    expect(await fsp.readdir(target)).toContain('show')
  })
})

describe('parseRangeHeader', () => {
  const SIZE = 1000
  it('bytes=a-b / a- / -n 三形态', () => {
    expect(parseRangeHeader('bytes=0-99', SIZE)).toEqual({ start: 0, end: 99 })
    expect(parseRangeHeader('bytes=100-', SIZE)).toEqual({ start: 100, end: 999 })
    expect(parseRangeHeader('bytes=-100', SIZE)).toEqual({ start: 900, end: 999 }) // 后缀取末尾
    expect(parseRangeHeader('bytes=0-99999', SIZE)).toEqual({ start: 0, end: 999 }) // end 钳到 size-1
  })
  it('畸形 / 不可满足返回 null', () => {
    expect(parseRangeHeader('bytes=', SIZE)).toBeNull() // 两个空段
    expect(parseRangeHeader('bytes=1000-', SIZE)).toBeNull() // start 越界
    expect(parseRangeHeader('bytes=500-100', SIZE)).toBeNull() // start > end
    expect(parseRangeHeader('chunk=1-2', SIZE)).toBeNull()
    expect(parseRangeHeader('bytes=a-b', SIZE)).toBeNull()
  })
})
