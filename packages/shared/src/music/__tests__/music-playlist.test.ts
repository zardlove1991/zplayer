import { describe, it, expect, beforeEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { nextTick, watchEffect } from 'vue'
import { useMusicPlaylistStore, MAX_PLAYLISTS, MAX_SONGS_PER_PLAYLIST } from '../stores/music-playlist'
import type { MusicSong } from '../adapters/types'

const mk = (o: Partial<MusicSong>): MusicSong => ({
  id: '1', title: '', artist: '', album: '', cover: '', duration: 0, source: 'x', ...o,
})

describe('music-playlist', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('create 返回新 id 且写入首曲快照', () => {
    const s = useMusicPlaylistStore()
    const id = s.create('我的歌单', [mk({ id: 'a', title: '晴天', source: 'netease' })])
    expect(id).toBeTruthy()
    expect(s.playlists).toHaveLength(1)
    expect(s.playlists[0].name).toBe('我的歌单')
    expect(s.playlists[0].songs).toHaveLength(1)
    expect(s.playlists[0].songs[0].title).toBe('晴天')
  })

  it('create 空名 / 达到上限返回 null', () => {
    const s = useMusicPlaylistStore()
    expect(s.create('   ')).toBeNull()
    for (let i = 0; i < MAX_PLAYLISTS; i++) {
      expect(s.create(`歌单${i}`)).toBeTruthy()
    }
    expect(s.create('超了')).toBeNull()
    expect(s.playlists).toHaveLength(MAX_PLAYLISTS)
  })

  it('rename / remove / clear', () => {
    const s = useMusicPlaylistStore()
    const id = s.create('旧名')!
    s.rename(id, '新名')
    expect(s.playlists[0].name).toBe('新名')
    s.rename(id, '   ')
    expect(s.playlists[0].name).toBe('新名')

    s.addSong(id, mk({ id: 'a' }))
    s.clear(id)
    expect(s.getPlaylist(id)!.songs).toHaveLength(0)
    expect(s.getPlaylist(id)).toBeTruthy()

    s.remove(id)
    expect(s.getPlaylist(id)).toBeUndefined()
  })

  it('getPlaylist 可安全用于响应式读取且不重写 songs 数组', async () => {
    const s = useMusicPlaylistStore()
    const id = s.create('稳定读取')!
    s.addSongs(id, [mk({ id: 'a' }), mk({ id: 'b' })])

    s.getPlaylist(id)
    const songs = s.playlists[0].songs
    let reads = 0
    const stop = watchEffect(() => {
      reads++
      expect(s.getPlaylist(id)!.songs.length).toBe(2)
    })
    await nextTick()
    stop()

    expect(s.playlists[0].songs).toBe(songs)
    expect(reads).toBe(1)
  })

  it('addSong 按 (id, source) 去重，返回 exists', () => {
    const s = useMusicPlaylistStore()
    const id = s.create('单')!
    expect(s.addSong(id, mk({ id: 'a', source: 'netease' }))).toBe('ok')
    expect(s.addSong(id, mk({ id: 'a', source: 'netease' }))).toBe('exists')
    // 同 id 不同源允许
    expect(s.addSong(id, mk({ id: 'a', source: 'kuwo' }))).toBe('ok')
    expect(s.getPlaylist(id)!.songs).toHaveLength(2)
  })

  it('addSong 达到上限返回 full，且不再写入', () => {
    const s = useMusicPlaylistStore()
    const id = s.create('满')!
    const songs: MusicSong[] = Array.from({ length: MAX_SONGS_PER_PLAYLIST }, (_, i) => mk({ id: `s${i}` }))
    expect(s.addSongs(id, songs)).toBe(MAX_SONGS_PER_PLAYLIST)
    expect(s.addSong(id, mk({ id: 'last' }))).toBe('full')
    expect(s.getPlaylist(id)!.songs).toHaveLength(MAX_SONGS_PER_PLAYLIST)
  })

  it('快照裁剪：只保留 MusicSong 展示字段', () => {
    const s = useMusicPlaylistStore()
    const id = s.create('快照')!
    const song = mk({ id: 'a', title: 't', artist: 'ar', album: 'al', cover: 'c', duration: 100, source: 'x', vip: true, fee: 1 }) as MusicSong & { streamUrl: string }
    song.streamUrl = 'https://example.com/a.mp3'
    s.addSong(id, song)
    const stored = s.getPlaylist(id)!.songs[0]
    expect(stored).not.toHaveProperty('streamUrl')
    expect(stored).not.toHaveProperty('fee')
    expect(stored.vip).toBe(true)
    expect(stored.title).toBe('t')
  })

  it('addSongs 批量去重并返回新增数', () => {
    const s = useMusicPlaylistStore()
    const id = s.create('批')!
    expect(s.addSongs(id, [mk({ id: 'a' }), mk({ id: 'b' }), mk({ id: 'a' })])).toBe(2)
    expect(s.getPlaylist(id)!.songs).toHaveLength(2)
  })

  it('removeSong 按 (id, source) 移除并更新时间戳', () => {
    const s = useMusicPlaylistStore()
    const id = s.create('移')!
    s.addSong(id, mk({ id: 'a', source: 'netease' }))
    s.addSong(id, mk({ id: 'a', source: 'kuwo' }))
    s.removeSong(id, 'a', 'netease')
    const pl = s.getPlaylist(id)!
    expect(pl.songs).toHaveLength(1)
    expect(pl.songs[0].source).toBe('kuwo')
  })

  it('reorderSongs 支持拖拽移动，非法索引不写入', () => {
    const s = useMusicPlaylistStore()
    const id = s.create('排序')!
    s.addSongs(id, [mk({ id: 'a' }), mk({ id: 'b' }), mk({ id: 'c' })])
    s.reorderSongs(id, 2, 0)
    expect(s.getPlaylist(id)!.songs.map(song => song.id)).toEqual(['c', 'a', 'b'])

    s.reorderSongs(id, -1, 0)
    s.reorderSongs(id, 0, 99)
    s.reorderSongs(id, 1, 1)
    expect(s.getPlaylist(id)!.songs.map(song => song.id)).toEqual(['c', 'a', 'b'])
  })

  it('setCover 写入与清空自定义封面', () => {
    const s = useMusicPlaylistStore()
    const id = s.create('封面')!
    s.setCover(id, 'https://example.com/cover.jpg')
    expect(s.getPlaylist(id)!.cover).toBe('https://example.com/cover.jpg')

    s.setCover(id, '   ')
    expect(s.getPlaylist(id)!.cover).toBeUndefined()
  })
})
