/**
 * QQ 音乐（聚合插件内嵌版）— MusicFree 兼容插件
 *
 * 由 scripts/build-aggregate-plugin.mjs 打包进聚合插件 sources.music。
 * 仅依赖 require('axios')（沙箱 axiosShim 提供）；crypto-js/enc-base64 + enc-utf8 由构建期内嵌。
 * platform 使用 qq-aggregate，避免与内置源 qq 冲突。
 */
const axios = require('axios')
const encBase64 = require('crypto-js/enc-base64')
const encUtf8 = require('crypto-js/enc-utf8')

const SEARCH_API = 'https://c.y.qq.com/soso/fcgi-bin/client_search_cp'
const MUSICU_API = 'https://u.y.qq.com/cgi-bin/musicu.fcg'
const LYRIC_API = 'https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg'
const SINGER_TRACK_API = 'https://c.y.qq.com/v8/fcg-bin/fcg_v8_singer_track_cp.fcg'
const PLAYLIST_API = 'https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36'
const SEARCH_REFERER = 'http://m.y.qq.com'
const DOWNLOAD_REFERER = 'http://y.qq.com'
const REFERER = 'https://y.qq.com/'

const TOP_IDS = { hot: 26, new: 27, rise: 4, rap: 19 }

function base64Decode(str) {
  if (!str) return ''
  try {
    return encUtf8.stringify(encBase64.parse(str))
  } catch (e) {
    return ''
  }
}

function coverOf(albummid) {
  return albummid ? 'https://y.gtimg.cn/music/photo_new/T002R300x300M000' + albummid + '.jpg' : ''
}

function toMusicItem(s) {
  const singer = (s.singer || []).map(a => (a && a.name) || '').join(',')
  const album = (s.album && s.album.name) || ''
  const albumMid = (s.album && s.album.mid) || ''
  return {
    id: s.mid || s.songmid || String(s.id || s.songid || ''),
    title: s.title || s.songname || s.name || '',
    artist: singer,
    album: album || s.albumname || '',
    artwork: coverOf(albumMid || s.albummid),
    duration: Math.floor(s.interval || 0),
    vip: !!(s.pay && (s.pay.payplay === 1 || s.pay.paypayplay === 1)),
    platform: 'qq-aggregate',
  }
}

function toSheetItem(p) {
  return {
    id: String(p.dissid || p.tid || ''),
    title: p.dissname || '',
    artwork: p.logo || p.imgurl || '',
    count: p.song_count || 0,
    platform: 'qq-aggregate',
  }
}

async function requestGet(url, params, referer) {
  const res = await axios.get(url, {
    params: params,
    headers: { 'User-Agent': UA, 'Referer': referer || REFERER },
  })
  return res && res.data
}

async function requestPost(url, data, referer) {
  const res = await axios.post(url, data, {
    headers: { 'User-Agent': UA, 'Referer': referer || REFERER, 'Content-Type': 'application/json' },
  })
  return res && res.data
}

module.exports = {
  platform: 'qq-aggregate',
  version: '0.1.0',
  name: 'QQ音乐(聚合)',
  description: 'QQ 音乐（聚合插件内嵌）',
  author: 'zplayer',
  async search(query, page, type) {
    try {
      const p = page || 1
      const data = await requestGet(SEARCH_API, {
        w: query, format: 'json', p: p, n: 30, cr: 1, g_tk: 5381, t: 0,
      }, SEARCH_REFERER)
      const songs = data && data.data && data.data.song && data.data.song.list
      if (!Array.isArray(songs)) return { isEnd: true, data: [] }
      const total = Number((data.data.song && (data.data.song.total_song_num || data.data.song.total)) || 0)
      return {
        isEnd: total > 0 ? p * 30 >= total : songs.length < 30,
        data: songs.map(toMusicItem),
      }
    } catch (e) {
      console.warn('[qq-aggregate] 搜索失败:', e && e.message)
      return { isEnd: true, data: [] }
    }
  },
  async getMediaSource(musicItem, quality) {
    const songmid = musicItem && musicItem.id
    const guid = String(Math.floor(Math.random() * 9000000000) + 1000000000)
    // MusicFree quality: low/standard/high/lossless
    const chain = {
      low: [{ prefix: 'C400', ext: 'm4a' }, { prefix: 'M500', ext: 'mp3' }],
      standard: [{ prefix: 'M500', ext: 'mp3' }, { prefix: 'M800', ext: 'mp3' }],
      high: [{ prefix: 'RS01', ext: 'flac' }, { prefix: 'M800', ext: 'mp3' }],
      lossless: [{ prefix: 'RS01', ext: 'flac' }, { prefix: 'M800', ext: 'mp3' }],
    }[quality || 'standard'] || [{ prefix: 'M500', ext: 'mp3' }, { prefix: 'M800', ext: 'mp3' }]

    const filenames = []
    const songmids = []
    const songtypes = []
    for (const c of chain) {
      filenames.push(c.prefix + songmid + songmid + '.' + c.ext)
      songmids.push(songmid)
      songtypes.push(0)
    }

    const data = await requestPost(MUSICU_API, {
      comm: {
        cv: 4747474, ct: 24, format: 'json', inCharset: 'utf-8', outCharset: 'utf-8',
        notice: 0, platform: 'yqq.json', needNewCode: 1, uin: 0,
      },
      req_1: {
        module: 'music.vkey.GetVkey',
        method: 'UrlGetVkey',
        param: { guid, songmid: songmids, songtype: songtypes, uin: '0', loginflag: 0, platform: '20', filename: filenames },
      },
    }, DOWNLOAD_REFERER)

    const midUrlInfo = data && data.req_1 && data.req_1.data && data.req_1.data.midurlinfo
    if (!midUrlInfo) throw new Error('无法获取QQ音乐播放地址')
    for (const expected of filenames) {
      for (const info of midUrlInfo) {
        if (info.filename === expected && info.purl) {
          return { url: 'https://ws.stream.qqmusic.qq.com/' + info.purl }
        }
      }
    }
    throw new Error('无法获取QQ音乐播放地址，该歌曲可能需要 VIP 或受版权保护')
  },
  async getLyric(musicItem) {
    try {
      const data = await requestGet(LYRIC_API, {
        songmid: musicItem && musicItem.id,
        pcachetime: Date.now(),
        g_tk: 5381, loginUin: 0, hostUin: 0, inCharset: 'utf8', outCharset: 'utf-8',
        notice: 0, platform: 'yqq', needNewCode: 0, format: 'json',
      })
      const rawLrc = base64Decode(data && data.lyric)
      const translation = base64Decode(data && data.trans) || undefined
      return { rawLrc, translation }
    } catch (e) {
      console.warn('[qq-aggregate] 歌词获取失败:', e && e.message)
      return { rawLrc: '' }
    }
  },
  async getMusicInfo(mediaBase) {
    try {
      const reqData = {
        comm: { ct: 19, cv: 1859, uin: '0' },
        req: {
          module: 'music.pf_song_detail_svr',
          method: 'get_song_detail_yqq',
          param: { song_mid: mediaBase && mediaBase.id },
        },
      }
      const data = await requestGet(MUSICU_API, { format: 'json', data: JSON.stringify(reqData) })
      const track = data && data.req && data.req.data && data.req.data.track_info
      if (!track) return null
      const singer = (track.singer || []).map(a => (a && a.name) || '').join(',')
      return {
        id: track.mid || (mediaBase && mediaBase.id),
        title: track.name || '',
        artist: singer,
        album: (track.album && track.album.name) || '',
        artwork: coverOf(track.album && track.album.mid),
        duration: Math.floor(track.interval || 0),
        platform: 'qq-aggregate',
      }
    } catch (e) {
      console.warn('[qq-aggregate] 歌曲信息获取失败:', e && e.message)
      return null
    }
  },
  // ---- 可选扩展 ----

  /** 歌单详情（dissid）；榜单 id 形如 "top:26" 时走 TopList 接口 */
  async getMusicSheetInfo(sheetItem, page) {
    try {
      const id = sheetItem && sheetItem.id
      if (typeof id === 'string' && id.startsWith('top:')) {
        const topId = Number(id.slice(4))
        const data = await requestPost(MUSICU_API, {
          comm: { ct: 19, cv: 1859, uin: '0' },
          toplist: { module: 'musicTop.TopList', method: 'GetDetail', param: { topId, offset: 0, num: 100 } },
        })
        const songs = (data && data.toplist && data.toplist.data && data.toplist.data.songList) || []
        return { isEnd: true, musicList: songs.map(toMusicItem) }
      }
      const data = await requestGet(PLAYLIST_API, {
        type: 1, json: 1, utf8: 1, onlysong: 0, nosign: 1, disstid: id, format: 'json',
      })
      const songs = (data && data.songlist) || []
      return { isEnd: true, musicList: songs.map(toMusicItem) }
    } catch (e) {
      console.warn('[qq-aggregate] 歌单详情获取失败:', e && e.message)
      return { isEnd: true, musicList: [] }
    }
  },
  async getAlbumInfo(albumItem, page) {
    try {
      const data = await requestPost(MUSICU_API, {
        comm: { ct: 19, cv: 1859, uin: '0' },
        req: {
          module: 'music.musichallAlbum.AlbumSongList',
          method: 'GetSongList',
          param: { albumMid: albumItem && albumItem.id, songBegin: 0, songNum: 100, order: 2 },
        },
      })
      const list = (data && data.req && data.req.data && (data.req.data.songList || data.req.data.songlist)) || []
      return { isEnd: true, musicList: list.map(toMusicItem) }
    } catch (e) {
      console.warn('[qq-aggregate] 专辑详情获取失败:', e && e.message)
      return { isEnd: true, musicList: [] }
    }
  },
  async getRecommendSheetsByTag(tag, page) {
    try {
      const data = await requestPost(MUSICU_API, {
        comm: { ct: 19, cv: 1859, uin: '0' },
        playlist: {
          module: 'playlist.PlayListCategory',
          method: 'GetPlaylistByPage',
          param: { page: 1, pagesize: 20, sortId: 1, sortType: 1, categoryId: 10000000, type: -1 },
        },
      })
      const list = (data && data.playlist && data.playlist.data && data.playlist.data.v_playlist) || []
      return { isEnd: true, data: list.map(toSheetItem) }
    } catch (e) {
      console.warn('[qq-aggregate] 推荐歌单获取失败:', e && e.message)
      return { isEnd: true, data: [] }
    }
  },
  async getTopLists() {
    return [{
      title: 'QQ 官方榜',
      data: [
        { id: 'top:26', title: '热歌榜', platform: 'qq-aggregate' },
        { id: 'top:27', title: '新歌榜', platform: 'qq-aggregate' },
        { id: 'top:4', title: '飙升榜', platform: 'qq-aggregate' },
        { id: 'top:19', title: '说唱榜', platform: 'qq-aggregate' },
      ],
    }]
  },
  async getArtistWorks(artistItem, page, type) {
    try {
      const data = await requestGet(SINGER_TRACK_API, {
        singermid: artistItem && artistItem.id,
        order: 'listen', num: 30, begin: 0, songstatus: 1,
      })
      const list = (data && data.data && data.data.tracklist) || []
      return { isEnd: true, data: list.map(toMusicItem) }
    } catch (e) {
      console.warn('[qq-aggregate] 歌手歌曲获取失败:', e && e.message)
      return { isEnd: true, data: [] }
    }
  },
}