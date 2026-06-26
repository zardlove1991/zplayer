import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { EpgProgram } from '@/types/iptv'
import { parseXmltv } from '@/utils/iptvParser'
import { http } from '@/api/http'

const CACHE_KEY_PREFIX = 'iptv_epg_cache_'
const CACHE_TTL_MS = 6 * 60 * 60 * 1000 // 6 小时

interface EpgCacheEntry {
  url: string
  fetchedAt: number
  programs: EpgProgram[]
}

function hashUrl(url: string): string {
  // 简单稳定 hash：去非字母数字字符后取末尾 32 字符
  return url.replace(/[^a-zA-Z0-9]/g, '').slice(-32)
}

export const useEpgStore = defineStore('epg', () => {
  const programs = ref<EpgProgram[]>([])
  const loading = ref(false)
  const error = ref<string | null>(null)
  const currentEpgUrl = ref<string>('')
  const lastFetchedAt = ref<number>(0)

  async function ensureLoaded(epgUrl: string) {
    if (!epgUrl) return
    // 同一个 URL 已加载完就不再拉
    if (epgUrl === currentEpgUrl.value && programs.value.length > 0) return
    currentEpgUrl.value = epgUrl

    // 1. 尝试 localStorage 缓存
    try {
      const cached = uni.getStorageSync<EpgCacheEntry>(CACHE_KEY_PREFIX + hashUrl(epgUrl))
      if (cached && cached.url === epgUrl && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
        programs.value = cached.programs
        lastFetchedAt.value = cached.fetchedAt
        return
      }
    }
    catch {
      // localStorage 读失败，跳过缓存
    }

    // 2. fetch + parse
    loading.value = true
    error.value = null
    try {
      const resp = await http<string>({ url: epgUrl })
      const parsed = parseXmltv(resp.data)
      programs.value = parsed
      lastFetchedAt.value = Date.now()
      // 3. 写缓存（失败静默）
      try {
        uni.setStorageSync(CACHE_KEY_PREFIX + hashUrl(epgUrl), {
          url: epgUrl,
          fetchedAt: lastFetchedAt.value,
          programs: parsed,
        })
      }
      catch {
        // quota 超限等，不影响使用
      }
    }
    catch (e: any) {
      error.value = e?.message || 'EPG 加载失败'
      // 不抛错，频道列表仍可用
    }
    finally {
      loading.value = false
    }
  }

  function currentProgram(channelId: string): EpgProgram | undefined {
    if (!channelId) return undefined
    const now = Date.now()
    return programs.value.find(p => p.channelId === channelId && p.start <= now && p.end > now)
  }

  function nextProgram(channelId: string): EpgProgram | undefined {
    if (!channelId) return undefined
    const now = Date.now()
    return programs.value.find(p => p.channelId === channelId && p.start > now)
  }

  function progress(program: EpgProgram | undefined): number {
    if (!program) return 0
    const now = Date.now()
    if (now <= program.start) return 0
    if (now >= program.end) return 1
    return (now - program.start) / (program.end - program.start)
  }

  function clear() {
    programs.value = []
    currentEpgUrl.value = ''
    lastFetchedAt.value = 0
    error.value = null
  }

  return {
    programs,
    loading,
    error,
    currentEpgUrl,
    lastFetchedAt,
    ensureLoaded,
    currentProgram,
    nextProgram,
    progress,
    clear,
  }
})
