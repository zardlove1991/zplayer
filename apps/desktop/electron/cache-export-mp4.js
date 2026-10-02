// ========== 缓存视频导出 mp4（Electron 主进程） ==========
// 扫视频缓存树里的本地 manifest（<cache>/<剧>/EPxx-集名/manifest.m3u8，分片为
// 同目录相对路径），经 ffmpeg-static -c copy remux 成 mp4（无转码、速度快）。
// 进度经 stderr time= 行解析 → webContents.send 推送；支持取消（kill）。
import { spawn } from 'child_process'
import fs from 'fs'
import fsp from 'fs/promises'
import path from 'path'

let ffmpegPath = ''
async function resolveFfmpegPath() {
  if (ffmpegPath) return ffmpegPath
  // ESM 下 ffmpeg-static 的默认导出即二进制绝对路径（external 后运行时 require）
  const mod = await import('ffmpeg-static')
  ffmpegPath = mod.default || mod
  if (!ffmpegPath) throw new Error('ffmpeg 二进制缺失（ffmpeg-static 安装异常）')
  return ffmpegPath
}

const activeExports = new Map() // exportId → { child, sender }

/** 递归找所有 manifest.m3u8，从路径解析 剧名/集目录 */
export async function listMp4Exportables(cacheDir) {
  const root = path.resolve(String(cacheDir))
  const out = []
  async function walk(dir, depth = 0) {
    if (depth > 3) return // cacheRoot/<剧>/<EPxx-集名>/manifest.m3u8，三层足够
    let names
    try {
      names = await fsp.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const ent of names) {
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) {
        await walk(full, depth + 1)
      } else if (ent.isFile() && ent.name === 'manifest.m3u8') {
        const epDirName = path.basename(dir) // EPxx-集名
        const showName = path.basename(path.dirname(dir))
        out.push({
          manifestAbs: full,
          showName,
          epDirName,
          epName: epDirName.replace(/^EP\d+-/, ''),
          sizeHint: 0,
        })
      }
    }
  }
  await walk(root)
  // 附带分片体积估算（EP 目录总大小）
  await Promise.all(out.map(async (item) => {
    let total = 0
    try {
      const files = await fsp.readdir(path.dirname(item.manifestAbs))
      for (const f of files) {
        try { total += (await fsp.stat(path.join(path.dirname(item.manifestAbs), f))).size } catch { /* 忽略 */ }
      }
    } catch { /* 忽略 */ }
    item.sizeHint = total
  }))
  return out
}

/** 输出文件名净化（showName-epName；非法字符替换为 _，限长 120） */
export function sanitizeOutName(showName, epName) {
  return `${showName}-${epName}`.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 120)
}

/**
 * 导出单个 manifest → mp4（渲染层经保存对话框确定完整输出路径）。
 * 回调 onProgress(0-100)（stderr time= 解析 → webContents 推送）；返回 { exportId, promise }。
 */
export function exportManifestToMp4({ manifestAbs, outPath }, sender) {
  const exportId = `exp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  const promise = (async () => {
    const bin = await resolveFfmpegPath()
    await fsp.access(manifestAbs)
    await fsp.mkdir(path.dirname(outPath), { recursive: true })

    // 注意：manifest 里的分片是相对路径（segments/00001.ts），ffmpeg 相对 manifest 所在目录解析 ✓
    const args = ['-y', '-i', manifestAbs, '-c', 'copy', '-movflags', '+faststart', outPath]
    let lastPct = -1
    await new Promise((resolve, reject) => {
      const child = spawn(bin, args, { windowsHide: true })
      activeExports.set(exportId, { child, sender })
      // 总时长估算：manifest 里 EXTINF 行求和（进度分母）
      let totalDur = 0
      try {
        const m3u8 = fs.readFileSync(manifestAbs, 'utf8')
        for (const m of m3u8.matchAll(/#EXTINF:([\d.]+)/g)) totalDur += parseFloat(m[1])
      } catch { /* 读不到就无进度百分比 */ }

      child.stderr.on('data', (chunk) => {
        const m = String(chunk).match(/time=(\d+):(\d+):(\d+\.\d+)/)
        if (m && totalDur > 0) {
          const sec = (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3])
          const pct = Math.min(99, Math.round((sec / totalDur) * 100))
          if (pct !== lastPct) {
            lastPct = pct
            try { sender?.send?.('zplayer-cache:mp4:progress', { exportId, pct }) } catch { /* 忽略 */ }
          }
        }
      })
      child.on('exit', (code) => {
        activeExports.delete(exportId)
        if (code === 0) {
          try { sender?.send?.('zplayer-cache:mp4:progress', { exportId, pct: 100 }) } catch { /* 忽略 */ }
          resolve(outPath)
        } else {
          reject(new Error(`ffmpeg 退出码 ${code}${code === null ? '（被取消）' : ''}`))
        }
      })
      child.on('error', (e) => {
        activeExports.delete(exportId)
        reject(new Error(`ffmpeg 启动失败：${e.message}`))
      })
    })
    return outPath
  })()
  return { exportId, promise }
}

export function cancelMp4Export(exportId) {
  const item = activeExports.get(String(exportId))
  if (!item) return false
  try { item.child.kill() } catch { /* 忽略 */ }
  return true
}
