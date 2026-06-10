import type { IMusicAdapter, MusicSong } from './types'

const JAMENDO_API_BASE = 'https://api.jamendo.com/v3.0'

function proxyUrl(url: string): string {
  // #ifdef H5
  return `/__proxy/${url}`
  // #endif
  // #ifndef H5
  return url
  // #endif
}

export class JamendoAdapter implements IMusicAdapter {
  readonly source = 'jamendo'
  private readonly client_id = '919f9e65'

  getDisplayName(): string {
    return 'Jamendo'
  }

  private request<T>(url: string, opts?: { data?: any }): Promise<T> {
    return new Promise((resolve, reject) => {
      uni.request({
        url: proxyUrl(url),
        method: 'GET',
        data: opts?.data,
        success: (res) => {
          if (res.statusCode >= 200 && res.statusCode < 300)
            resolve(res.data as T)
          else
            reject(new Error(`HTTP ${res.statusCode}`))
        },
        fail: err => reject(err),
      })
    })
  }

  async search(keyword: string): Promise<MusicSong[]> {
    const data = await this.request<any>(`${JAMENDO_API_BASE}/tracks`, {
      data: {
        client_id: this.client_id,
        search: keyword,
        limit: 30,
        offset: 0,
      },
    })

    const results = data?.results
    if (!Array.isArray(results)) return []

    return results.map((item: any) => this.convertItem(item))
  }

  async getStreamUrl(songId: string): Promise<string> {
    const data = await this.request<any>(`${JAMENDO_API_BASE}/tracks`, {
      data: {
        client_id: this.client_id,
        id: songId,
        include: 'musicinfo',
      },
    })

    const audioUrl = data?.results?.[0]?.audio
    if (!audioUrl) throw new Error('无法获取 Jamendo 播放地址')
    return audioUrl
  }

  async getLyrics(songId: string): Promise<string> {
    try {
      const data = await this.request<any>(`${JAMENDO_API_BASE}/tracks/lyrics`, {
        data: {
          client_id: this.client_id,
          id: songId,
        },
      })
      return data?.results?.[0]?.lyrics || ''
    }
    catch {
      return ''
    }
  }

  async getSongById(id: string): Promise<MusicSong> {
    try {
      const data = await this.request<any>(`${JAMENDO_API_BASE}/tracks`, {
        data: {
          client_id: this.client_id,
          id,
        },
      })
      const results = data?.results
      if (!results?.length) return { id, title: '', artist: '', album: '', cover: '', duration: 0, source: 'jamendo' }
      return this.convertItem(results[0])
    }
    catch {
      return { id, title: '', artist: '', album: '', cover: '', duration: 0, source: 'jamendo' }
    }
  }

  private convertItem(item: any): MusicSong {
    return {
      id: String(item.id),
      title: item.name || '',
      artist: item.artist_name || '',
      album: item.album_name || '',
      cover: (item.image || '').replace('{width}x{height}', '300x300'),
      duration: Math.floor(item.duration || 0),
      source: 'jamendo',
    }
  }
}
