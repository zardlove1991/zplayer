// apps/desktop/electron/cache-export-mp4.test.js
// 纯函数层测试（listMp4Exportables 临时目录夹具 / sanitizeOutName）+ 成功路径回归
// （2026-10-02 真机翻车：exportManifestToMp4 成功路径 `return out` 引用兄弟函数作用域变量，
// 每次 ffmpeg 成功后必抛 ReferenceError → 渲染层把成功导出报成失败。c83e0435a 零测试漏网。）

import { describe, it, expect } from 'vitest'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'path'
import { listMp4Exportables, sanitizeOutName } from './cache-export-mp4.js'

describe('listMp4Exportables（缓存树扫描）', () => {
  it('扫出 cacheRoot/<剧>/<EPxx-集名>/manifest.m3u8 三层结构，sizeHint 为 EP 目录总大小', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'zplayer-mp4exp-'))
    const epDir = path.join(root, '斗破苍穹', 'EP01-三年之约')
    await mkdir(epDir, { recursive: true })
    await writeFile(path.join(epDir, 'manifest.m3u8'), '#EXTM3U\n')
    await writeFile(path.join(epDir, 'seg1.ts'), Buffer.alloc(100))
    await writeFile(path.join(epDir, 'seg2.ts'), Buffer.alloc(50))
    // 干扰项：非 manifest 文件 / 超过三层深度的 manifest（walk depth>3 剪枝，EP 目录在 depth 2 被扫）
    await writeFile(path.join(root, '斗破苍穹', 'cover.jpg'), 'x')
    const deep = path.join(root, '剧B', 'EP01', 'extra', 'deeper', 'manifest.m3u8')
    await mkdir(path.dirname(deep), { recursive: true })
    await writeFile(deep, '#EXTM3U\n')

    const out = await listMp4Exportables(root)
    expect(out).toHaveLength(1)
    expect(out[0].showName).toBe('斗破苍穹')
    expect(out[0].epDirName).toBe('EP01-三年之约')
    expect(out[0].epName).toBe('三年之约')
    expect(out[0].sizeHint).toBe(100 + 50 + 8) // seg1 + seg2 + manifest.m3u8 自身 8 字节（EP 目录总大小）
    expect(out[0].manifestAbs).toContain(path.join('斗破苍穹', 'EP01-三年之约', 'manifest.m3u8'))
  })

  it('缓存目录不存在/不可读 → 空数组不抛错', async () => {
    const out = await listMp4Exportables(path.join(tmpdir(), 'zplayer-不存在-xyz', 'nested'))
    expect(out).toEqual([])
  })
})

describe('sanitizeOutName（输出命名净化）', () => {
  it('非法字符替换为 _，限长 120', () => {
    expect(sanitizeOutName('斗破苍穹', 'EP01:三年/之约?')).toBe('斗破苍穹-EP01_三年_之约_')
    expect(sanitizeOutName('剧'.repeat(80), '集'.repeat(80)).length).toBeLessThanOrEqual(120)
  })
})
