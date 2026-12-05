import { beforeEach, describe, expect, it, vi } from 'vitest'

// vi.mock 提升：外部变量必须走 vi.hoisted
const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }))
vi.mock('@zplayer/shared/core', () => ({ useHttpClient: () => ({ request: requestMock }) }))

import { NeteaseAdapter } from '../adapters/netease'

describe('NeteaseAdapter.searchArtists（歌手文件夹封面）', () => {
  const adapter = new NeteaseAdapter()

  beforeEach(() => {
    requestMock.mockReset()
  })

  it('明文 GET type=100，映射歌手头像并压到 300x300', async () => {
    requestMock.mockResolvedValue({
      data: { result: { artists: [{
        id: 6452, name: '周杰伦', alias: ['Jay Chou', '周董'], musicSize: 591, albumSize: 46,
        img1v1Url: 'https://p1.music.126.net/face.jpg?param=640y640',
        picUrl: 'https://p1.music.126.net/raw.jpg',
      }] } },
    })
    const artists = await adapter.searchArtists('  周杰伦  ')
    expect(requestMock).toHaveBeenCalledWith(expect.objectContaining({
      method: 'GET',
      url: expect.stringContaining('type=100'),
    }))
    expect(requestMock.mock.calls[0][0].url).toContain(encodeURIComponent('周杰伦'))
    expect(artists).toEqual([{
      id: '6452', name: '周杰伦', alias: ['Jay Chou', '周董'],
      avatar: 'https://p1.music.126.net/face.jpg?param=300y300',
      songCount: 591, albumCount: 46, source: 'netease',
    }])
  })

  it('img1v1Url 缺失时用 picUrl；空关键词与网络异常都不发请求/返回空', async () => {
    requestMock.mockResolvedValue({
      data: { result: { artists: [{ id: 1, name: 'A', picUrl: 'https://p1.music.126.net/a.jpg' }] } },
    })
    expect((await adapter.searchArtists('A'))[0].avatar).toBe('https://p1.music.126.net/a.jpg?param=300y300')

    expect(await adapter.searchArtists('  ')).toEqual([])
    expect(requestMock).toHaveBeenCalledTimes(1)

    requestMock.mockRejectedValueOnce(new Error('offline'))
    expect(await adapter.searchArtists('B')).toEqual([])
  })
})
