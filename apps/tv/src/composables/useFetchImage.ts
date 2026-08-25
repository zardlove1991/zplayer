import { computed, shallowReactive, type Ref } from 'vue'
import { fetchResourceAsDataUrl, proxyResourceUrl, shouldUseNativeImageFetch } from '@/api/http'

const IMAGE_CACHE_MAX = 300
const imageCache = shallowReactive(new Map<string, string>())

function ensureLoaded(url: string): void {
  if (!url || imageCache.has(url)) return
  imageCache.set(url, url)

  if (imageCache.size > IMAGE_CACHE_MAX) {
    const drop = Math.floor(IMAGE_CACHE_MAX / 3)
    let count = 0
    for (const key of imageCache.keys()) {
      imageCache.delete(key)
      if (++count >= drop) break
    }
  }

  void fetchResourceAsDataUrl(url).then((dataUrl) => {
    imageCache.set(url, dataUrl || url)
  })
}

export function resolveImageSrc(url: string | undefined | null): string {
  const value = url || ''
  if (!value || !shouldUseNativeImageFetch(value)) return proxyResourceUrl(value)
  ensureLoaded(value)
  return imageCache.get(value) || value
}

export function useFetchImage(source: () => string | undefined | null): { src: Ref<string> } {
  const src = computed(() => resolveImageSrc(source()))
  return { src }
}
