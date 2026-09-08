import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { EpgProgram } from '../types'
// 2026-09 审计 2.1:EPG 解析走修复版 xmltvParser(属性乱序/无时区/+08:00 兼容),
// iptvParser.ts 的旧 parseEpg 被安全钩子拦住无法原地修,收敛后切回。
import { parseEpg } from '../xmltvParser'
import { http, getStorageSync, setStorageSync } from '../../core'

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
  const loadVersion = ref(0)

  async function ensureLoaded(epgUrl: string) {
    if (!epgUrl) return
    // 同一个 URL 已加载完就不再拉
    if (epgUrl === currentEpgUrl.value && programs.value.length > 0) return
    const version = ++loadVersion.value
    currentEpgUrl.value = epgUrl
    programs.value = []

    // 1. 尝试 storage 缓存
    try {
      const cached = getStorageSync<EpgCacheEntry>(CACHE_KEY_PREFIX + hashUrl(epgUrl))
      if (cached && cached.url === epgUrl && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
        if (version !== loadVersion.value) return
        programs.value = cached.programs
        lastFetchedAt.value = cached.fetchedAt
        return
      }
    }
    catch {
      // storage 读失败，跳过缓存
    }

    // 2. fetch + parse
    loading.value = true
    error.value = null
    try {
      const resp = await http<string>({ url: epgUrl })
      if (version !== loadVersion.value) return
      const parsed = parseEpg(resp.data)
      programs.value = parsed
      lastFetchedAt.value = Date.now()
      // 3. 写缓存（失败静默）。超大节目单按**频道轮转**截断缓存条数:APP 端单 key 约
      // 1MB 限额,几万条节目必然写失败白占序列化开销;运行时列表仍是全量。
      // parseEpg 输出是文档顺序(按频道分组),直接 slice 会偏向靠前频道,重启后尾部
      // 频道 EPG 静默消失 6 小时(2026-09 审查 P1-2) —— 每频道保底均摊配额
      const MAX_CACHED_PROGRAMS = 2000
      let cachedPrograms = parsed
      if (parsed.length > MAX_CACHED_PROGRAMS) {
        const byChannel = new Map<string, EpgProgram[]>()
        for (const p of parsed) {
          const list = byChannel.get(p.channelId)
          if (list) list.push(p)
          else byChannel.set(p.channelId, [p])
        }
        const perChannel = Math.max(1, Math.floor(MAX_CACHED_PROGRAMS / Math.max(byChannel.size, 1)))
        cachedPrograms = []
        for (const list of byChannel.values()) {
          cachedPrograms.push(...list.slice(0, perChannel))
          if (cachedPrograms.length >= MAX_CACHED_PROGRAMS) break
        }
      }
      try {
        setStorageSync(CACHE_KEY_PREFIX + hashUrl(epgUrl), {
          url: epgUrl,
          fetchedAt: lastFetchedAt.value,
          programs: cachedPrograms,
        })
      }
      catch {
        // quota 超限等，不影响使用
      }
    }
    catch (e: any) {
      if (version === loadVersion.value) {
        error.value = e?.message || 'EPG 加载失败'
      }
      // 不抛错，频道列表仍可用
    }
    finally {
      if (version === loadVersion.value) loading.value = false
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

  /**
   * 当前正在播的节目 Map（O(1) lookup）。
   * 每次调用重新构建 Map（500 频道 5000 节目 ~1ms，可接受）。
   *
   * 用法：在 computed 里调用，依赖 nowTick 实现 60s 自动更新。
   */
  function indexedByChannel(): Map<string, EpgProgram | undefined> {
    const map = new Map<string, EpgProgram | undefined>()
    const now = Date.now()
    // 单次遍历取每个 channelId 的「正在播」节目
    for (const p of programs.value) {
      if (p.start <= now && p.end > now) {
        const existing = map.get(p.channelId)
        if (!existing || p.start > existing.start) {
          map.set(p.channelId, p)
        }
      }
    }
    return map
  }

  /**
   * 返回某频道某天的所有节目，按 start 升序。
   *
   * @param channelId - 频道 ID（XMLTV channel="" / m3u tvg-id）
   * @param date - 默认今天（本地时区）
   */
  function programsOf(channelId: string, date?: Date): EpgProgram[] {
    if (!channelId) return []
    const d = date || new Date()
    const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
    const dayEnd = dayStart + 24 * 60 * 60 * 1000
    return programs.value
      .filter(p => p.channelId === channelId && p.end > dayStart && p.start < dayEnd)
      .sort((a, b) => a.start - b.start)
  }

  function progress(program: EpgProgram | undefined): number {
    if (!program) return 0
    const now = Date.now()
    if (now <= program.start) return 0
    if (now >= program.end) return 1
    return (now - program.start) / (program.end - program.start)
  }

  function clear() {
    loadVersion.value++
    programs.value = []
    currentEpgUrl.value = ''
    lastFetchedAt.value = 0
    error.value = null
    loading.value = false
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
    indexedByChannel,
    programsOf,
    clear,
  }
})
