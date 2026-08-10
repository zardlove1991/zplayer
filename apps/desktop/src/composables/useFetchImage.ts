import { ref, shallowReactive, watchEffect, type Ref } from 'vue'
import { fetchResourceAsDataUrl, shouldUseIpc } from '@/api/http'

/**
 * 封面 / 头像等图片加载。
 *
 * 受限域名（如酷狗 imge.kugou.com）走 zplayer fetch → electron 主进程 IPC
 * （Node fetch）拉取并转 base64 data URL，绕开 Chromium <img> 直连的
 * DNS 失效 / 证书不匹配 / 防盗链问题（IPC 路径已带 UA/Referer + TLS 放行 + 代理）。
 * 其他域名保持 <img> 直连，保留 session cookie / DevTools 网络面板可见性。
 *
 * 两种用法：
 *   1. 单图：const { src } = useFetchImage(() => song.cover) → <img :src="src" />
 *   2. v-for 内联：:src="resolveImageSrc(item.cover)"（读响应式缓存，IPC 完成后自动重渲）
 */

/** url → data URL（受限域名经 IPC 拉取；失败/非 2xx 时回填原 url，避免重复请求）。 */
const imageCache = shallowReactive(new Map<string, string>())

function ensureLoaded(url: string): void {
  if (!url || imageCache.has(url) || !shouldUseIpc(url)) return
  imageCache.set(url, url) // 占位：先显示原图，并防止并发重复请求
  fetchResourceAsDataUrl(url).then((dataUrl) => {
    imageCache.set(url, dataUrl)
  })
}

/** 模板内联用法（v-for 等）：:src="resolveImageSrc(item.cover)" */
export function resolveImageSrc(url: string | undefined | null): string {
  const v = url || ''
  if (!v || !shouldUseIpc(v)) return v
  ensureLoaded(v)
  return imageCache.get(v) || v
}

/** 单图用法：const { src } = useFetchImage(() => song.cover) → <img :src="src" /> */
export function useFetchImage(source: () => string | undefined | null): { src: Ref<string> } {
  const src = ref(source() || '')
  watchEffect(() => {
    src.value = resolveImageSrc(source())
  })
  return { src }
}
