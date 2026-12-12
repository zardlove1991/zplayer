// apps/cli/scripts/build.mjs
// esbuild 产出两个独立 bundle：
//   dist/cli.js  ← src/main.ts      CLI（commander；--version / --help 写 stdout）
//   dist/mcp.js  ← src/mcp-main.ts  stdio MCP 服务（stdout 是协议信道，不能有 commander）
// 门禁②：metafile 断言两个产物的模块图都无 vue/pinia/vue-demi/persist-migrations/abort-shim
// —— 只测 import 成功不够，副作用模块可能已被打进包。
// 门禁③：MCP 产物不得含 commander / CLI 子命令 / builtin 供应方（内置源包是私有清单，不进 MCP 包）。
import { build } from 'esbuild'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const appRoot = join(root, '..')

const BANNED = /(^|[\\/])(vue|pinia|vue-demi|persist-migrations|abort-shim)([\\/@.]|$)/
const BANNED_IN_MCP = /(^|[\\/])(commander|builtin)([\\/@.]|$)|src[\\/]commands[\\/]/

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

// CJS 依赖（commander）打进 ESM 输出后其 require('node:events') 需要真实 require：
// esbuild ESM 输出不带 require，注入 createRequire shim 兜住（esbuild 官方 workaround）。
// 两个产物用同一 banner：MCP 包若混进 CJS 依赖同样需要它。
const banner = {
  js: '#!/usr/bin/env node\nimport { createRequire as __createRequire } from "node:module";\nconst require = __createRequire(import.meta.url);',
}

const common = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  sourcemap: 'external',
  metafile: true,
  banner,
}

function gate(label, metafile, banned) {
  const offenders = Object.keys(metafile.inputs).filter(k => banned.test(k))
  if (offenders.length) {
    console.error(`[${label}] 产物模块图出现禁运模块：`)
    offenders.forEach(k => console.error('  ' + k))
    process.exit(1)
  }
}

const cli = await build({
  ...common,
  entryPoints: [join(appRoot, 'src/main.ts')],
  outfile: join(appRoot, 'dist/cli.js'),
  define: { __BUILTIN_SOURCES__: defineValue },
})
gate('gate-2', cli.metafile, BANNED)
writeFileSync(join(appRoot, 'dist/.metafile.json'), JSON.stringify(cli.metafile))
console.log(`[build] dist/cli.js ok — ${Object.keys(cli.metafile.inputs).length} modules, gate-2 clean`)

// MCP 包不注入内置源包：三个工具都不读它，私有清单没有理由进这个产物
const mcp = await build({
  ...common,
  entryPoints: [join(appRoot, 'src/mcp-main.ts')],
  outfile: join(appRoot, 'dist/mcp.js'),
})
gate('gate-2', mcp.metafile, BANNED)
gate('gate-3', mcp.metafile, BANNED_IN_MCP)
if (Object.keys(mcp.metafile.inputs).some(k => k.includes('builtin'))) {
  console.error('[gate-3] MCP 产物含 builtin 模块')
  process.exit(1)
}
writeFileSync(join(appRoot, 'dist/.metafile-mcp.json'), JSON.stringify(mcp.metafile))
console.log(`[build] dist/mcp.js ok — ${Object.keys(mcp.metafile.inputs).length} modules, gate-2/gate-3 clean`)
