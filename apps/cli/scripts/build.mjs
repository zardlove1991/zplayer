// apps/cli/scripts/build.mjs
// esbuild bundle dist/cli.js。门禁②：metafile 断言模块图无 vue/pinia/vue-demi/
// persist-migrations/abort-shim —— 只测 import 成功不够，副作用模块可能已被打进包。
import { build } from 'esbuild'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const appRoot = join(root, '..')

const BANNED = /(^|[\\/])(vue|pinia|vue-demi|persist-migrations|abort-shim)([\\/@.]|$)/

const sourcesPath = join(appRoot, 'builtin/sources.json')
const examplePath = join(appRoot, 'builtin/sources.example.json')
let packText
try {
  packText = readFileSync(sourcesPath, 'utf8')
}
catch {
  packText = readFileSync(examplePath, 'utf8')
  console.warn('[build] builtin/sources.json 不存在，使用空示例包（fork 未注入属合法状态）')
}
// define 值必须是**字符串**（provider 走 typeof === 'string' 探测）：esbuild 会把 define 值
// 当 JSON 解析，直接 stringify 解析后的对象会注入成对象字面量 → typeof 为 'object' → 空包。
// 先 parse 校验 JSON 合法性（防注入），再 stringify 原始文本得到 JSON 字符串字面量。
JSON.parse(packText)
const defineValue = JSON.stringify(packText)

mkdirSync(join(appRoot, 'dist'), { recursive: true })
const result = await build({
  entryPoints: [join(appRoot, 'src/main.ts')],
  outfile: join(appRoot, 'dist/cli.js'),
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  sourcemap: 'external',
  metafile: true,
  banner: {
    // CJS 依赖（commander）打进 ESM 输出后其 require('node:events') 需要真实 require：
    // esbuild ESM 输出不带 require，注入 createRequire shim 兜住（esbuild 官方 workaround）
    js: '#!/usr/bin/env node\nimport { createRequire as __createRequire } from "node:module";\nconst require = __createRequire(import.meta.url);',
  },
  define: { __BUILTIN_SOURCES__: defineValue },
})

const offenders = Object.keys(result.metafile.inputs).filter(k => BANNED.test(k))
if (offenders.length) {
  console.error('[gate-2] 产物模块图出现禁运模块：')
  offenders.forEach(k => console.error('  ' + k))
  process.exit(1)
}
writeFileSync(join(appRoot, 'dist/.metafile.json'), JSON.stringify(result.metafile))
console.log(`[build] dist/cli.js ok — ${Object.keys(result.metafile.inputs).length} modules, gate-2 clean`)
