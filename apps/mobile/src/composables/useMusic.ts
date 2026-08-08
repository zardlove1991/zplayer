import { getAllMusicPlatforms, getMusicAdapter } from '@zplayer/shared/music'
import type { MusicSong } from '@zplayer/shared/music'
import { PLAY_MODE_LABEL, useMusicStore } from '@zplayer/shared/music'
import { useMusicHistoryStore } from '@zplayer/shared/music'
import { scheduleDataSync } from '@/utils/webdav'

let innerAudio: UniApp.InnerAudioContext | null = null

function proxyAudioUrl(url: string): string {
  // #ifdef H5
  if (url.startsWith('http://') || url.startsWith('https://')) {
    // Audio stream also needs proxy to bypass CORS in H5.
    // 与 http.ts 的 proxyUrl 保持一致：encodeURIComponent 编码，
    // 否则 URL 里的 ?&# 等字符会被浏览器/proxy 当成 query 或截断。
    if (!url.includes('localhost') && !url.includes('127.0.0.1'))
      return `/__proxy/${encodeURIComponent(url)}`
  }
  // #endif
  // #ifndef H5
  return url
  // #endif
}

/**
 * 统一的「加载并播放一首歌」入口。
 *
 * 手动点歌 / 手动上下曲 / 播放结束自动连播均经此路径，保证：
 * - streamUrl 拉取 + audio 控制只有一份逻辑
 * - store.pickNext 仅做指针/模式计算，不隐式触发 play 副作用
 *
 * 原源取不到播放地址（VIP / 版权 / 接口失效）时，自动跨源搜索同名歌曲兜底：
 * - 命中后用新源的播放地址继续播，currentSong 保持原歌不变（只换播放地址 + 歌词源），
 *   这样上一首/下一首与播放列表不会被换源打乱
 * - toast 提示「已切换到 XX 源」
 *
 * 返回是否成功开始播放——失败时不会写入「最近播放」，避免污染历史。
 */
async function loadAndPlay(song: MusicSong, list?: MusicSong[]): Promise<boolean> {
  // 合集项（B 站一个 BV 含多个分P）不可直接播放：
  // 1. id 是 bvid，没有 cid → playurl 取不到正确音频
  // 2. 标题/封面是合集级别，播放 UI 与实际播放内容不符
  // 调用方应先进入合集详情页把分P 拆出来再传 id="bvid:cid" 进来。
  if (song.isCollection) {
    uni.showToast({ title: '请进入合集详情页选择分P', icon: 'none' })
    return false
  }

  const store = useMusicStore()
  store.play(song, list) // 切指针 + 重置进度/歌词
  isChangingSong = true // 切歌窗口开始：丢弃旧音频残留的 onTimeUpdate

  // 销毁旧 InnerAudioContext 强制完全重置：stop + 换 src 在某些 APP 平台上
  // 仍残留旧的 startTime / currentTime（特别是用户先拖动 seekTo 再切歌的场景），
  // 导致新歌从上一次拖动位置开始播。直接 destroy + create 拿到干净实例绕开。
  // H5 走 HTMLAudioElement 的 currentTime setter，不受此问题影响。
  destroyAudio()
  const audio = ensureAudio()

  // 1. 原源取播放地址
  let streamUrl = ''
  let lyricSong: MusicSong = song
  const adapter = getMusicAdapter(song.source)
  if (adapter) {
    try {
      const url = await adapter.getStreamUrl(song.id)
      if (url) streamUrl = url
    }
    catch {}
  }
  else {
    console.warn('[music] 原音乐源缺失，尝试跨源换源', { source: song.source, title: song.title })
  }

  // 2. 原源失败 → 跨源换源兜底
  if (!streamUrl) {
    const fallback = await tryCrossSource(song)
    if (fallback) {
      streamUrl = fallback.url
      lyricSong = fallback.song
      const name = getMusicAdapter(fallback.song.source)?.getDisplayName() || fallback.song.source
      uni.showToast({ title: `已切换到${name}`, icon: 'none' })
    }
  }

  // 3. 仍无地址 → 放弃
  if (!streamUrl) {
    isChangingSong = false // 取不到地址也要解锁，否则后续 onTimeUpdate 全被吞
    store.setPlaying(false)
    uni.showToast({ title: '无法获取播放地址', icon: 'none' })
    return false
  }

  // 4. 播放（currentSong 保持原歌，只换播放地址）
  const proxied = proxyAudioUrl(streamUrl)
  store.setStreamUrl(proxied)
  // #ifndef H5
  // 必须在 audio.src 之前设 startTime：iOS AVAudioPlayer / Android MediaPlayer
  // 的 uni-app 桥在 src 赋值时就锁定 startTime，src 之后赋的 startTime 会被忽略，
  // 新歌会从上一次 seekTo 残留的偏移开始播（H5 走 currentTime setter 不受影响）。
  // 参考 seekTo 里 startTime 设在 src 之前且能正常拖动——那个顺序才生效。
  audio.startTime = 0
  // #endif
  audio.src = proxied
  lastSrc = proxied
  isChangingSong = false // 解锁切歌窗口，让新音频的 onTimeUpdate 正常写 currentTime
  audio.play()
  // 只有成功拿到播放地址才写入最近播放
  useMusicHistoryStore().add(song)
  scheduleDataSync()

  // 5. 歌词用实际播放源（原 VIP 歌的歌词多半也拿不到）
  getMusicAdapter(lyricSong.source)?.getLyrics(lyricSong.id)
    .then(lyric => store.setLyric(lyric))
    .catch(() => {})

  return true
}

/**
 * 跨源换源：用「歌名 + 歌手」在其他源搜同名歌，返回第一个能拿到播放地址的。
 * 返回值是「实际用来播放的同名歌」+ 流地址，供 loadAndPlay 接管播放与歌词。
 */
/**
 * 换源优先级：华语流行场景按「曲库大小 × 免费可播率 × 音频质量」排定，
 * 传统音乐源在前，B 站（视频提取音频，质量/匹配差）最后兜底。
 * QQ 通常作为原源不在列；原源命中列表中某源时换源会自动跳过它。
 */
const FALLBACK_PRIORITY = ['kuwo', 'kugou', 'migu', 'netease', 'qianqian', 'bilibili']

async function tryCrossSource(song: MusicSong): Promise<{ song: MusicSong, url: string } | null> {
  // 合集项不参与跨源：合集标题太宽泛（如「周杰伦 100 首精选合集」），
  // 跨源匹配无意义且会被错误换源到无关歌曲
  if (song.isCollection) return null
  if (!song.title) return null
  const primaryArtist = (song.artist || '').split(/[,/，、&]/)[0].trim()
  const keyword = primaryArtist ? `${song.title} ${primaryArtist}` : song.title

  // 按优先级取候选源（排除原源），并发搜索；Promise.all 保持输入顺序，
  // 故下方遍历仍是优先级顺序——即便低优先级源先返回也不会被抢先选中
  const adapters = FALLBACK_PRIORITY
    .map(src => getMusicAdapter(src))
    .filter((ad): ad is NonNullable<typeof ad> => !!ad && ad.source !== song.source)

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
    try {
      const url = await r.adapter.getStreamUrl(match.id)
      if (url)
        return { song: { ...match }, url }
    }
    catch {}
  }
  return null
}

/**
 * 同名歌匹配。
 * - strict=true（默认，用于酷我/酷狗等传统源）：标题精确 + 主歌手吻合 + 时长接近三者齐过，
 *   避免换到同名异曲或翻唱。
 * - strict=false（B 站兜底）：仅标题精确即可，接受 UP 主自制/翻唱——B 站以 UGC 为主，
 *   按原唱歌手过滤会全军覆没。
 */
function matchSong(candidates: MusicSong[], original: MusicSong, strict = true): MusicSong | undefined {
  const ot = normalizeTitle(original.title)
  if (!ot) return undefined
  const primaryArtist = (original.artist || '').split(/[,/，、&]/)[0].trim().toLowerCase()

  if (!strict) {
    // B 站宽松：视频标题常带《》、UP 主描述、音质标注等，用「标题包含歌名」匹配；
    // 优先标题或歌手也带原唱的，找不到再退到第一个含歌名的
    const containsTitle = candidates.filter(c => normalizeTitle(c.title).includes(ot))
    if (!containsTitle.length) return undefined
    if (!primaryArtist) return containsTitle[0]
    return containsTitle.find(c =>
      normalizeTitle(c.title).includes(primaryArtist)
      || (c.artist || '').toLowerCase().includes(primaryArtist),
    ) || containsTitle[0]
  }

  // 严格：标题精确 + 主歌手 + 时长接近（任一方 duration 为 0 跳过时长校验）
  const titleExact = candidates.filter(c => normalizeTitle(c.title) === ot)
  if (!titleExact.length) return undefined
  return titleExact.find((c) => {
    if (primaryArtist && !(c.artist || '').toLowerCase().includes(primaryArtist)) return false
    if (original.duration > 0 && c.duration > 0 && Math.abs(c.duration - original.duration) > 15)
      return false
    return true
  })
}

/** 标题归一化：转小写并去掉括号备注（Live / Remix / 伴奏 等）以便跨源匹配 */
function normalizeTitle(s: string): string {
  return (s || '').trim().toLowerCase().replace(/\s*[(（].*$/, '').trim()
}

/** 上次播放时记录的 src，供 APP 端 seekTo (stop+play) 时复用。
 *  不能直接用 audio.src：stop() 后某些版本 src 会被清空，stop+play 路径会丢地址 */
let lastSrc = ''

/** 切歌窗口标记。loadAndPlay 期间（store.play → 新 audio.play()）为 true，
 *  旧音频残留的 onTimeUpdate 会被丢弃，避免把 currentTime 拉回旧歌的拖动位置
 *  （再被 persist 写进 localStorage，造成"新歌在旧歌拖动位置"的假象）。
 *  必须在 audio.play() 之前清回 false，让新音频的 onTimeUpdate 正常写 currentTime。 */
let isChangingSong = false

function ensureAudio(): UniApp.InnerAudioContext {
  if (!innerAudio) {
    innerAudio = uni.createInnerAudioContext()
    const store = useMusicStore()
    innerAudio.onTimeUpdate(() => {
      // 切歌窗口内旧音频残留的 onTimeUpdate 直接丢弃（详见 isChangingSong 注释）
      if (isChangingSong) return
      store.updateTime(innerAudio!.currentTime)
    })
    innerAudio.onEnded(() => {
      // 切歌窗口内 audio.stop() 在某些平台会误触发 onEnded，
      // 此时 currentSong 已经被 store.play 改成新歌，pickNext 会选到"新歌的下一首"，
      // 导致嵌套 loadAndPlay，用户点 B 实际听到 C。守门直接忽略。
      if (isChangingSong) return
      store.setPlaying(false)
      // 按当前播放模式选下一首（顺序 / 单曲循环 / 随机）；与手动下一首走同一 loadAndPlay
      const nextSong = store.pickNext({ auto: true })
      if (nextSong)
        loadAndPlay(nextSong)
    })
    innerAudio.onError((err: any) => {
      // 切歌窗口内 destroy 旧音频可能触发残留的 onError，吞掉避免误弹"播放失败"
      if (isChangingSong) return
      store.setPlaying(false)
      console.error('[music] audio error', err)
      uni.showToast({ title: '播放失败', icon: 'none' })
    })
    innerAudio.onPlay(() => {
      store.setPlaying(true)
      // 播起来后清掉 startTime，避免影响下一次切歌（startTime 是 play() 时读取的一次性偏移）
      // #ifndef H5
      innerAudio!.startTime = 0
      // #endif
    })
    innerAudio.onPause(() => store.setPlaying(false))
    innerAudio.onCanplay(() => {
      store.updateDuration(innerAudio!.duration)
    })
  }
  return innerAudio
}

/** 销毁当前 InnerAudioContext 实例。用于切歌时强制重置所有内部状态
 *  （startTime / currentTime / 内部缓冲），绕开某些 APP 平台 stop + 换 src
 *  仍残留旧值的问题。H5 走 HTMLAudioElement，currentTime 是真 setter，不受影响。 */
function destroyAudio() {
  if (innerAudio) {
    try {
      innerAudio.destroy()
    }
    catch {}
    innerAudio = null
  }
}

export function useMusic() {
  const musicStore = useMusicStore()

  /**
   * 对外播放入口，委托模块级 loadAndPlay。
   * 保留可选 list 参数，兼容搜索页/我的页「带队列播放」调用。
   * 返回是否成功开始播放，调用方可据此决定是否跳转播放器。
   */
  async function playSong(song: MusicSong, list?: MusicSong[]): Promise<boolean> {
    return loadAndPlay(song, list)
  }

  /** 循环切换播放模式并 toast 提示当前模式 */
  function cyclePlayMode() {
    const mode = musicStore.cyclePlayMode()
    uni.showToast({ title: PLAY_MODE_LABEL[mode], icon: 'none' })
  }

  /** 停止播放 + 销毁音频实例 + 清空 store（MiniPlayer 关闭按钮） */
  function stopMusic() {
    destroyAudio()
    innerAudio = null
    lastSrc = ''
    musicStore.stop()
  }

  function togglePlay() {
    const audio = ensureAudio()
    // 冷启动/刷新恢复态：currentSong 已从 Pinia persist 恢复，但模块级 innerAudio
    // 是新建实例（src 空），直接走 playSong 重新拉流并启动播放。
    // 否则旧逻辑只会翻 store.playing，按钮变图标但没声音。
    if (!audio.src && !lastSrc && musicStore.currentSong) {
      playSong(musicStore.currentSong)
      return
    }
    if (audio.src) {
      if (musicStore.playing)
        audio.pause()
      else
        audio.play()
    }
    musicStore.togglePlay()
  }

  function seekTo(seconds: number) {
    const audio = ensureAudio()
    if (!audio.src && !lastSrc) return
    // #ifdef H5
    // H5 走 HTMLAudioElement，currentTime 是真正的 setter，实时生效
    audio.currentTime = seconds
    // #endif
    // #ifndef H5
    // APP 端 InnerAudioContext 的 currentTime 是只读反馈（底层 AVAudioPlayer/MediaPlayer
    // 没有"修改当前位置"属性，uni-app 没把 setter 桥到 seekTo），直接赋值是空操作。
    // 官方推荐 seek 路径：stop → 设 startTime → play()。startTime 是 play() 时的初始偏移。
    // - 播放中：stop + startTime + play，会从目标位置继续播
    // - 暂停中：仅设 startTime，下一次 togglePlay → audio.play() 从该偏移起播
    audio.startTime = seconds
    if (musicStore.playing) {
      audio.stop()
      audio.src = lastSrc
      audio.play()
    }
    // #endif
  }

  async function search(source: string, keyword: string): Promise<MusicSong[]> {
    const adapter = getMusicAdapter(source)
    if (!adapter) return []
    return adapter.search(keyword)
  }

  /**
   * 跨源并发搜索：所有注册音乐源同时搜同一关键词，合并结果。
   * 与模块内 tryCrossSource 语义不同——这里不播放、不换源，只是"想看所有源的结果"。
   * 每源最多保留 20 条，避免某个返回极多的源把列表刷屏。
   */
  async function crossSourceSearch(keyword: string): Promise<MusicSong[]> {
    const kw = keyword.trim()
    if (!kw) return []
    const PER_SOURCE_LIMIT = 20
    const sources = getAllMusicPlatforms()
    const results = await Promise.all(
      sources.map(async (p) => {
        const adapter = getMusicAdapter(p.source)
        if (!adapter) return []
        try {
          const list = await adapter.search(kw)
          return list.slice(0, PER_SOURCE_LIMIT)
        }
        catch {
          return []
        }
      }),
    )
    return results.flat()
  }

  return {
    musicStore,
    playSong,
    stopMusic,
    togglePlay,
    seekTo,
    search,
    crossSourceSearch,
    cyclePlayMode,
  }
}
