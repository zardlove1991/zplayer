import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { EpgProgram } from '../types'
// 2026-09 审计 2.1:EPG 解析走修复版 xmltvParser(属性乱序/无时区/+08:00 兼容),
// iptvParser.ts 的旧 parseEpg 被安全钩子拦住无法原地修,收敛后切回。
// parseEpgChannelNames/normalizeChannelName:tvg-id 与 EPG channel id 对不上时的
// 次级匹配链路(2026-09-19,51zmt e.xml 实测 tvg-id="CCTV-1" 严格匹配 0 条)。
import { decodeEpgText, normalizeChannelName, parseEpg, parseEpgChannelNames } from '../xmltvParser'
import { http, getStorageSync, removeStorageSync, setStorageSync } from '../../core'

const CACHE_KEY_PREFIX = 'iptv_epg_cache_'
const CACHE_TTL_MS = 6 * 60 * 60 * 1000 // 6 小时

/**
 * 缓存分片元数据。节目本体按「一频道一 key」分片存（每片仅几 KB）：
 * 旧单 key 全量写会撞 APP 端 1MB 单 key 限额，靠每频道截断续命后跨天就出大事 ——
 * 截下来的 19 条全是昨天，缓存命中的会话里「今天」节目单整单为空
 * （2026-09-20 实测复现，即「昨天有节目单今天没了」）。channelIds 缺失
 * = 旧格式缓存，整体视为失效重新拉取。
 */
interface EpgCacheMeta {
  url: string
  fetchedAt: number
  nameIndex?: Record<string, string>
  channelIds: string[]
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
  // normalize(EPG display-name) → EPG channelId;查询时的次级匹配索引
  const nameIndex = ref<Record<string, string>>({})
  // 已落地的 EPG channelId 集合(非响应式:查询都是方法调用,不进模板依赖)
  let channelKeySet = new Set<string>()

  function applyPrograms(list: EpgProgram[], index: Record<string, string>) {
    programs.value = list
    nameIndex.value = index
    channelKeySet = new Set(list.map(p => p.channelId))
  }

  /**
   * m3u tvg-id → EPG channelId 解析:直查命中优先(两边 id 一致的源零开销),
   * miss 后按归一化 tvg-id 查 display-name 别名索引。别名必须指向真实存在的
   * 频道才采用,否则原样返回(保持旧行为:查不到就是查不到)。
   */
  function resolveChannelKey(key: string): string {
    if (!key) return ''
    if (channelKeySet.has(key)) return key
    const alias = nameIndex.value[normalizeChannelName(key)]
    return alias && channelKeySet.has(alias) ? alias : key
  }

  async function ensureLoaded(epgUrl: string) {
    if (!epgUrl) return
    // 同一个 URL 已加载完就不再拉
    if (epgUrl === currentEpgUrl.value && programs.value.length > 0) return
    const version = ++loadVersion.value
    currentEpgUrl.value = epgUrl
    programs.value = []

    // 1. 尝试 storage 缓存（meta + 每频道分片；任一分片读不到即整体失效重拉）。
    //    channelIds / nameIndex 缺失 = 旧格式缓存，直接视为失效。
    const metaKey = CACHE_KEY_PREFIX + hashUrl(epgUrl)
    try {
      const meta = getStorageSync<EpgCacheMeta>(metaKey)
      if (
        meta && meta.url === epgUrl && meta.nameIndex && Array.isArray(meta.channelIds)
        && Date.now() - meta.fetchedAt < CACHE_TTL_MS
      ) {
        if (version !== loadVersion.value) return
        const cached: EpgProgram[] = []
        let broken = false
        for (const chId of meta.channelIds) {
          const list = getStorageSync<EpgProgram[]>(`${metaKey}_${chId}`)
          if (Array.isArray(list)) cached.push(...list)
          else { broken = true; break }
        }
        if (!broken && cached.length > 0) {
          applyPrograms(cached, meta.nameIndex)
          lastFetchedAt.value = meta.fetchedAt
          return
        }
      }
    }
    catch {
      // storage 读失败，跳过缓存
    }

    // 2. fetch + parse
    loading.value = true
    error.value = null
    try {
      // 统一按二进制拉取：gz 靠 decodeEpgText 的 1f 8b 魔数嗅探，与 URL 扩展名无关——
      // 无扩展名的 gz 端点走文本路径会把压缩字节按文本解码 → 整单静默为空。
      // （文本路径的 GBK 探测只覆盖 desktop IPC 受限域名，EPG 源不走 IPC；
      //  GBK XML 由 decodeEpgText 的 XML 声明嗅探兜底。）
      // 大载荷显式放宽超时（各端默认 12-15s 对 .xml 文本够用，gz 常见数 MB～数十 MB）。
      // maxBodyBytes 显式 64MiB：Tauri Rust 桥缺省收窄 8MiB，EPG gz 大载荷按真实形态 opt-in（P4 窄化）
      const resp = await http<ArrayBuffer | Uint8Array>({ url: epgUrl, responseType: 'arraybuffer', timeout: 60_000, maxBodyBytes: 64 * 1024 * 1024 })
      if (version !== loadVersion.value) return
      // 一次解压，两个解析器复用（几十 MB 的 gz 不该解两遍）
      const text = decodeEpgText(resp.data)
      const parsed = parseEpg(text)
      const names = parseEpgChannelNames(text)
      applyPrograms(parsed, names)
      lastFetchedAt.value = Date.now()
      // 3. 写缓存（失败静默）。按频道分片全量保存、不截断 —— 旧单 key 方案为躲
      //    APP 1MB 限额截到每频道 19 条，跨天后缓存命中的「今天」节目单整单为空
      //    （2026-09-20 实测复现）。meta 最后写：中途失败时旧 meta 仍是失效格式，
      //    读路径会走重新拉取。
      try {
        const byChannel = new Map<string, EpgProgram[]>()
        for (const p of parsed) {
          const list = byChannel.get(p.channelId)
          if (list) list.push(p)
          else byChannel.set(p.channelId, [p])
        }
        const oldMeta = getStorageSync<EpgCacheMeta>(metaKey)
        const channelIds: string[] = []
        for (const [chId, list] of byChannel) {
          setStorageSync(`${metaKey}_${chId}`, list)
          channelIds.push(chId)
        }
        setStorageSync(metaKey, {
          url: epgUrl,
          fetchedAt: lastFetchedAt.value,
          nameIndex: names,
          channelIds,
        })
        // 重新同步后频道清单可能变化，清掉不再存在的旧分片
        if (oldMeta?.channelIds) {
          for (const chId of oldMeta.channelIds) {
            if (!byChannel.has(chId)) removeStorageSync(`${metaKey}_${chId}`)
          }
        }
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
    const key = resolveChannelKey(channelId)
    const now = Date.now()
    return programs.value.find(p => p.channelId === key && p.start <= now && p.end > now)
  }

  function nextProgram(channelId: string): EpgProgram | undefined {
    if (!channelId) return undefined
    const key = resolveChannelKey(channelId)
    const now = Date.now()
    return programs.value.find(p => p.channelId === key && p.start > now)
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
   * @param channelId - 频道 ID（m3u tvg-id；与 XMLTV channel="" 对不上时按
   *   归一化 display-name 次级解析，见 resolveChannelKey）
   * @param date - 默认今天（本地时区）
   */
  function programsOf(channelId: string, date?: Date): EpgProgram[] {
    if (!channelId) return []
    const key = resolveChannelKey(channelId)
    const d = date || new Date()
    const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
    const dayEnd = dayStart + 24 * 60 * 60 * 1000
    return programs.value
      .filter(p => p.channelId === key && p.end > dayStart && p.start < dayEnd)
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
    applyPrograms([], {})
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
    resolveChannelKey,
    clear,
  }
})
