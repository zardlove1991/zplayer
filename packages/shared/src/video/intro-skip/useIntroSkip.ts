// packages/shared/src/video/intro-skip/useIntroSkip.ts
// 协调层：三级降级（aniskip 集级 > behavior 番级 > 全局默认值）+ fire-and-forget 解析链。
import { useIntroSkipStore } from '../stores/intro-skip'
import { normalizeTitle } from '../utils/title-normalize'
import { buildSkipPlan, type IntroSkipPlan } from './plan'
import { buildAniskipUrl, parseAniskipResponse, type AniskipResponse } from './aniskip'
import { resolveMalIdForTitle } from './resolve'
import { usePlayerStore } from '../stores/player'
import { useSettingStore } from '../stores/setting'
import { http, proxyUrl } from '../../core'

/** 整链安全网：解析链 fire-and-forget，15s 必须放弃（spec §4.1）。 */
const RESOLVE_TIMEOUT = 15_000
const ANISKIP_TIMEOUT = 8_000

/** 同一观看会话内每集只尝试一次（跨会话可重试网络抖动）。 */
const attempted = new Set<string>()

export function useIntroSkip() {
  const store = useIntroSkipStore()
  const player = usePlayerStore()
  const setting = useSettingStore()

  /** 三级降级：aniskip 集级 > behavior 番级 > 全局默认值。 */
  function getPlan(filmName: string, episode: number, duration: number): IntroSkipPlan {
    const { id } = normalizeTitle(filmName)
    if (!id) return { source: null }
    return buildSkipPlan(store.getSkip(id), episode, duration, {
      skipHeadSeconds: player.skipHeadSeconds,
      skipEndSeconds: player.skipEndSeconds,
    })
  }

  /** 该番是否已有逐片数据（决定兜底教学按钮是否显示）。 */
  function hasPerFilmData(filmName: string, episode: number): boolean {
    const { id } = normalizeTitle(filmName)
    if (!id) return false
    const item = store.getSkip(id)
    if (!item) return false
    if ((item.head != null && item.head > 0) || (item.tail != null && item.tail > 0)) return true
    return !!(item.episodes?.[episode]?.op || item.episodes?.[episode]?.ed)
  }

  /**
   * fire-and-forget 主入口：malId 缓存命中则只剩 AniSkip 一跳，否则跑完整解析链。
   * 结果写 store 持久化；任一跳失败静默返回 null（spec §4.6）。
   * 切集作废由调用方（Player.vue 用 skipSession 比对）负责，store 写入幂等无害。
   */
  async function fetchIntervals(filmName: string, episode: number): Promise<IntroSkipPlan | null> {
    const { id, title, season } = normalizeTitle(filmName)
    if (!id) return null
    const baseUrl = (setting.aniskipBaseUrl || '').trim()
    if (!baseUrl) return null // 留空 = 禁用外部查询
    const attemptKey = `${id}|ep${episode}`
    if (attempted.has(attemptKey)) return null
    attempted.add(attemptKey)

    const item = store.getSkip(id)
    if (item?.episodes?.[episode]) return null // 已有本集数据（含空区间落档）

    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        (async () => {
          let malId = item?.malId ?? null
          if (malId == null) {
            malId = await resolveMalIdForTitle({ name: title }, season)
            if (malId == null) {
              console.warn('[intro-skip] 片名解析失败（静默降级）:', filmName)
              return null
            }
          }
          const res = await http<AniskipResponse>({
            url: proxyUrl(buildAniskipUrl(baseUrl, malId, episode)),
            method: 'GET',
            timeout: ANISKIP_TIMEOUT,
          })
          const data = parseAniskipResponse(res.data)
          store.setAniskip(id, malId, episode, data ?? { fetchedAt: Date.now() })
          if (!data) return null
          return { op: data.op, ed: data.ed, source: 'aniskip' as const }
        })(),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => {
            console.warn('[intro-skip] 解析链 15s 超时，放弃')
            resolve(null)
          }, RESOLVE_TIMEOUT)
        }),
      ])
    } catch (e) {
      console.warn('[intro-skip] 查询失败（静默降级）:', e)
      return null
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  /** behavior 显式记录：只更新传入字段（先学片尾再点片头不清 tail）。 */
  function recordBehavior(filmName: string, head?: number, tail?: number) {
    const { id } = normalizeTitle(filmName)
    if (!id) return
    store.setBehavior(id, head, tail)
  }

  return { getPlan, hasPerFilmData, fetchIntervals, recordBehavior, store }
}
