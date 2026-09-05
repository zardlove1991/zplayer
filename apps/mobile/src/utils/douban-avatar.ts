// apps/mobile/src/utils/douban-avatar.ts
// 豆瓣短评头像防盗链解析（APP 端）。
//
// 根因（2026-09-05 curl 实测）：doubanio.com 图床是「反向」防盗链——带任意 Referer（连第三方域）
// 都返回 200，不带 Referer 直接 418（13 字节非图片 body）。两端表现分叉：
//   - H5：模板 proxyResourceUrl 包 /__proxy/，vite 中间件对 doubanio.com 注入 Referer
//     （apps/mobile/vite.config.ts corsProxyPlugin doubanio 分支）→ 正常。
//   - APP：原生 <image> 直连加载不带 Referer → 418 → @error 把头像清空 → 全部只剩「豆」占位。
//
// 下载通道选型：用 uni.request（原生栈 + responseType:'arraybuffer' + header 自定义 Referer）
// 拉二进制 → uni.arrayBufferToBase64 转 data URL 直接喂 <image>。
// 不用 uni.downloadFile + 本地路径：其 header 走 plus.downloader 通道，自定义 header 是否送达
// 无先例可依（uni 原生栈丢自定义 header 有前科，如 Android 丢 User-Agent 的 DCloud #68308）；
// 而 uni.request 带 Referer 在本仓库已被验证（m.douban.com 短评 API 校验 Referer，APP 端一直能拉到数据）。
//
// 响应式要点：preloadDoubanAvatars 必须传页面里的响应式数组（doubanComments.value），
// 内部通过代理对象写回才会触发重渲染；写 API 返回的原始对象界面永远不更新（首版踩坑）。

import type { DoubanComment } from '@zplayer/shared/video'

/** doubanio 只校验「是否带了豆瓣 Referer」，任意豆瓣域都放行（与 vite 中间件 doubanio 分支同值） */
const DOUBAN_AVATAR_REFERER = 'https://www.douban.com/'
const DOWNLOAD_TIMEOUT_MS = 10000
/** 一页最多 20 条短评，分批请求，别一口气全压给原生网络栈 */
const POOL_SIZE = 4
/** data URL 会话缓存上限，超出整体清空（防长会话下内存无界增长；头像数据 URL 每张约 10-40KB） */
const CACHE_MAX = 200

/** 会话级缓存：远程 URL → data URL。同一头像跨详情页/翻页只请求一次 */
const dataUrlCache = new Map<string, string>()
/** 失败的 URL 也记下，避免同一坏地址在翻页/重进时反复重试 */
const failedUrls = new Set<string>()
/** 去重同一 URL 的并发请求（同用户多条短评） */
const inflight = new Map<string, Promise<string>>()

// #ifdef APP-PLUS
/** 看文件头识别图片类型，非图片 body（如 418 错误文本）直接判失败 */
function sniffImageMime(buf: ArrayBuffer): string {
  const b = new Uint8Array(buf, 0, Math.min(12, buf.byteLength))
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg'
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png'
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif'
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45) return 'image/webp'
  return ''
}

function downloadAvatar(url: string): Promise<string> {
  const cached = dataUrlCache.get(url)
  if (cached) return Promise.resolve(cached)
  if (failedUrls.has(url)) return Promise.resolve('')
  const pending = inflight.get(url)
  if (pending) return pending

  const task = new Promise<string>((resolve) => {
    uni.request({
      url,
      method: 'GET',
      header: { Referer: DOUBAN_AVATAR_REFERER },
      responseType: 'arraybuffer',
      timeout: DOWNLOAD_TIMEOUT_MS,
      success: (res) => {
        const buf = res.data as ArrayBuffer | null
        if (res.statusCode !== 200 || !buf || buf.byteLength < 64) {
          console.log(`[douban-avatar] fail HTTP ${res.statusCode} len=${buf?.byteLength ?? 0} ${url.slice(-48)}`)
          failedUrls.add(url)
          resolve('')
          return
        }
        const mime = sniffImageMime(buf)
        if (!mime) {
          console.log(`[douban-avatar] fail non-image body ${url.slice(-48)}`)
          failedUrls.add(url)
          resolve('')
          return
        }
        const dataUrl = `data:${mime};base64,${uni.arrayBufferToBase64(buf)}`
        if (dataUrlCache.size >= CACHE_MAX) dataUrlCache.clear()
        dataUrlCache.set(url, dataUrl)
        console.log(`[douban-avatar] ok ${(buf.byteLength / 1024).toFixed(1)}KB ${url.slice(-48)}`)
        resolve(dataUrl)
      },
      fail: (err) => {
        console.log(`[douban-avatar] fail request: ${err?.errMsg || 'unknown'} ${url.slice(-48)}`)
        failedUrls.add(url)
        resolve('')
      },
    })
  }).finally(() => inflight.delete(url))
  inflight.set(url, task)
  return task
}

async function preloadAll(targets: { user: DoubanComment['user'], url: string }[]): Promise<void> {
  for (let i = 0; i < targets.length; i += POOL_SIZE) {
    await Promise.all(targets.slice(i, i + POOL_SIZE).map(async (t) => {
      const dataUrl = await downloadAvatar(t.url)
      if (dataUrl) t.user.avatar = dataUrl
    }))
  }
}
// #endif

/**
 * APP 端预载短评头像。调用方必须传页面里的响应式数组（doubanComments.value），
 * 不能传接口返回的原始对象——内部靠代理写回触发重渲染。可重复调用（幂等）：
 * 已处理（占位中/已完成/已失败）的条目 avatar 非 http 开头，会被跳过。
 * 处理流程：同步把远程 URL 清空（原生 <image> 直连必 418，显示占位头像），
 * 再分批经 uni.request 转 data URL 写回。H5 无需处理（/__proxy/ 中间件补 Referer），整体为空操作。
 */
export function preloadDoubanAvatars(comments: DoubanComment[]): void {
  // #ifdef APP-PLUS
  const targets: { user: DoubanComment['user'], url: string }[] = []
  for (const c of comments) {
    const url = c.user?.avatar || ''
    if (!/^https?:\/\//i.test(url)) continue
    targets.push({ user: c.user, url })
    c.user.avatar = ''
  }
  if (targets.length) preloadAll(targets)
  // #endif
}
