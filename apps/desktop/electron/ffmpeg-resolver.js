// ========== ffmpeg 二进制解析（Electron 主进程） ==========
// 导出 mp4 专用（-c copy remux，非播放路径依赖）。为压安装包体积（ffmpeg-static
// 单平台二进制 25-80MB），ffmpeg 不随包分发，按四级解析：
//   1) dev 环境 node_modules 里的 ffmpeg-static（devDependencies，仅开发期存在）
//   2) userData/ffmpeg/ 下已下载的 ffmpeg（.ok 标记 + 大小校验）
//   3) 系统 PATH 里的 ffmpeg（brew/winget 等自装的）
//   4) 从镜像下载到 userData/ffmpeg/（npmmirror 优先，github 兜底）
// 仅「导出 mp4」触发解析；首次下载是一次性成本。
// 纯函数（ffmpegAssetName/ffmpegDownloadUrls/ffmpegCachePaths）与 electron 胶水
// （resolveFfmpegPath）分层——测试只覆盖纯函数层（doh-service.test.js 同款取舍）。
import { execFile } from 'child_process'
import { Readable } from 'node:stream'
import { createGunzip } from 'node:zlib'
import fs from 'fs'
import fsp from 'fs/promises'
import path from 'path'
import { app } from 'electron'

/** ffmpeg-static@5.3.0 锁定的上游 release tag（见其 package.json binary-release-tag） */
const FFMPEG_STATIC_RELEASE = 'b6.1.1'

/** 下载后二进制的最小合法体积（10MB；各平台 25-80MB，防镜像返回错误页） */
const FFMPEG_MIN_BYTES = 10 * 1024 * 1024

/** ffmpeg-static release 下载资产名：`ffmpeg-<platform>-<arch>.gz`（gzip 压缩的裸二进制） */
export function ffmpegAssetName(platform = process.platform, arch = process.arch) {
  return `ffmpeg-${platform}-${arch}.gz`
}

/** 下载源：npmmirror 二进制镜像优先（国内快），github release 兜底 */
export function ffmpegDownloadUrls(asset) {
  return [
    `https://registry.npmmirror.com/-/binary/ffmpeg-static/${FFMPEG_STATIC_RELEASE}/${asset}`,
    `https://github.com/eugeneware/ffmpeg-static/releases/download/${FFMPEG_STATIC_RELEASE}/${asset}`,
  ]
}

/** userData 下的缓存路径（win 用 ffmpeg.exe；.ok 为校验通过标记） */
export function ffmpegCachePaths(userDataDir) {
  const dir = path.join(userDataDir, 'ffmpeg')
  const bin = path.join(dir, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg')
  return { dir, bin, ok: `${bin}.ok` }
}

/** dev 环境：ffmpeg-static 在 devDependencies 里，动态 import（生产无此模块走 catch） */
async function tryDevFfmpegStatic() {
  try {
    const mod = await import('ffmpeg-static')
    const p = mod.default || mod
    if (typeof p === 'string' && fs.existsSync(p))
      return p
  }
  catch { /* 生产环境无此模块（devDependencies），走下一级 */ }
  return ''
}

/** userData 缓存命中：.ok 标记存在且 size 与标记一致（下载中断/损坏的自动失效） */
async function cachedFfmpeg(cache) {
  try {
    const [st, markRaw] = await Promise.all([
      fsp.stat(cache.bin),
      fsp.readFile(cache.ok, 'utf8').catch(() => ''),
    ])
    const mark = markRaw ? JSON.parse(markRaw) : null
    if (mark && typeof mark.size === 'number' && st.size === mark.size && st.size > FFMPEG_MIN_BYTES)
      return cache.bin
  }
  catch { /* 无缓存 */ }
  return ''
}

/** 二进制可执行校验：`ffmpeg -version` 4s 内退出码 0 */
function verifyRunnable(bin) {
  return new Promise((resolve) => {
    execFile(bin, ['-version'], { timeout: 4000 }, err => resolve(!err))
  })
}

/** 流式下载 + gunzip 落盘（资产是 .gz 压缩的裸二进制；Electron 主进程全局 fetch） */
async function downloadTo(url, dest) {
  const res = await fetch(url, { redirect: 'follow' })
  if (!res.ok || !res.body)
    throw new Error(`HTTP ${res.status}`)
  await fsp.mkdir(path.dirname(dest), { recursive: true })
  const out = fs.createWriteStream(dest)
  await new Promise((resolve, reject) => {
    Readable.fromWeb(res.body)
      .pipe(createGunzip())
      .pipe(out)
    out.on('finish', resolve)
    out.on('error', reject)
  })
  const st = await fsp.stat(dest)
  if (st.size <= FFMPEG_MIN_BYTES)
    throw new Error(`文件异常（解压后 ${st.size}B）`)
}

/** 逐源下载 + 校验 + 写 .ok 标记；全源失败给出可操作文案 */
async function downloadFfmpeg(cache) {
  let lastErr = null
  for (const url of ffmpegDownloadUrls(ffmpegAssetName())) {
    try {
      await downloadTo(url, cache.bin)
      if (process.platform !== 'win32')
        await fsp.chmod(cache.bin, 0o755).catch(() => {})
      if (!(await verifyRunnable(cache.bin)))
        throw new Error('下载的 ffmpeg 无法运行')
      const st = await fsp.stat(cache.bin)
      await fsp.writeFile(cache.ok, JSON.stringify({ size: st.size, url, at: Date.now() }))
      return cache.bin
    }
    catch (e) {
      lastErr = e
      await fsp.rm(cache.bin, { force: true }).catch(() => {})
    }
  }
  throw new Error(`ffmpeg 下载失败（${lastErr?.message || lastErr}）；也可先安装系统 ffmpeg（macOS: brew install ffmpeg / Windows: winget install ffmpeg）后重试`)
}

let resolvedPath = ''
let inflight = null

/** 取 ffmpeg 可执行路径（四级解析，单飞去重）。失败抛带操作指引的 Error。 */
export async function resolveFfmpegPath() {
  if (resolvedPath)
    return resolvedPath
  if (inflight)
    return inflight
  inflight = (async () => {
    // 1. dev：node_modules 里的 ffmpeg-static
    const dev = await tryDevFfmpegStatic()
    if (dev) {
      resolvedPath = dev
      return dev
    }
    // 2. userData 已下载缓存 → 3. 系统 PATH → 4. 下载
    const cache = ffmpegCachePaths(app.getPath('userData'))
    let bin = await cachedFfmpeg(cache)
    if (!bin && await verifyRunnable('ffmpeg'))
      bin = 'ffmpeg'
    if (!bin)
      bin = await downloadFfmpeg(cache)
    resolvedPath = bin
    return bin
  })().finally(() => {
    inflight = null
  })
  return inflight
}
