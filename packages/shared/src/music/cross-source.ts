import type { IMusicAdapter, MusicQuality, MusicSong } from './adapters/types'
import { getMusicAdapter } from './adapters/factory'
import { buildSearchKeyword, matchSong } from './match'

/**
 * 换源优先级：华语流行场景按「曲库大小 × 免费可播率 × 音频质量」排定，
 * 传统音乐源在前，B 站（视频提取音频，质量/匹配差）最后兜底。
 * QQ 通常作为原源不在列；原源命中列表中某源时换源会自动跳过它。
 */
export const FALLBACK_PRIORITY = ['kuwo', 'kugou', 'migu', 'netease', 'qianqian', 'bilibili']

/** 跨源兜底命中结果：实际用来播放的同名歌 + 流地址 */
export interface CrossSourceFallback {
  song: MusicSong
  url: string
  /** 兜底源带出的均衡元数据（仅兜底源实现 getStreamInfo 且返回 gain 时有值） */
  gainInfo?: { gain?: number, peak?: number }
}

/**
 * 跨源换源：用「歌名 + 歌手」在其他源搜同名歌，按 FALLBACK_PRIORITY 顺序
 * 返回第一个能拿到播放地址的，供两端播放链（desktop useMusicPlayer /
 * mobile useMusic / tv useMusicPlayer）与下载链共用。
 *
 * 搜索全部并发发出，但选中严格按优先级顺序——低优先级源先返回也不会被
 * 抢先选中。收编（2026-10 C9）前 desktop/TV 是「竞速先答先赢」的漂移版，
 * 会无视优先级表选到先响应的劣质源；本实现为 mobile 基准语义。
 *
 * 返回 null = 所有候选源都拿不到地址（调用方决定提示与降级）。
 *
 * @param opts.getAdapter 适配器查找（默认 getMusicAdapter），测试注入用
 */
export async function tryCrossSource(
  song: MusicSong,
  quality: MusicQuality,
  opts: { getAdapter?: (source: string) => IMusicAdapter | undefined } = {},
): Promise<CrossSourceFallback | null> {
  const lookup = opts.getAdapter ?? getMusicAdapter
  // 合集项不参与跨源：合集标题太宽泛（如「周杰伦 100 首精选合集」），
  // 跨源匹配无意义且会被错误换源到无关歌曲
  if (song.isCollection) return null
  if (!song.title) return null
  const keyword = buildSearchKeyword(song)

  // 按优先级取候选源（排除原源），并发搜索；Promise.all 保持输入顺序，
  // 故下方遍历仍是优先级顺序——即便低优先级源先返回也不会被抢先选中
  const adapters = FALLBACK_PRIORITY
    .map(src => lookup(src))
    .filter((ad): ad is IMusicAdapter => !!ad && ad.source !== song.source)

  const searched = await Promise.all(
    adapters.map(async (ad) => {
      try {
        return { adapter: ad, songs: await ad.search(keyword) }
      }
      catch {
        return null
      }
    }),
  )

  // 按优先级顺序逐源匹配并取地址，第一个成功即返回
  for (const r of searched) {
    if (!r || !r.songs.length) continue
    // B 站走宽松匹配（接受 UP 主自制/翻唱），其它源严格匹配
    const match = matchSong(r.songs, song, r.adapter.source !== 'bilibili')
    if (!match) continue
    // gainInfo 逐候选重置：前一轮候选设置了 gain 但没拿到 URL 时不能泄漏到命中结果
    let gainInfo: { gain?: number, peak?: number } | undefined
    try {
      const url = await (r.adapter.getStreamInfo
        ? r.adapter.getStreamInfo(match.id, quality).then((info) => {
            if (info?.gain != null)
              gainInfo = { gain: info.gain, peak: info.peak }
            return info?.url || ''
          })
        : r.adapter.getStreamUrl(match.id, quality))
      if (url)
        return { song: { ...match }, url, gainInfo }
    }
    catch {}
  }
  return null
}
