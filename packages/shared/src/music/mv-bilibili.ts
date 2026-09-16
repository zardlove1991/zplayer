// B 站 MV 兜底：网易云 MV 因风控（X-Real-IP 黑网段抽空 brs）/ VIP / 版权下架拿不到
// 直链时，按「歌手 + 歌名 + MV」搜 B 站视频，把最优匹配的播放直链包装成 MvDetail
// 返回。调用方（desktop MvPlayerModal / mobile music-mv 页）在源 adapter 失败后调用，
// 拿到 null 就维持原错误提示，本模块任何失败都不抛出（兜底不能把错误路径打穿）。
//
// 播放端 Referer 说明：B 站 CDN（bilivideo/akamaized/upgcxcode）强校验 Referer，
// desktop 由 Electron session 注入（electron/main.js setupCorsBypass/buildResourceHeaders），
// mobile H5 dev 由 /__proxy/ 注入（apps/mobile/vite.config.ts），APP 直链裸放是已知限制
// （与视频模块 B 站源同款）。因此这里返回的 URL 不带头字段，由各端传输层自行解决。

import { BILI_HEADERS, http, signedGet } from '@zplayer/shared/core'
import type { MvDetail } from './adapters/types'

/** B 站搜索结果条目（清洗 <em> 高亮标签后） */
export interface BilibiliMvCandidate {
  bvid: string
  title: string
  author: string
  pic: string
  /** 秒（搜索接口给的是 mm:ss 字符串，已换算） */
  duration: number
  play: number
}

const SEARCH_API = 'https://api.bilibili.com/x/web-interface/wbi/search/type'
const VIEW_API = 'https://api.bilibili.com/x/web-interface/view'
// platform=html5 + high_quality=1：匿名可拿合并 mp4（durl）直链，最高 720p；
// 不带这组参数匿名只给 480p 且部分稿件返回 dash（音视频分离，<video> 播不了）。
const PLAY_URL_HTML5_API = 'https://api.bilibili.com/x/player/playurl'
const PLAY_URL_WBI_API = 'https://api.bilibili.com/x/player/wbi/playurl'

/** B 站 playurl 返回的 quality 数值 → MvDetail.urls 的档位 key（与 netease 的 '480'/'720' 对齐） */
const QN_LABEL: Record<number, string> = { 16: '360', 32: '480', 64: '720', 74: '720', 80: '1080', 112: '1080', 116: '1080', 120: '4K' }

function stripEmTags(s: any): string {
  return String(s || '').replace(/<em[^>]*>/g, '').replace(/<\/em>/g, '')
}

/** mm:ss / h:mm:ss → 秒；解析失败返回 0 */
function parseDurationToSec(s: any): number {
  const parts = String(s || '').split(':').map(Number)
  if (!parts.length || parts.some(n => Number.isNaN(n))) return 0
  return parts.reduce((acc, n) => acc * 60 + n, 0)
}

/** 归一化用于 includes 匹配：去空白 + 小写（中文不受影响，英文歌名大小写差异抹平） */
function normalizeForMatch(s: string): string {
  return s.toLowerCase().replace(/\s+/g, '')
}

/** 命中即重罚的词：这些形态不是用户想看的「原版 MV」 */
const PENALTY_WORDS = ['翻唱', 'cover', '铃声', '伴奏', '教学', '钢琴版', '慢摇', 'dj版', 'reaction']

/**
 * 候选打分（纯函数，测试锁定）：题名含歌名 > 含歌手 > 标题带 MV > 播放量；
 * 翻唱/伴奏类重罚 -5（大于正向满值 +6 的对冲强度，保证带罚词的候选必沉到
 * 无罚词候选之下——哪怕它题名全命中，宁可要无关视频也不要翻唱）。
 * 分数只用于排序，不表示置信度。
 */
export function scoreBiliMvCandidate(c: { title: string, author: string }, songTitle: string, songArtist: string): number {
  const t = normalizeForMatch(c.title)
  const a = normalizeForMatch(c.author)
  const st = normalizeForMatch(songTitle)
  const sa = normalizeForMatch(songArtist)
  let score = 0
  if (st && t.includes(st)) score += 3
  if (sa && (t.includes(sa) || a.includes(sa))) score += 2
  if (t.includes('mv')) score += 1
  for (const w of PENALTY_WORDS) {
    if (t.includes(w)) score -= 5
  }
  return score
}

/** 搜索 B 站 MV 候选，按打分 + 播放量排序。搜索风控/失败返回空数组。 */
export async function searchBilibiliMvCandidates(songTitle: string, songArtist: string): Promise<BilibiliMvCandidate[]> {
  const keyword = [songArtist, songTitle, 'MV'].filter(Boolean).join(' ')
  const { data } = await signedGet<any>(SEARCH_API, { search_type: 'video', keyword, page: 1, order: 'totalrank' })
  if (data?.code !== 0) return []
  const items: any[] = data?.data?.result || []
  return items
    .map((it: any) => ({
      bvid: it.bvid || '',
      title: stripEmTags(it.title),
      author: it.author || '',
      pic: it.pic || '',
      duration: parseDurationToSec(it.duration),
      play: Number(it.play) || 0,
    }))
    .filter((c: BilibiliMvCandidate) => c.bvid)
    .sort((x: BilibiliMvCandidate, y: BilibiliMvCandidate) =>
      scoreBiliMvCandidate(y, songTitle, songArtist) - scoreBiliMvCandidate(x, songTitle, songArtist)
      || y.play - x.play,
    )
}

function upgradeHttps(url: string): string {
  return url.replace(/^http:/, 'https:')
}

/** 各阶段失败原因打到 console（桌面 DevTools / 移动 vconsole 可见），便于现场排查 */
function warnWhy(stage: string, detail?: unknown): void {
  try {
    console.warn(`[bili-mv-fallback] ${stage}`, detail ?? '')
  }
  catch { /* 诊断日志不影响主流程 */ }
}

/** 单个 bvid 取直链：优先 html5 匿名 mp4（≤720p），失败回退 wbi 接口（适配器同款 480p） */
async function fetchBiliMvUrl(bvid: string, cid: number): Promise<{ url: string, quality: number } | null> {
  // 路径 A：非 wbi playurl + platform=html5，返回 durl 合并 mp4
  try {
    const qs = `bvid=${encodeURIComponent(bvid)}&cid=${cid}&qn=64&platform=html5&high_quality=1`
    const { data } = await http<any>({ url: `${PLAY_URL_HTML5_API}?${qs}`, headers: BILI_HEADERS })
    const seg = data?.data?.durl?.[0]?.url
    if (typeof seg === 'string' && seg) {
      return { url: upgradeHttps(seg), quality: Number(data.data.quality) || 64 }
    }
  }
  catch { /* 落到路径 B */ }

  // 路径 B：wbi 签名 playurl（视频适配器同款，匿名稳定出 480p durl）
  try {
    const { data } = await signedGet<any>(PLAY_URL_WBI_API, { bvid, cid, qn: 32 })
    const seg = data?.data?.durl?.[0]?.url
    if (typeof seg === 'string' && seg) {
      return { url: upgradeHttps(seg), quality: Number(data.data.quality) || 32 }
    }
  }
  catch { /* 双路径都失败 → null */ }
  return null
}

/**
 * B 站 MV 兜底入口：搜索 → 选优 → 取流，包装成与 netease.getMvDetail 同形的 MvDetail。
 * 时长窗 ±150s 只做「优先级」而非硬门槛：top3 都超窗时仍取打分最高的候选（能看 > 严格匹配）。
 * 任何一步失败返回 null，调用方维持原错误提示。
 */
export async function getBilibiliMvFallback(song: { title: string, artist?: string, duration?: number }): Promise<MvDetail | null> {
  try {
    const title = String(song.title || '').trim()
    if (!title) {
      warnWhy('skip: 歌名为空')
      return null
    }
    const artist = String(song.artist || '').trim()

    const candidates = await searchBilibiliMvCandidates(title, artist)
    if (!candidates.length) {
      warnWhy('skip: B 站搜索无结果（或搜索被风控）', `${artist} ${title} MV`)
      return null
    }

    // 时长匹配只影响选择顺序：原版 MV 时长应与歌曲接近，但 top3 都不匹配时宁可用 top1
    const songDur = Number(song.duration) || 0
    const pool = candidates.slice(0, 3)
    const inWindow = songDur > 0
      ? pool.filter(c => c.duration > 0 && Math.abs(c.duration - songDur) <= 150)
      : []
    const chosen = inWindow[0] || pool[0]

    // view 拿 cid（playurl 必需）+ 权威元数据（标题/UP主/封面/时长比搜索接口干净）
    const { data: viewResp } = await http<any>({
      url: `${VIEW_API}?bvid=${encodeURIComponent(chosen.bvid)}`,
      headers: BILI_HEADERS,
    })
    if (viewResp?.code !== 0 || !viewResp?.data?.cid) {
      warnWhy('skip: view 接口失败', `${chosen.bvid} code=${viewResp?.code}`)
      return null
    }
    const v = viewResp.data

    const stream = await fetchBiliMvUrl(chosen.bvid, Number(v.cid))
    if (!stream) {
      warnWhy('skip: playurl 双路径均无 durl', chosen.bvid)
      return null
    }
    const label = QN_LABEL[stream.quality] || String(stream.quality)

    return {
      id: `bili:${chosen.bvid}`,
      name: v.title || chosen.title,
      artist: v.owner?.name || chosen.author,
      cover: v.pic || chosen.pic,
      duration: Number(v.duration) || chosen.duration || 0,
      urls: { [label]: stream.url },
    }
  }
  catch (e) {
    warnWhy('异常', e)
    return null
  }
}
