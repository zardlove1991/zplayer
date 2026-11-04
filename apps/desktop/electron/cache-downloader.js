// ========== 缓存下载器（Electron 主进程） ==========
// zplayer-cache:download 的实现体（原 main.js 内联，2026-09-29 拆出——让主进程
// 入口文件不含大段下载实现，职责聚焦）。
// 断点续传 / 空闲超时 / 进度推送 语义见 downloadWithFetch 内注释（2026-09 审计 3.1/3.7/3.8）。
import fs from 'fs'
import fsp from 'fs/promises'
import { Transform } from 'stream'
import { Readable } from 'stream'
// pipeline 必须取 promises 版：'stream' 导出的是回调版（末参须为 function），
// await pipeline(...) 会立即抛 ERR_INVALID_ARG_TYPE——2026-10-19 修复拆出重构时
// 误把两行 import 合并引入的回归（此前 import { pipeline } from 'stream/promises'）
import { pipeline } from 'stream/promises'
import { matchHeaderPolicy } from '../../../packages/desktop-ui/src/platform/host-policy.js'

/** 进行中的下载 token → AbortController，renderer cancel 时中止。 */
const activeDownloads = new Map()

/** 用户取消（保留 .part 供续传）。返回是否有此下载。 */
export function cancelActiveDownload(token) {
  const ctrl = activeDownloads.get(token)
  if (!ctrl) return false
  ctrl.abort()
  activeDownloads.delete(token)
  return true
}

/** Basic 资源请求头：补默认 UA + 按 host 策略表（packages/desktop-ui/src/platform/host-policy.js）补 Referer
 * （B站/夸克/豆瓣有 Referer 校验；无命中行时回退 `${protocol}//${host}/`，与原实现一致）。 */
export function buildResourceHeaders(url, extra) {
  const headers = Object.assign({}, extra || {})
  if (!Object.keys(headers).some(k => /^User-Agent$/i.test(k))) {
    headers['User-Agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36'
  }
  try {
    const u = new URL(url)
    if (!Object.keys(headers).some(k => /^Referer$/i.test(k))) {
      const policy = matchHeaderPolicy(url, u.hostname)
      headers['Referer'] = policy?.referer ?? `${u.protocol}//${u.hostname}/`
    }
  } catch {}
  return headers
}

/**
 * 下载到本地（断点续传 + 空闲超时 + 进度推送）。
 * @param {boolean} keepPart 非取消失败也保留 .part（视频 VOD 任务 opt-in）：队列重试
 *   （1s/2s/4s，同 URL 同内容，Range 拼接安全）与用户续下都能从断点继续。默认 false
 *   维持音乐等签名轮换流的保守语义——不同解析批次字节可能不同，拼接会坏文件。
 * @returns 实际落盘字节数
 */
export async function downloadWithFetch(url, destAbs, token, timeoutMs, sender, keepPart = false) {
  const controller = new AbortController()
  activeDownloads.set(token, controller)
  const tmp = `${destAbs}.part`

  // 断点续传(2026-09 审计 3.7):.part 残留(上次取消/中断)则 Range 续传;上游不支持
  // Range(返回 200 而非 206)时丢弃旧 part 从头下,避免新旧内容拼接成坏文件。
  // 音乐流 URL 带签名会轮换,签名变化导致内容不一致的风险仅存在于「错误删除后重下」,
  // 因此**仅在 abort(用户取消)时保留 part**,其他失败仍删(保守拼接安全)。
  let baseOffset = 0
  try {
    const st = await fsp.stat(tmp)
    if (st.isFile()) baseOffset = st.size
  } catch { /* 无 part,从头下 */ }

  // 空闲超时(3.7):timeoutMs 语义 = 「无数据进展的最长等待」，每收到 chunk 重置
  let timer = setTimeout(() => controller.abort(), timeoutMs)
  const resetIdleTimer = () => {
    clearTimeout(timer)
    timer = setTimeout(() => controller.abort(), timeoutMs)
  }
  let lastReported = -1
  try {
    const headers = buildResourceHeaders(url)
    if (baseOffset > 0) headers.Range = `bytes=${baseOffset}-`
    const resp = await fetch(url, {
      headers,
      signal: controller.signal,
      redirect: 'follow',
    })
    if (resp.status === 416 && baseOffset > 0) {
      // part 已是完整文件(上次在 rename 前中断)→ 直接收尾。
      // rename 失败(目标被杀软/播放器锁住)必须 throw 走失败重试,静默吞掉会按
      // 成功计数但 destAbs 不存在(2026-09 审查 P2-2)
      clearTimeout(timer)
      await fsp.rename(tmp, destAbs)
      return baseOffset
    }
    if (!resp.ok || !resp.body) throw new Error(`HTTP ${resp.status}`)
    if (baseOffset > 0 && resp.status !== 206) baseOffset = 0

    const rangeLen = Number(resp.headers.get('content-length')) || 0
    const total = rangeLen > 0 ? baseOffset + rangeLen : 0

    let bytes = baseOffset
    const counter = new Transform({
      transform(chunk, _enc, cb) {
        bytes += chunk.length
        resetIdleTimer()
        // 进度推送(2026-09 审计 3.1):每 ≥256KB 推一次,渲染层 music-download.ts 按 token 过滤。
        if (sender && !sender.isDestroyed() && bytes - lastReported >= 256 * 1024) {
          lastReported = bytes
          try { sender.send('zplayer-cache:download-progress', { token, received: bytes, total }) } catch { /* noop */ }
        }
        cb(null, chunk)
      },
    })
    await pipeline(
      Readable.fromWeb(resp.body),
      counter,
      fs.createWriteStream(tmp, baseOffset > 0 ? { flags: 'a' } : {}),
    )
    try { sender?.send('zplayer-cache:download-progress', { token, received: bytes, total: bytes }) } catch { /* noop */ }
    await fsp.rename(tmp, destAbs)
    return bytes
  } catch (e) {
    // 用户取消(abort)恒保留 .part 供下次续传;其余失败仅 keepPart（视频 VOD opt-in）
    // 时保留 —— 保守删除防上游内容变化拼接坏文件（音乐签名 URL 轮换的默认防线）
    if (!controller.signal.aborted && !keepPart) await fsp.rm(tmp, { force: true }).catch(() => {})
    throw e
  } finally {
    clearTimeout(timer)
    activeDownloads.delete(token)
  }
}
