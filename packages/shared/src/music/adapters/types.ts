export interface MusicSong {
  id: string
  title: string
  artist: string
  album: string
  cover: string
  duration: number
  source: string
  fee?: number
  /** 是否 VIP / 付费歌曲（列表项左上角显示小标，换源时优先跳过） */
  vip?: boolean
  /** 最近播放时间戳（毫秒），仅历史记录来源时有值 */
  playedAt?: number
  /**
   * 是否为合集项（B 站场景：一个 BV 含 N 个分P 视为合集）。
   * true 时 id = bvid（不含 cid），不可直接播放；需进入合集详情页拆出分P 后再播放。
   * 单首场景（id = "bvid:cid" 或其他源 song id）此字段为 undefined。
   */
  isCollection?: boolean
  /** 合集项包含的分P 数量（仅 B 站合集有；搜索结果阶段通常为 0，需进详情页后才有值） */
  pageCount?: number
  /**
   * 关联 MV 的 id（仅 netease 原生提供：歌曲响应里的 mv 数字字段，0 = 无 MV）。
   * 有值时 UI 可显示「看 MV」入口，配合 adapter.getMvDetail 取播放地址。
   */
  mvId?: string
  /**
   * 歌手 id（部分源搜索响应原生携带：netease ar[].id / migu singers[].id / qq singer[].id）。
   * 有值时歌曲行的歌手名可点击跳转歌手详情页。
   */
  artistId?: string
  /**
   * 专辑 id（netease al.id / migu albums[].id / qq albummid / kugou album_id）。
   * 有值且当前源实现 getAlbumSongs 时，歌曲行的专辑名可点击跳转专辑详情页。
   */
  albumId?: string
  /**
   * 内置直链（本地文件 / WebDAV 等「自带播放地址」的歌曲）。
   * 有值时播放器直接用该地址起播，不再走 adapter 取流 / 跨源兜底 / 歌词搜索；
   * 这类地址通常带会话 token，不要当作可持久复用的网络歌曲。
   */
  url?: string
  /**
   * 随歌曲携带的歌词（本地文件/WebDAV 刮削结果）。直链歌曲没有可取歌词的网络源，
   * 播放器起播时直接用这三个字段 setLyric，不再发起适配器搜索。
   */
  lyricText?: string
  lyricTranslation?: string
  lyricYrc?: string
}

/** MV 详情：元数据 + 各清晰度直链（key 为档位字符串，如 '240' | '480' | '720' | '1080'，因 MV 而异） */
export interface MvDetail {
  id: string
  name: string
  artist: string
  cover: string
  /** 秒 */
  duration: number
  urls: Record<string, string>
  playCount?: number
}

export interface MusicPlatform {
  source: string
  name: string
}

/** 搜索分页结果：isEnd=true 表示没有更多 */
export interface SearchResult {
  songs: MusicSong[]
  isEnd: boolean
}

/** 音质档位：low(128k) / standard(320k) / high(无损) / super(Hi-Res) */
export type MusicQuality = 'low' | 'standard' | 'high' | 'super'

export const QUALITY_LABEL: Record<MusicQuality, string> = {
  low: '标准',
  standard: '高品',
  high: '无损',
  super: 'Hi-Res',
}

/** 歌词数据：原文 + 可选翻译 */
export interface LyricData {
  rawLrc: string
  translation?: string
  /** 网易逐字歌词（YRC）原始文本；仅 netease 源可能下发，其他源恒空 */
  yrc?: string
}

/** 取流扩展信息：url 之外的流元数据，仅部分源（当前 netease）能提供 */
export interface MusicStreamInfo {
  url: string
  /** ReplayGain 风格响度修正（dB）。正数=该歌偏安静需要放大 */
  gain?: number
  /** 峰值（0~1 满刻度），用于给均衡增益设上限防削波 */
  peak?: number
  /** 服务端实际下发音质档（如 lossless；可能低于请求档） */
  level?: string
  /** 容器格式（mp3/flac…），诊断用 */
  type?: string
  /** 文件字节数，诊断用 */
  size?: number
}

/** 搜索联想项（输入过程中实时返回；跨源聚合留给调用方，本类型单源单条） */
export interface MusicSuggestion {
  kind: 'song' | 'artist' | 'album' | 'playlist'
  id: string
  name: string
  /** 副标题：歌手名 / 创建者昵称等 */
  detail?: string
}

export interface IMusicAdapter {
  readonly source: string
  getDisplayName(): string
  search(keyword: string): Promise<MusicSong[]>
  /** 搜索分页（page 从 1 开始）。不实现的 adapter 回退到 search() 单页。 */
  searchPage?(keyword: string, page: number): Promise<SearchResult>
  /** 可选扩展：输入联想（220ms 防抖由 useSearchSuggest 统一处理） */
  searchSuggest?(keyword: string): Promise<MusicSuggestion[]>
  getStreamUrl(songId: string, quality?: MusicQuality): Promise<string>
  /** 可选扩展：带流元数据（gain/peak/level）取流。未实现的源由调用方回落 getStreamUrl */
  getStreamInfo?(songId: string, quality?: MusicQuality): Promise<MusicStreamInfo | null>
  getLyrics(songId: string): Promise<LyricData>
  getSongById(id: string): Promise<MusicSong>
  getRecommendedPlaylists?(): Promise<MusicPlaylist[]>
  getPlaylistSongs?(id: string, limit?: number): Promise<MusicSong[]>
  /** 专辑歌曲列表（专辑详情页用） */
  getAlbumSongs?(id: string, limit?: number): Promise<MusicSong[]>
  /**
   * 拆合集为分P（B 站场景）。其他源无需实现。
   * 返回的每项 id 形如 "bvid:cid"，可直接传入 getStreamUrl。
   */
  getSongParts?(id: string): Promise<MusicSong[]>
  /** 热门歌单列表（推荐 tab 用） */
 getHotPlaylists?(limit: number): Promise<MusicPlaylist[]>
 /** 榜单列表（首页榜单 tab 用）。返回可用榜单，点击进 ChartDetail 看具体歌曲 */
 getTopLists?(): Promise<MusicPlaylist[]>
  /** 热门歌手列表（歌手 tab 用）。categoryCode 不传 = 跨分类混拉（不翻页），传 = 单分类可翻页 */
  getHotArtists?(limit: number, categoryCode?: number, offset?: number): Promise<MusicArtist[]>
  /** 按名字搜歌手（本地文件夹封面等场景用）。返回带头像的歌手，最近似项排在前 */
  searchArtists?(keyword: string): Promise<MusicArtist[]>
  /** 歌手热门歌曲（歌手详情页用）。name 为可选的歌手名，adapter 可用它走搜索端点绕过 weapi 鉴权 */
  getArtistHotSongs?(id: string, limit: number, name?: string): Promise<MusicSong[]>
  /** 歌手歌曲分页（歌手详情页「加载更多」用）。offset 由各源自定义游标语义（一般 = 已消费条数） */
  getArtistSongs?(id: string, name: string | undefined, offset: number, limit: number): Promise<ArtistSongPage>
  /** MV 详情（含各清晰度直链）。仅部分源实现（当前 netease），配合 MusicSong.mvId 使用 */
  getMvDetail?(mvId: string): Promise<MvDetail>
  /**
   * 远端歌单详情（歌单名 + 封面 + 歌曲列表，一次拿全）。当前仅 netease 实现，
   * 桌面端「从链接导入歌单」用；getPlaylistSongs 只返回歌曲不含歌单元数据。
   */
  getPlaylistDetail?(id: string, limit?: number): Promise<MusicPlaylistDetail>
  /**
   * 全部 MV 分页列表（MV 库 tab 滚动加载用）。offset 翻页，返回页 + hasMore。
   * 当前仅 netease 实现（weapi/mv/all，区域参数实测不生效故不暴露）。
   */
  getMvList?(offset: number, limit?: number): Promise<MusicMvPage>
  /** 歌手 MV 分页列表（歌手详情页 MV 区滚动加载用） */
  getArtistMvs?(artistId: string, offset: number, limit?: number): Promise<MusicMvPage>
  /** MV 搜索（分页）。当前仅 netease 实现（type=1004） */
  searchMvs?(keyword: string, offset: number, limit?: number): Promise<MusicMvPage>
}

/** MV 分页结果 */
export interface MusicMvPage {
  mvs: MusicMvItem[]
  hasMore: boolean
}

/** 远端歌单详情（getPlaylistDetail 返回值） */
export interface MusicPlaylistDetail {
  name: string
  cover?: string
  songs: MusicSong[]
}

/** MV 条目（MV 库/歌手 MV 区网格用；播放时构造伪 MusicSong 走 getMvDetail） */
export interface MusicMvItem {
  id: string
  name: string
  artist: string
  artistId?: string
  cover: string
  /** 秒 */
  duration: number
  playCount?: number
}

export interface MusicPlaylist {
  id: string
  name: string
  cover: string
  trackCount: number
  source: string
  /** 播放量（netease personalized 下发；其他源/旧数据缺省 → 卡片隐藏该角标） */
  playCount?: number
}

/** 歌手信息（歌手卡片 + 详情页用） */
export interface MusicArtist {
  id: string
  name: string
  /** 别名/原名（周杰伦 → Jay Chou；Tank吕建忠 → 吕建忠）。按名字匹配歌手时要一起看 */
  alias?: string[]
  avatar: string
  songCount: number
  albumCount?: number
  source: string
}

/** 歌手歌曲分页结果；nextOffset 为空表示没有更多 */
export interface ArtistSongPage {
  songs: MusicSong[]
  nextOffset?: number
  total?: number
}

export const HOT_TAG = '__hot__'

/**
 * 内置（非插件）音乐源列表。单一真相源：
 * - factory.ts 按 enabledBuiltinKeys 注册 adapter 时用
 * - pluginStore.ts 判定可作为插件开关的合法 key 时用
 * 新增内置源时只需同步更新这里。
 */
export const BUILTIN_MUSIC_SOURCES = ['netease', 'kuwo', 'kugou', 'qq', 'migu', 'bilibili', 'qianqian'] as const

export const UA_PC = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36'
export const UA_MOBILE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 9_1 like Mac OS X) AppleWebKit/601.1.46 (KHTML, like Gecko) Version/9.0 Mobile/13B143 Safari/601.1'
