import { ref, shallowReactive, watchEffect, type Ref } from 'vue'
import { fetchResourceAsDataUrl, shouldUseIpc } from '@/api/http'

/**
 * 封面 / 头像等图片加载。
 *
 * IPC 域名（localhost / 127.0.0.1 等受限地址）走 electron 主进程 fetch →
 * base64 data URL，绕开 Chromium 直连限制。外部域名（酷狗、网易云等）保持
 * <img> 直连，Electron 完整 Chromium 不受 CORS / DNS / 防盗链困扰。
 *
 * 两种用法：
 *   1. 单图：const { src } = useFetchImage(() => song.cover) → <img :src="src" />
 *   2. v-for 内联：:src="resolveImageSrc(item.cover)"（读响应式缓存，IPC 完成后自动重渲）
 */

/** url → data URL（IPC 域名经主进程拉取；失败/非 2xx 时回填原 url，避免重复请求）。 */
const IMAGE_CACHE_MAX = 300
const imageCache = shallowReactive(new Map<string, string>())

function ensureLoaded(url: string): void {
  if (!url || imageCache.has(url) || !shouldUseIpc(url)) return
  imageCache.set(url, url) // 占位：先显示原图，并防止并发重复请求
  // 简易淘汰：超过上限时清空旧条目（base64 data URL 每条 ~27KB，避免内存只增不减）
  if (imageCache.size > IMAGE_CACHE_MAX) imageCache.clear()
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
