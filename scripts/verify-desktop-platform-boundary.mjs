// 桌面双壳平台边界防漂检查（P1 Task 8）：
// UI/shared/app-core 三条共享根禁止直接引用 Electron（window.electronAPI）或 Tauri 专用 API。
// 唯一生产豁免：apps/desktop/src/platform/electron.ts（Electron 适配器）；
// 未来 Tauri 适配器必须放在 apps/desktop-tauri，不得进入共享扫描根。
// 测试文件与 __tests__ 目录豁免（测试可用桩）。注释行豁免（历史说明不算可执行调用）。
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOTS = ['packages/desktop-ui/src', 'packages/shared/src', 'packages/app-core/src']
const SOURCE = new Set(['.ts', '.tsx', '.js', '.jsx', '.vue'])
const FORBIDDEN = /\belectronAPI\b|@tauri-apps\/(?:api|plugin-)|\b__TAURI(?:_INTERNALS)?__\b/

export function findForbiddenBridgeReferences(text, file) {
  return text.split('\n').flatMap((line, index) => {
    const trimmed = line.trim()
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/**')) return []
    return FORBIDDEN.test(line) ? [{ file, line: index + 1, text: trimmed }] : []
  })
}

export function* sourceFiles(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name !== '__tests__') yield* sourceFiles(full)
    } else if (SOURCE.has(path.extname(entry.name)) && !/\.(?:test|spec)\./.test(entry.name)) {
      yield full
    }
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (isMain) {
  const failures = ROOTS.flatMap(root => [...sourceFiles(root)].flatMap(file =>
    findForbiddenBridgeReferences(fs.readFileSync(file, 'utf8'), file),
  ))
  if (failures.length) {
    for (const hit of failures) console.error(`${hit.file}:${hit.line} ${hit.text}`)
    process.exitCode = 1
  } else {
    console.log('Desktop platform boundary OK')
  }
}
