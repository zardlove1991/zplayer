#!/usr/bin/env node
// 构建内置网盘搜索服务（pansou）二进制 → apps/desktop/resources/pansou/
//
// 用法（仓库根目录）：
//   node scripts/build-pansou.mjs           # 只构建当前平台
//   node scripts/build-pansou.mjs --all     # 构建 win + mac 全部目标
//
// 编译策略：本机有 Go 工具链（≥1.24）直接 go build；没有则回退 Docker（golang:1.24
// 镜像内交叉编译，CGO_ENABLED=0 纯静态）。CI（GitHub Actions windows/macos runner
// 无 Docker）用 setup-go + 本脚本的 go 直编路径。
//
// 二进制不入 git（apps/desktop/.gitignore），release CI 打包前必须先跑本脚本。
// 源码锁完整 commit（git fetch 不认短 SHA）：
//   https://github.com/fish2018/pansou @ 6f4e09f5dd6ba1e093e7d9cf5199af2ac6d2cb89
//   （2026-09-19 契约验证对应版本；升级时同步更新 pan-service.js 与 AGENTS.md 的契约记录）
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const PANSOU_REPO = 'https://github.com/fish2018/pansou.git'
const PANSOU_COMMIT = '6f4e09f5dd6ba1e093e7d9cf5199af2ac6d2cb89'
const DOCKER_IMAGE = 'golang:1.24'

const TARGETS = {
  'windows-amd64.exe': { goos: 'windows', goarch: 'amd64', platforms: ['win32'] },
  'darwin-arm64': { goos: 'darwin', goarch: 'arm64', platforms: ['darwin'] },
  'darwin-amd64': { goos: 'darwin', goarch: 'amd64', platforms: ['darwin'] },
}

const outDir = path.resolve('apps/desktop/resources/pansou')
const wantAll = process.argv.includes('--all')
const selected = Object.entries(TARGETS).filter(([, t]) => wantAll || t.platforms.includes(process.platform))
if (!selected.length) {
  console.error(`当前平台 ${process.platform} 无预置构建目标，用 --all 构建全部`)
  process.exit(1)
}

/** 本机是否有可用的 Go 工具链（≥1.24，pansou go.mod 要求） */
function hasGoToolchain() {
  try {
    const version = execFileSync('go', ['version'], { encoding: 'utf8' })
    const m = /go(\d+)\.(\d+)/.exec(version)
    if (!m) return false
    const [major, minor] = [Number(m[1]), Number(m[2])]
    return major > 1 || (major === 1 && minor >= 24)
  }
  catch {
    return false
  }
}

function prepareSource() {
  const srcDir = path.join(os.tmpdir(), 'pansou-build-src')
  if (!fs.existsSync(path.join(srcDir, '.git'))) {
    console.log('[build-pansou] 浅克隆 pansou 源码…')
    fs.rmSync(srcDir, { force: true, recursive: true })
    execFileSync('git', ['clone', '--depth', '1', PANSOU_REPO, srcDir], { stdio: 'inherit' })
  }
  const head = execFileSync('git', ['-C', srcDir, 'rev-parse', 'HEAD']).toString().trim()
  if (head !== PANSOU_COMMIT) {
    console.log(`[build-pansou] 源码 HEAD 漂移，checkout 到锁定版本 ${PANSOU_COMMIT.slice(0, 12)}…`)
    // fetch 必须用完整 SHA（浅克隆本地无法展开短 SHA，服务端 want 也只认完整对象名）
    execFileSync('git', ['-C', srcDir, 'fetch', '--depth', '1', 'origin', PANSOU_COMMIT], { stdio: 'inherit' })
    execFileSync('git', ['-C', srcDir, 'checkout', '--detach', PANSOU_COMMIT], { stdio: 'inherit' })
  }
  return srcDir
}

function buildWithGo(srcDir, outFile, { goos, goarch }) {
  console.log(`[build-pansou] go 直编 ${goos}/${goarch} → ${outFile}`)
  execFileSync('go', [
    'build', '-trimpath', '-ldflags=-s -w', '-o', path.join(outDir, outFile), '.',
  ], {
    cwd: srcDir,
    stdio: 'inherit',
    env: { ...process.env, CGO_ENABLED: '0', GOOS: goos, GOARCH: goarch },
  })
}

function buildWithDocker(srcDir, outFile, { goos, goarch }) {
  console.log(`[build-pansou] Docker 交叉编译 ${goos}/${goarch} → ${outFile}`)
  // GOPROXY 走 goproxy.cn：容器内直连 proxy.golang.org 在国内网络不通
  execFileSync('docker', [
    'run', '--rm',
    '-v', `${srcDir}:/src`,
    '-v', `${outDir}:/out`,
    '-w', '/src',
    '-e', 'GOPROXY=https://goproxy.cn,direct',
    DOCKER_IMAGE,
    'sh', '-c',
    `CGO_ENABLED=0 GOOS=${goos} GOARCH=${goarch} go build -trimpath -ldflags='-s -w' -o /out/${outFile} .`,
  ], { stdio: 'inherit' })
}

console.log(`[build-pansou] 输出目录: ${outDir}`)
fs.mkdirSync(outDir, { recursive: true })

const srcDir = prepareSource()
const useGo = hasGoToolchain()
console.log(`[build-pansou] 编译方式: ${useGo ? '本机 Go 工具链' : 'Docker（未检测到 Go ≥1.24）'}`)

for (const [suffix, target] of selected) {
  if (useGo) buildWithGo(srcDir, `pansou-${suffix}`, target)
  else buildWithDocker(srcDir, `pansou-${suffix}`, target)
}

console.log('[build-pansou] 完成：', fs.readdirSync(outDir))
