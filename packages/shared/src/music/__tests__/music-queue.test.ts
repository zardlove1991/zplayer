import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useMusicStore } from '../stores/music'
import type { MusicSong } from '../adapters/types'

const mk = (id: string, o: Partial<MusicSong> = {}): MusicSong => ({
  id,
  title: `歌${id}`,
  artist: '歌手',
  album: '',
  cover: '',
  duration: 180,
  source: 'kuwo',
  ...o,
})

/**
 * music store 队列算术表征测试（2026-10 C9 收编时补齐）：
 * mobile 早已消费 pickNext/next/prev，desktop/TV 的平行漂移版在 C9 删除后
 * 三端共用本实现——这里的断言就是三端共同的队列语义契约。
 *
 * 注：playlist 是 ref 数组，元素经 reactive 代理返回——与测试里造的原始对象
 * 引用不等，队列元素断言用 toEqual（值相等）；currentSong 是 shallowRef，
 * 返回原始引用，可用 toBe。
 */
describe('music store 队列算术', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('顺序 next/prev：到边界返回 null，不环绕', () => {
    const store = useMusicStore()
    const songs = [mk('1'), mk('2'), mk('3')]
    store.play(songs[0]!, songs)
    expect(store.next()).toEqual(songs[1])
    store.play(songs[2]!, songs)
    expect(store.next()).toBeNull()
    expect(store.prev()).toEqual(songs[1])
    store.play(songs[0]!, songs)
    expect(store.prev()).toBeNull()
  })

  it('当前曲不在队列时 next/prev 返回 null（不炸 findIndex -1 越界）', () => {
    const store = useMusicStore()
    store.play(mk('x'), [mk('1'), mk('2')])
    expect(store.next()).toBeNull()
    expect(store.prev()).toBeNull()
  })

  it('repeat-one + auto 重复当前曲；手动进顺序下一首（C9 bug② 回归）', () => {
    const store = useMusicStore()
    const songs = [mk('1'), mk('2')]
    store.playMode = 'repeat-one'
    store.play(songs[0]!, songs)
    expect(store.pickNext({ auto: true })).toBe(store.currentSong)
    expect(store.pickNext({ auto: false })).toEqual(songs[1])
  })

  it('随机模式不重摇当前曲（C9 bug① 回归：Math.random=0 旧实现会命中当前曲）', () => {
    const store = useMusicStore()
    const songs = [mk('1'), mk('2'), mk('3')]
    store.playMode = 'shuffle'
    store.play(songs[0]!, songs)
    const spy = vi.spyOn(Math, 'random').mockReturnValue(0)
    const picked = store.pickNext({ auto: false })
    spy.mockRestore()
    expect(picked).toEqual(songs[1])
  })

  it('随机模式 50 次抽样永不返回当前曲', () => {
    const store = useMusicStore()
    const songs = [mk('1'), mk('2'), mk('3'), mk('4')]
    store.playMode = 'shuffle'
    store.play(songs[0]!, songs)
    for (let i = 0; i < 50; i++) {
      const picked = store.pickNext({ auto: true })
      expect(picked).not.toBeNull()
      expect(picked!.id).not.toBe('1')
      expect(songs.some(s => s.id === picked!.id)).toBe(true)
    }
  })

  it('随机模式队列全是同一首的重复项时不死循环，退化为重播当前曲', () => {
    const store = useMusicStore()
    store.playMode = 'shuffle'
    store.play(mk('1'), [mk('1'), mk('1'), mk('1')])
    // 旧 while 重摇实现在此输入下永不退出（UI 冻结）；过滤式必然终止
    expect(store.pickNext({ auto: false })).toBe(store.currentSong)
  })

  it('随机模式单曲队列回退当前曲（避免静音）', () => {
    const store = useMusicStore()
    const songs = [mk('1')]
    store.playMode = 'shuffle'
    store.play(songs[0]!, songs)
    expect(store.pickNext({ auto: false })).toBe(store.currentSong)
  })

  it('cyclePlayMode 按 sequence → repeat-one → shuffle 轮换', () => {
    const store = useMusicStore()
    expect(store.playMode).toBe('sequence')
    expect(store.cyclePlayMode()).toBe('repeat-one')
    expect(store.cyclePlayMode()).toBe('shuffle')
    expect(store.cyclePlayMode()).toBe('sequence')
  })

  it('insertAfterCurrent：无当前歌插队首，有当前歌插其后', () => {
    const store = useMusicStore()
    const songs = [mk('1'), mk('2')]
    const extra = mk('3')
    store.insertAfterCurrent(extra)
    expect(store.playlist[0]).toEqual(extra)
    store.play(songs[0]!, songs)
    const extra2 = mk('4')
    store.insertAfterCurrent(extra2)
    expect(store.playlist[1]).toEqual(extra2)
  })

  it('clearQueue 清空队列但保留 currentSong，next() 随之返回 null', () => {
    const store = useMusicStore()
    const songs = [mk('1'), mk('2')]
    store.play(songs[0]!, songs)
    store.clearQueue()
    expect(store.playlist).toHaveLength(0)
    expect(store.currentSong).toEqual(songs[0])
    expect(store.next()).toBeNull()
  })

  it('removeAt 越界为 no-op，合法下标删除', () => {
    const store = useMusicStore()
    const songs = [mk('1'), mk('2')]
    store.play(songs[0]!, songs)
    store.removeAt(5)
    expect(store.playlist).toHaveLength(2)
    store.removeAt(1)
    expect(store.playlist).toHaveLength(1)
    expect(store.playlist[0]).toEqual(songs[0])
  })
})
