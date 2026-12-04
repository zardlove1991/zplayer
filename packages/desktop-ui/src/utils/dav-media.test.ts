// 文件名解析与 sidecar 选择：媒体墙取图的第一级判据。
import { describe, expect, it } from 'vitest'
import { isThumbableVideo, parseMediaName, pickSidecarImage } from './dav-media'

const entry = (name: string, isDir = false) => ({
  href: `/${name}`, name, isDir,
}) as any

describe('parseMediaName', () => {
  it('电影：年份后全部截断', () => {
    expect(parseMediaName('Interstellar.2014.2160p.BluRay.x265.mkv'))
      .toEqual({ title: 'Interstellar', year: '2014' })
  })
  it('剧集：SxxExx 与质量标签不算片名', () => {
    expect(parseMediaName('怪奇物语.S01E03.1080p.WEB-DL.mp4'))
      .toEqual({ title: '怪奇物语' })
  })
  it('中文名 + 年份 + 国语中字', () => {
    expect(parseMediaName('让子弹飞 2010 国语中字.mp4'))
      .toEqual({ title: '让子弹飞', year: '2010' })
  })
  it('无年份：整名作片名', () => {
    expect(parseMediaName('家庭录像.mp4')).toEqual({ title: '家庭录像' })
  })
  it('片名自带年份（Blade Runner 2049 / 1917）取最后一个独立年份', () => {
    expect(parseMediaName('Blade.Runner.2049.2017.1080p.BluRay.mkv'))
      .toEqual({ title: 'Blade Runner 2049', year: '2017' })
    expect(parseMediaName('1917.2019.1080p.BluRay.mp4'))
      .toEqual({ title: '1917', year: '2019' })
  })
})

describe('sidecar', () => {
  it('同名图片优先（大小写不敏感）', () => {
    expect(pickSidecarImage('A.mp4', [entry('a.jpg'), entry('poster.jpg')])?.name).toBe('a.jpg')
  })
  it('跳过目录项；同名图缺失时按 poster→folder→cover 顺序', () => {
    const dir = { href: '/A.jpg/', name: 'A.jpg', isDir: true } as any
    expect(pickSidecarImage('A.mp4', [dir])).toBeNull()
    expect(pickSidecarImage('A.mp4', [entry('cover.webp'), entry('folder.png')])?.name).toBe('folder.png')
  })
  it('分集封面优先于剧集总封面（与兄弟顺序无关）', () => {
    const siblings = [entry('Show.jpg'), entry('Show.S01E01.jpg')]
    expect(pickSidecarImage('Show.S01E01.1080p.mp4', siblings)?.name).toBe('Show.S01E01.jpg')
    expect(pickSidecarImage('Show.S01E01.1080p.mp4', [...siblings].reverse())?.name).toBe('Show.S01E01.jpg')
  })
  it('系列片取最长前缀的同系列封面', () => {
    const siblings = [entry('The.Matrix.jpg'), entry('The.Matrix.Reloaded.jpg')]
    expect(pickSidecarImage('The.Matrix.Reloaded.2003.1080p.mp4', siblings)?.name)
      .toBe('The.Matrix.Reloaded.jpg')
  })
})

describe('isThumbableVideo', () => {
  it('只放行 <video> 能解码的格式', () => {
    expect(isThumbableVideo('A.MP4')).toBe(true)
    expect(isThumbableVideo('A.mkv')).toBe(false)
    expect(isThumbableVideo('A.avi')).toBe(false)
  })
})