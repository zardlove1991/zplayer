// E2E 前置：desktop 产物缺失时自动构建（vite build 同时产 dist/ + dist-electron/）。
// pnpm spawn 必须走 shell:true（Windows 下直接 spawn pnpm 会 ENOENT）。
import { existsSync } from 'node:fs'
import { execSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const e2eDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const root = path.resolve(e2eDir, '..', '..')
const desktopDir = path.join(root, 'apps', 'desktop')
const outputs = [path.join(desktopDir, 'dist-electron', 'main.js'), path.join(desktopDir, 'dist', 'index.html')]
const missing = outputs.filter(p => !existsSync(p))
if (missing.length) {
  console.log('[e2e] desktop 产物缺失，先构建：', missing.join(', '))
  execSync('pnpm --filter zplayer-desktop build', { stdio: 'inherit', shell: true, cwd: root })
}
else {
  console.log('[e2e] desktop 产物已就绪，跳过构建')
}
