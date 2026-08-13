/**
 * 构建 @zplayer/aggregate-plugin → packages/aggregate-plugin/dist/index.js
 *
 * 单步 esbuild：打包 src/index.ts → dist/index.js（CJS、platform=neutral 单文件），
 * 兼容 App 端插件沙箱（Function + module.exports）执行。
 * 规则文件均为纯数据（JSON 可序列化），无需 external。
 */
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { readFileSync, mkdirSync, statSync, copyFileSync } from 'node:fs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pkgDir = join(root, 'packages', 'aggregate-plugin')
const outDir = join(pkgDir, 'dist')
const outfile = join(outDir, 'index.js')

mkdirSync(outDir, { recursive: true })

const result = await build({
  entryPoints: [join(pkgDir, 'src/index.ts')],
  bundle: true,
  format: 'cjs',
  platform: 'neutral',
  target: ['es2018'],
  charset: 'utf8',
  outfile,
  logLevel: 'info',
  metafile: true,
})

copyFileSync(outfile, join(outDir, 'zplayer-aggregate.js'))

const { size: bytes } = statSync(outfile)
const kb = (bytes / 1024).toFixed(1)
const inputs = Object.keys(result.metafile.inputs)
console.log(`\n[aggregate-plugin] ${outfile} (${kb} KB, ${inputs.length} inputs)`)
console.log('[aggregate-plugin] sources count check:')

// 快速自检：真实执行 dist bundle（与 App 端沙箱同模型：Function + module.exports），
// 校验 platform 与各 sources 分类数量；music 允许为空（不再内嵌插件）。
const code = readFileSync(outfile, 'utf8')
try {
  const module = { exports: {} }
  // eslint-disable-next-line no-new-func
  Function('module', 'exports', code)(module, module.exports)
  const raw = module.exports?.default ?? module.exports
  if (!raw || raw.platform !== 'zplayer-aggregate') {
    throw new Error(`platform 校验失败（实际 ${raw?.platform ?? '无'}）`)
  }
  const expectedKeys = ['novel', 'comic', 'comicBuiltins', 'video', 'live', 'music', 'musicBuiltins']
  for (const key of expectedKeys) {
    if (!Array.isArray(raw.sources?.[key]) || (key !== 'music' && raw.sources[key].length === 0)) {
      throw new Error(`sources.${key} 为空或缺失`)
    }
  }
  if (raw.sources.music.length !== 0) {
    throw new Error(`sources.music 应为空（不再内嵌音乐插件），实际 ${raw.sources.music.length} 条`)
  }
  const counts = expectedKeys.map(k => `${k}=${raw.sources[k].length}`).join(' ')
  console.log(`[aggregate-plugin] bundle 自检 OK（${counts}）`)
}
catch (e) {
  console.error(`[aggregate-plugin] ERROR: dist bundle 自检失败: ${e?.message ?? e}`)
  process.exitCode = 1
}
