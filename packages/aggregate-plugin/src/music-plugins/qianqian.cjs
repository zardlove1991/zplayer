/**
 * 千千音乐（聚合插件内嵌版）— MusicFree 兼容插件
 *
 * 由 scripts/build-aggregate-plugin.mjs 打包进聚合插件 sources.music。
 * 仅依赖 require('axios')（沙箱 axiosShim 提供）；crypto-js/md5 由构建期内嵌。
 * platform 使用 qianqian-aggregate，避免与内置源 qianqian 冲突。
 */
const axios = require('axios')
const CryptoJS = require('crypto-js/md5')

const APPID = 16073360
const APPKEY = '04257a6c7168f0b6104acaf59b3f2cfc6bfe8a33b079872ed07e5fefc0c4b29b08b28688a26d40'
const SECRET = '0b50b02fd0d73a9c4c8c3a781c30845f'
const REFERER = 'https://music.taihe.com/'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36'
const SEARCH_API = 'https://music.91q.com/v1/search'
const TRACKLINK_API = 'https://music.91q.com/v1/song/tracklink'
const LYRIC_API = 'https://music.91q.com/v1/song/lyric'

function parseDuration(duration) {
  if (typeof duration === 'number') return Math.floor(duration)
  if (typeof duration === 'string') {
    if (duration.includes(':')) {
      const parts = duration.split(':').map(Number)
      if (parts.length === 2) return parts[0] * 60 + parts[1]
      if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
    }
    const parsed = Number.parseInt(duration, 10)
    if (!Number.isNaN(parsed)) return parsed
  }
  return 0
}

function signedParams(params) {
  const timestamp = Math.floor(Date.now() / 1000)
  const all = { ...params, appid: APPID, appkey: APPKEY, timestamp }
  const keys = Object.keys(all).sort()
  const query = keys.map(k => k + '=' + all[k]).join('&')
  const sign = CryptoJS(query + SECRET).toString()
  return { ...params, appid: APPID, appkey: APPKEY, timestamp, sign }
}

function headers() {
  return { 'User-Agent': UA, 'Referer': REFERER }
}

function toMusicItem(s) {
  const artist = Array.isArray(s.artist)
    ? s.artist.map(a => (a && a.name) || '').join(',')
    : (s.artistName || '')
  return {
    id: String(s.TSID || s.id || ''),
    title: s.title || '',
    artist,
    album: s.albumTitle || '',
    artwork: s.pic || s.albumPic || '',
    duration: parseDuration(s.duration),
    platform: 'qianqian-aggregate',
  }
}

module.exports = {
  platform: 'qianqian-aggregate',
  version: '0.1.0',
  name: '千千音乐(聚合)',
  description: '千千音乐（聚合插件内嵌）',
  author: 'zplayer',
  async search(query, page, type) {
    try {
      const p = page || 1
      const res = await axios.get(SEARCH_API, {
        params: signedParams({ word: query, type: 1, pageNo: p, pageSize: 30 }),
        headers: headers(),
      })
      const songs = res && res.data && res.data.data && res.data.data.typeTrack
      if (!Array.isArray(songs)) return { isEnd: true, data: [] }
      const total = Number((res.data.data && res.data.data.total) || 0)
      return {
        isEnd: total > 0 ? p * 30 >= total : songs.length < 30,
        data: songs.map(toMusicItem),
      }
    } catch (e) {
      console.warn('[qianqian-aggregate] 搜索失败:', e && e.message)
      return { isEnd: true, data: [] }
    }
  },
  async getMediaSource(musicItem, quality) {
    const res = await axios.get(TRACKLINK_API, {
      params: signedParams({ TSID: musicItem && musicItem.id }),
      headers: headers(),
    })
    const d = res && res.data && res.data.data
    if (d && d.path) return { url: d.path }
    if (d && d.url) return { url: d.url }
    throw new Error('无法获取千千音乐播放地址')
  },
  async getLyric(musicItem) {
    try {
      const res = await axios.get(LYRIC_API, {
        params: signedParams({ TSID: musicItem && musicItem.id }),
        headers: headers(),
      })
      const d = res && res.data && res.data.data
      if (d && d.lrcContent) return { rawLrc: d.lrcContent }
      if (Array.isArray(d && d.lrclist)) {
        const rawLrc = d.lrclist.map((item) => {
          const secs = parseFloat(item.time || 0)
          const m = Math.floor(secs / 60)
          const s = Math.floor(secs) % 60
          const ms = Math.floor((secs - Math.floor(secs)) * 100)
          const pad = (n) => String(n).padStart(2, '0')
          return '[' + pad(m) + ':' + pad(s) + '.' + pad(ms) + ']' + (item.lineLyric || '')
        }).join('\n')
        return { rawLrc }
      }
      return { rawLrc: '' }
    } catch (e) {
      console.warn('[qianqian-aggregate] 歌词获取失败:', e && e.message)
      return { rawLrc: '' }
    }
  },
  async getMusicInfo(mediaBase) {
    try {
      const res = await axios.get(TRACKLINK_API, {
        params: signedParams({ TSID: mediaBase && mediaBase.id }),
        headers: headers(),
      })
      const d = res && res.data && res.data.data
      if (!d) return null
      return {
        id: String(mediaBase && mediaBase.id),
        title: d.title || '',
        artist: Array.isArray(d.artist)
          ? d.artist.map(a => (a && a.name) || '').join(',')
          : (d.artistName || ''),
        album: d.albumTitle || '',
        artwork: d.pic || d.albumPic || '',
        duration: parseDuration(d.duration),
        platform: 'qianqian-aggregate',
      }
    } catch (e) {
      console.warn('[qianqian-aggregate] 歌曲信息获取失败:', e && e.message)
      return null
    }
  },
}