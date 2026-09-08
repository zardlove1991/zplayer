import { useVideoCacheStore } from '@/stores/video-cache'
import { htmlLocalIndexPath, m3u8LocalManifestPath } from '@/utils/cache-video'

export interface PlaybackSource {
  type: 'hls' | 'webview' | 'online'
  url: string
  source: 'cache' | 'online'
  entryKey?: string
}

// #ifdef APP-PLUS
declare const plus: any
/** 逻辑路径 → 播放器可用的 file:// URL。绝对公共路径直接前缀 file://，
 *  沙盒相对路径（_doc/...）走 convertLocalFileSystemURL。 */
function toFileUrl(localPath: string): string {
  return localPath.charAt(0) === '/' ? `file://${localPath}` : plus.io.convertLocalFileSystemURL(localPath)
}

/** 同步检查本地文件是否存在 —— 5s 超时,防止 plus.io hang。 */
function fileExists(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    const done = (ok: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(ok)
    }
    const timer = setTimeout(() => done(false), 5000)
    plus.io.resolveLocalFileSystemURL(
      path,
      () => done(true),
      () => done(false),
    )
  })
}
// #endif

/**
 * 播放源决策 —— 给 player/index.vue 在加载剧集时调用。
 *
 * 命中缓存 → 返回本地 file:// URL（带 type 区分 hls / webview）
 * 未命中 → 返回原始在线 URL
 *
 * partial 状态兜底：downloadM3U8 写 manifest 失败的 entry 落进 'partial'，
 * 但 segments 全部在硬盘。校验 manifest 文件存在则仍走 file://，
 * 缺失则降级为 online URL（行为兼容以前的 fallback）。
 */
export function useCachedVideoPlayer() {
  const store = useVideoCacheStore()

  async function resolve(siteId: string, videoId: string, epKey: string, onlineUrl: string): Promise<PlaybackSource> {
    // #ifdef APP-PLUS
    const entry = store.lookup(siteId, videoId, epKey)
    const allKeys = Object.keys(store.entries)
    console.log(`[cache-resolve] 查 ${siteId}::${videoId}::${epKey} 命中=${!!entry} status=${entry?.status || '-'} type=${entry?.type || '-'} seg=${entry?.downloadedSegments || 0}/${entry?.segmentCount || 0} 库${allKeys.length}条`)
    if (entry && (entry.status === 'completed' || entry.status === 'partial')) {
      store.touchAccess(siteId, videoId, epKey)
      const localPath = entry.type === 'm3u8'
        ? m3u8LocalManifestPath(entry.videoName, entry.videoId, entry.epIndex, entry.epName)
        : htmlLocalIndexPath(entry.videoName, entry.videoId, entry.epIndex, entry.epName)
      const exists = await fileExists(localPath)
      const goOnline = entry.status === 'partial' && !exists
      console.log(`[cache-resolve] fileExists=${exists} err=${entry.error || '(无)'} localPath=${localPath}`)
      // 诊断: 读 manifest 前 15 行 (华为播放器播不了, 看格式是否有问题)
      if (exists && entry.type === 'm3u8') {
        try {
          const BufferedReader = plus.android.importClass('java.io.BufferedReader')
          const InputStreamReader = plus.android.importClass('java.io.InputStreamReader')
          const FileInputStream = plus.android.importClass('java.io.FileInputStream')
          const reader = new BufferedReader(new InputStreamReader(new FileInputStream(localPath), 'UTF-8'))
          const lines: string[] = []
          let line = reader.readLine()
          while (line !== null && lines.length < 15) {
            lines.push(String(line))
            line = reader.readLine()
          }
          reader.close()
          console.log(`[cache-resolve] manifest 前${lines.length}行:\n${lines.join('\n')}`)
        }
        catch (e: any) {
          console.log(`[cache-resolve] 读 manifest 失败: ${e?.message || e}`)
        }
      }
      console.log(`[cache-resolve] 决策=${goOnline ? 'online(partial且无manifest)' : 'cache(file://)'}`)
      if (goOnline) {
        console.log(`[cache-resolve] → online: ${onlineUrl.slice(0, 120)}`)
        return { type: 'hls', url: onlineUrl, source: 'online' }
      }
      const fileUrl = toFileUrl(localPath)
      console.log(`[cache-resolve] → cache file://: ${fileUrl}`)
      return {
        type: entry.type === 'm3u8' ? 'hls' : 'webview',
        url: fileUrl,
        source: 'cache',
        entryKey: entry.key,
      }
    }
    const reason = entry ? `命中但status=${entry.status}非completed/partial` : '未命中'
    console.log(`[cache-resolve] ${reason} → online: ${onlineUrl.slice(0, 120)}`)
    console.log(`[cache-resolve] 库 keys: ${allKeys.join(' | ').slice(0, 400)}`)
    // #endif
    return { type: 'hls', url: onlineUrl, source: 'online' }
  }

  return { resolve }
}