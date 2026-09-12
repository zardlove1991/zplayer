/**
 * 喜马拉雅 adapter —— 桌面端节目库的免费听书源（RSS 播放档）。
 *
 * 端点契约（2026-09-12 live probe 实测）：
 * - 专辑元数据  GET revision/album/v1/simple?albumId=           匿名 ✅
 *               → data.albumPageMainInfo{albumTitle, cover, isPaid, isFinished,...}
 * - 曲目列表    GET revision/album/getTracksList?albumId=&pageNum=  匿名免签 ✅
 *               （注意：/v1/getTracksList 才要 webtk 签名且风控自动化环境，勿用）
 *               → data{trackTotalCount, tracks:[{index, trackId, title, isPaid, playCount}]}
 *               每页固定 30 条（pageSize 参数无效），pageNum 从 1 开始
 * - 播放直链    GET album/{albumId}.xml（iTunes RSS）→ <enclosure url>
 *               仅「开通播客分发」的专辑有 RSS（实测播客类全量有、普通专辑 204）；
 *               直链 302 → xmcdn CDN，<audio> 直连可播。
 *
 * 已知边界（2026-09 调研终判，详见会话记录）：
 * - baseInfo 播放接口对自动化环境综合风控（页面自身请求也 1001），免登录拿不到；
 * - 因此本 adapter 的播放走 RSS 直链回退：播客化专辑全量可听，
 *   未开放播客分发的专辑可浏览/订阅，播放时报明确错误。
 */

import type { AudioEpisode, AudioEpisodePage, AudioShow, AudioSourceKind, IAudioAdapter, IXimalayaAdapter } from '../types'
import { makeAudioId, parseAudioId } from '../types'
import { AudioAdapterBase } from './base'

const BASE = 'https://www.ximalaya.com'

/** 把 `ximalaya:<albumId>` 切出 albumId（照 lrts.ts bookIdFromId 模式）。 */
export function albumIdFromId(id: string): number {
  const parsed = parseAudioId(id)
  if (!parsed || parsed.kind !== 'ximalaya')
    throw new Error(`不是喜马拉雅专辑 id：${id}`)
  const albumId = Number(parsed.sourceId)
  if (!Number.isFinite(albumId) || albumId <= 0)
    throw new Error(`喜马拉雅专辑 id 缺少有效 albumId：${id}`)
  return albumId
}

/** 封面统一 https（喜马拉雅可能回 http:// 或协议相对 //）。 */
function normalizeCover(url: unknown): string {
  const s = String(url ?? '')
  if (s.startsWith('//'))
    return `https:${s}`
  if (s.startsWith('http://'))
    return `https://${s.slice(7)}`
  return s
}

/**
 * web 端曲目列表的时长/发布时间字段不全（仅 index/trackId/title/isPaid/playCount），
 * durationSec/pubDate 允许缺省；播放后 useAudioEngine 会拿到真实 duration。
 */
function trackToEpisode(t: any, showId: string): AudioEpisode | null {
  if (t?.trackId == null || t?.title == null)
    return null
  return {
    id: String(t.trackId),
    showId,
    title: String(t.title),
    // 时效直链走 fetchPlayUrl 现取，这里留空（types.ts AudioEpisode.audioUrl 约定）
    audioUrl: '',
    mimeType: 'audio/mp4',
    isVip: t.isPaid === true,
  }
}

export class XimalayaAdapter extends AudioAdapterBase implements IAudioAdapter, IXimalayaAdapter {
  readonly sourceKind: AudioSourceKind = 'ximalaya'

  async fetchShow(idOrUrl: string): Promise<AudioShow> {
    const albumId = albumIdFromId(idOrUrl)
    const d = JSON.parse(await this.fetchText(`${BASE}/revision/album/v1/simple?albumId=${albumId}`)) as any
    if (d?.ret !== 200)
      throw new Error(`喜马拉雅专辑信息返回异常 ret=${d?.ret}`)
    const main = d.data?.albumPageMainInfo ?? {}
    if (!main.albumTitle)
      throw new Error(`喜马拉雅专辑详情缺少元数据（前 120 字）：${JSON.stringify(d).slice(0, 120)}`)
    // 主播昵称多路径防御（实测 albumPageMainInfo.anchorName；其他版本字段位置有差异）
    const author = String(
      main.anchorName
      ?? d.data?.userInfo?.userInfo?.nickName
      ?? d.data?.anchorInfo?.anchorInfo?.nickName
      ?? '',
    )
    const category = String(d.data?.albumPageMainInfo?.categoryName ?? d.data?.metaInfo?.categoryName ?? '')
    return {
      id: makeAudioId('ximalaya', albumId),
      sourceKind: 'ximalaya',
      feedUrl: '',
      title: String(main.albumTitle),
      author,
      cover: normalizeCover(main.cover),
      description: d.data?.albumPageMainInfo?.detailRichIntro
        ? String(d.data.albumPageMainInfo.detailRichIntro).replace(/<[^>]+>/g, '')
        : undefined,
      category: category || undefined,
      medium: /有声书|小说|广播剧|文学/.test(category) ? 'audiobook' : 'podcast',
      lastFetchedAt: Date.now(),
    }
  }

  async fetchEpisodes(idOrUrl: string, pageNum = 1): Promise<AudioEpisodePage> {
    const albumId = albumIdFromId(idOrUrl)
    // 非 v1 端点：免签名、可匿名翻全页；每页固定 30 条（pageSize 参数无效，不传）
    const d = JSON.parse(await this.fetchText(`${BASE}/revision/album/getTracksList?albumId=${albumId}&pageNum=${pageNum}`)) as any
    if (d?.ret !== 200)
      throw new Error(`喜马拉雅曲目列表返回异常 ret=${d?.ret}`)
    const showId = makeAudioId('ximalaya', albumId)
    const rawTracks = Array.isArray(d.data?.tracks) ? d.data.tracks : []
    const episodes = rawTracks
      .map((t: any) => trackToEpisode(t, showId))
      .filter((e: AudioEpisode | null): e is AudioEpisode => e !== null)
    const total = Number(d.data?.trackTotalCount) || episodes.length
    const hasMore = pageNum * 30 < total
    return { episodes, total, hasMore }
  }

  /**
   * 单集播放直链：album RSS → 该 trackId 的 <enclosure url>。
   * RSS 是喜马拉雅官方播客分发通道，直链无签名无时效（302 → xmcdn CDN）。
   * 未开放播客分发的专辑 RSS 为 204/空 → 明确报错（不硬闯 baseInfo 风控）。
   */
  async fetchPlayUrl(episode: AudioEpisode): Promise<string> {
    const parsed = parseAudioId(episode.showId)
    if (parsed?.kind !== 'ximalaya')
      throw new Error(`单集不属于喜马拉雅：${episode.showId}`)
    const albumId = parsed.sourceId
    const xml = await this.fetchText(`${BASE}/album/${albumId}.xml`)
    if (!/<item>/i.test(xml))
      throw new Error('该专辑未开放播客分发（无 RSS 直链），暂不支持播放')
    // guid 形如 xmly_track_<trackId>；宽松匹配 item 块内 enclosure url
    const items = xml.split(/<item>/i).slice(1)
    for (const item of items) {
      const guid = item.match(/<guid>([^<]*)<\/guid>/i)?.[1] ?? ''
      if (guid !== `xmly_track_${episode.id}`)
        continue
      const url = item.match(/<enclosure[^>]*url="([^"]+)"/i)?.[1]
      if (url)
        return normalizeCover(url.replace(/&amp;/g, '&'))
    }
    throw new Error('该单集不在 RSS 直链中（可能为 VIP 专属或已下架）')
  }
}
