// 生成 E2E 媒体 fixture：1 秒黑帧 h264 TS（hls.js/MSE 可解）。
// 产物提交进 git（apps/e2e/fixtures/seg1.ts），本脚本仅在缺失/需重生成时手跑：
//   pnpm --filter @zplayer/e2e gen-fixture
// 幂等：seg1.ts 已存在则跳过（删掉即重生成）。
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ffmpegPath from 'ffmpeg-static'

const here = path.dirname(fileURLToPath(import.meta.url))
const out = path.join(here, '..', 'fixtures', 'seg1.ts')
if (existsSync(out)) {
  console.log('[gen-fixture] seg1.ts 已存在，跳过（删除后重跑可强制重生成）')
  process.exit(0)
}
mkdirSync(path.dirname(out), { recursive: true })
execFileSync(ffmpegPath, [
  '-y',
  '-f', 'lavfi', '-i', 'color=black:s=128x96:d=1:r=10',
  '-c:v', 'libx264', '-profile:v', 'baseline', '-pix_fmt', 'yuv420p',
  '-g', '10', '-f', 'mpegts', out,
], { stdio: 'inherit' })
console.log('[gen-fixture] 已生成', out)
