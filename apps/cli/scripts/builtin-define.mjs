// apps/cli/scripts/builtin-define.mjs
// 供 CI 的 bun build --compile 拿 --define 值用：打印内置包 JSON 文本的 JS 字符串字面量。
// （esbuild 路径由 build.mjs 的 define 直读；bun 路径走本脚本输出拼接。）
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
let text
try {
  text = readFileSync(join(root, 'builtin/sources.json'), 'utf8')
}
catch {
  text = readFileSync(join(root, 'builtin/sources.example.json'), 'utf8')
}
process.stdout.write(JSON.stringify(text))
