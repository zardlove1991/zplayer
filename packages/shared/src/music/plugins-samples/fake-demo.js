/**
 * Fake Demo Plugin — for testing the plugin runtime.
 * This is a minimal MusicFree-compatible plugin that returns mock data.
 *
 * In real usage, this file would be downloaded from a URL or imported locally.
 */

module.exports = {
  platform: 'fakedemo',
  version: '0.0.1',
  author: 'zplayer',
  description: 'A fake demo plugin for testing',
  
  // Search returns mock results
  async search(query, page, type) {
    if (type !== 'music') {
      return { isEnd: true, data: [] }
    }
    return {
      isEnd: true,
      data: [
        {
          id: 'demo-1',
          title: `${query} - Result 1`,
          artist: 'Demo Artist',
          album: 'Demo Album',
          artwork: 'https://example.com/cover1.jpg',
          duration: 240,
        },
        {
          id: 'demo-2',
          title: `${query} - Result 2`,
          artist: 'Demo Artist',
          album: 'Demo Album',
          artwork: 'https://example.com/cover2.jpg',
          duration: 180,
        },
      ],
    }
  },
  
  // Get media source returns a mock URL
  async getMediaSource(musicItem, quality) {
    return {
      url: `https://example.com/stream/${musicItem.id}.mp3`,
      headers: {
        'User-Agent': 'Mozilla/5.0',
      },
    }
  },
  
  // Get lyrics returns mock lyrics
  async getLyric(musicItem) {
    return {
      rawLrc: `[00:00.00]Demo lyrics for ${musicItem.title}\n[00:05.00]Line 2\n[00:10.00]Line 3`,
      translation: `[00:00.00]翻译歌词\n[00:05.00]第二行`,
    }
  },
  
  // Get music info
  async getMusicInfo(mediaBase) {
    return {
      title: `Info for ${mediaBase.id}`,
      artist: 'Demo Artist',
      album: 'Demo Album',
      artwork: 'https://example.com/cover.jpg',
      duration: 200,
    }
  },
  
  // Get top lists
  async getTopLists() {
    return [
      {
        title: 'Demo Charts',
        data: [
          { id: 'chart-1', title: 'Hot Songs', coverImg: 'https://example.com/chart1.jpg' },
          { id: 'chart-2', title: 'New Releases', coverImg: 'https://example.com/chart2.jpg' },
        ],
      },
    ]
  },
  
  // Get album info
  async getAlbumInfo(albumItem, page) {
    return {
      albumItem: { ...albumItem, title: 'Demo Album Full' },
      isEnd: true,
      musicList: [
        { id: 'album-song-1', title: 'Album Track 1', artist: 'Demo', album: 'Demo Album', duration: 200 },
        { id: 'album-song-2', title: 'Album Track 2', artist: 'Demo', album: 'Demo Album', duration: 220 },
      ],
    }
  },
  
  // Get music sheet (playlist) info
  async getMusicSheetInfo(sheetItem, page) {
    return {
      sheetItem: { ...sheetItem, title: 'Demo Playlist' },
      isEnd: true,
      musicList: [
        { id: 'sheet-song-1', title: 'Playlist Track 1', artist: 'Demo', duration: 180 },
        { id: 'sheet-song-2', title: 'Playlist Track 2', artist: 'Demo', duration: 210 },
      ],
    }
  },
}
