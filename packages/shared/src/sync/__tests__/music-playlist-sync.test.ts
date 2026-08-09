import { describe, it, expect, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

import { useSync } from '../useSync'
import type { SyncTransport } from '../transport'
import { useSettingStore } from '../../video/stores/setting'
import { useMusicPlaylistStore } from '../../music/stores/music-playlist'
import type { MusicSong } from '../../music/adapters/types'

const CONFIG = {
  url: 'https://webdav.example.com/dav',
  remotePath: '/zplayer-sync',
  username: 'user',
  password: 'pass',
}

class MemoryTransport implements SyncTransport {
  remote: string | null = null

  async testConnection(): Promise<boolean> {
    return true
  }

  async ensureDir(): Promise<void> {}

  async upload(_config: any, _filename: string, content: string): Promise<void> {
    this.remote = content
  }

  async download(_config: any, _filename: string): Promise<string | null> {
    return this.remote
  }
}

function makeSong(id: string, source = 'netease'): MusicSong {
  return { id, title: `歌曲 ${id}`, artist: '歌手', album: '专辑', cover: '', duration: 180, source }
}

describe('sync flow：用户歌单跨端合并', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('A 端建歌单，B 端拉取；两端各加一首歌后合并为并集', async () => {
    const transport = new MemoryTransport()

    // A 端：建歌单 + 歌曲 s1，上传
    setActivePinia(createPinia())
    const syncA = useSync(transport)
    useSettingStore().webdavConfig = { ...CONFIG }
    const id = useMusicPlaylistStore().create('我的歌单')!
    useMusicPlaylistStore().addSong(id, makeSong('s1'))
    await syncA.sync()

    // B 端：拉取到歌单，加歌曲 s2 后上传
    setActivePinia(createPinia())
    const syncB = useSync(transport)
    useSettingStore().webdavConfig = { ...CONFIG }
    await syncB.sync()
    const plB = useMusicPlaylistStore().getPlaylist(id)!
    expect(plB.songs).toHaveLength(1)
    expect(plB.songs[0].id).toBe('s1')
    useMusicPlaylistStore().addSong(id, makeSong('s2'))
    await syncB.sync()

    // A 端：再同步 → 歌曲并集，且名字保留较新的（B 端若改过名）
    setActivePinia(createPinia())
    const syncA2 = useSync(transport)
    useSettingStore().webdavConfig = { ...CONFIG }
    await syncA2.sync()
    const plA = useMusicPlaylistStore().getPlaylist(id)!
    expect(plA.songs.map(s => s.id).sort()).toEqual(['s1', 's2'])
  })

  it('同曲目重复添加不产生重复（(id, source) 去重）', async () => {
    const transport = new MemoryTransport()
    setActivePinia(createPinia())
    const sync = useSync(transport)
    useSettingStore().webdavConfig = { ...CONFIG }
    const id = useMusicPlaylistStore().create('去重')!
    useMusicPlaylistStore().addSong(id, makeSong('s1'))
    await sync.sync()

    // 模拟另一端给同一歌单加了同一首歌（同 key 冲突合并）
    transport.remote = JSON.stringify({
      version: 2,
      deviceId: 'dev-b',
      exportedAt: Date.now(),
      stores: {
        'music-playlist': {
          playlists: [{
            id,
            name: '去重',
            songs: [makeSong('s1')],
            createdAt: 1000,
            updatedAt: 2000,
          }],
        },
      },
      deleted: {},
      scalarTs: {},
    })
    await sync.sync()
    const pl = useMusicPlaylistStore().getPlaylist(id)!
    expect(pl.songs).toHaveLength(1)
  })

  it('A 端删除歌单后，B 端同步不再复活', async () => {
    const transport = new MemoryTransport()
    setActivePinia(createPinia())
    const syncA = useSync(transport)
    useSettingStore().webdavConfig = { ...CONFIG }
    const id = useMusicPlaylistStore().create('待删')!
    await syncA.sync()

    // B 端先同步拿到歌单
    setActivePinia(createPinia())
    const syncB = useSync(transport)
    useSettingStore().webdavConfig = { ...CONFIG }
    await syncB.sync()
    expect(useMusicPlaylistStore().getPlaylist(id)).toBeDefined()

    // A 端：先同步记录基准，再删除并同步 → 产生墓碑
    setActivePinia(createPinia())
    const syncA2 = useSync(transport)
    useSettingStore().webdavConfig = { ...CONFIG }
    await syncA2.sync()
    useMusicPlaylistStore().remove(id)
    await syncA2.sync()
    const remote = JSON.parse(transport.remote!)
    expect(remote.stores['music-playlist'].playlists).toHaveLength(0)
    expect(Object.keys(remote.deleted['music-playlist'])).toContain(id)

    // B 端：再次同步后，本地歌单被墓碑过滤
    setActivePinia(createPinia())
    const syncB2 = useSync(transport)
    useSettingStore().webdavConfig = { ...CONFIG }
    await syncB2.sync()
    expect(useMusicPlaylistStore().getPlaylist(id)).toBeUndefined()
    expect(useMusicPlaylistStore().playlists).toHaveLength(0)
  })

  it('forcePull 以远程为权威整组恢复歌单', async () => {
    const transport = new MemoryTransport()
    transport.remote = JSON.stringify({
      version: 2,
      deviceId: 'dev-a',
      exportedAt: Date.now(),
      stores: {
        'music-playlist': {
          playlists: [{
            id: 'p-remote',
            name: '远程歌单',
            songs: [makeSong('r1')],
            createdAt: 1000,
            updatedAt: 1000,
          }],
        },
      },
      deleted: {},
      scalarTs: {},
    })

    const sync = useSync(transport)
    useSettingStore().webdavConfig = { ...CONFIG }
    await sync.forcePull()

    expect(useMusicPlaylistStore().playlists).toHaveLength(1)
    expect(useMusicPlaylistStore().getPlaylist('p-remote')?.name).toBe('远程歌单')
  })

  it('已知边界：A 端移除单曲同步后会被并集策略复活（MVP 接受）', async () => {
    const transport = new MemoryTransport()
    setActivePinia(createPinia())
    const syncA = useSync(transport)
    useSettingStore().webdavConfig = { ...CONFIG }
    const id = useMusicPlaylistStore().create('边界')!
    useMusicPlaylistStore().addSong(id, makeSong('s1'))
    await syncA.sync()

    // B 端同步拿到歌单（本地保留快照）
    setActivePinia(createPinia())
    const syncB = useSync(transport)
    useSettingStore().webdavConfig = { ...CONFIG }
    await syncB.sync()
    expect(useMusicPlaylistStore().getPlaylist(id)!.songs).toHaveLength(1)

    // A 端移除 s1：本地立即生效
    useMusicPlaylistStore().removeSong(id, 's1', 'netease')
    expect(useMusicPlaylistStore().getPlaylist(id)!.songs).toHaveLength(0)

    // 已知边界：sync 的 pull 阶段会把远程快照里的 s1 按 (id, source) 并集合并回本地，
    // push 阶段再上传 → 移除单曲无法跨端传播（清空同理），MVP 接受该取舍
    await syncA.sync()
    expect(useMusicPlaylistStore().getPlaylist(id)!.songs.map(s => s.id)).toEqual(['s1'])
    const remote = JSON.parse(transport.remote!)
    expect(remote.stores['music-playlist'].playlists[0].songs).toHaveLength(1)

    // B 端未做任何改动，再次同步 → s1 仍在（从未消失过）
    await syncB.sync()
    expect(useMusicPlaylistStore().getPlaylist(id)!.songs.map(s => s.id)).toEqual(['s1'])
  })

  it('A 端重命名歌单后，B 端同步获得新名字（歌单级 LWW）', async () => {
    const transport = new MemoryTransport()
    setActivePinia(createPinia())
    const syncA = useSync(transport)
    useSettingStore().webdavConfig = { ...CONFIG }
    const id = useMusicPlaylistStore().create('旧名')!
    await syncA.sync()

    setActivePinia(createPinia())
    const syncB = useSync(transport)
    useSettingStore().webdavConfig = { ...CONFIG }
    await syncB.sync()
    expect(useMusicPlaylistStore().getPlaylist(id)!.name).toBe('旧名')

    useMusicPlaylistStore().rename(id, '新名')
    await syncA.sync()

    await syncB.sync()
    expect(useMusicPlaylistStore().getPlaylist(id)!.name).toBe('新名')
  })
})
