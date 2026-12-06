// 文件名解析与 sidecar 选择：媒体墙取图的第一级判据。
import { describe, expect, it } from 'vitest'
import { isThumbableVideo, parseAudioName, parseMediaName, pickFolderInsideCover, pickSidecarImage, pickSidecarLrc } from './dav-media'

const entry = (name: string, isDir = false) => ({
  href: `/${name}`, name, isDir,
}) as any

describe('parseMediaName', () => {
  it('电影：年份后全部截断', () => {
    expect(parseMediaName('Interstellar.2014.2160p.BluRay.x265.mkv'))
      .toEqual({ title: 'Interstellar', year: '2014' })
  })
  it('剧集：SxxExx 与质量标签不算片名（并解出季/集号）', () => {
    expect(parseMediaName('怪奇物语.S01E03.1080p.WEB-DL.mp4'))
      .toEqual({ title: '怪奇物语', season: 1, episode: 3 })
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

describe('parseMediaName 剧集解析', () => {
  it('前置编码标签整段丢掉：[] 里是纯 ASCII 时', () => {
    expect(parseMediaName('[H265]剑来_09_1080P.mp4'))
      .toEqual({ title: '剑来', episode: 9 })
  })
  it('方括号里是中文时保留内容（那是片名不是标签）', () => {
    expect(parseMediaName('[剑来] 01.mp4').title).toBe('剑来')
  })
  it('结尾裸数字当集号（剑来01 → 剑来）', () => {
    expect(parseMediaName('剑来01.mp4')).toEqual({ title: '剑来', episode: 1 })
    expect(parseMediaName('剑来第08集.mp4')).toEqual({ title: '剑来', episode: 8 })
  })
  it('中文噪声标签能被清掉（\b 对汉字无效，必须单独处理）', () => {
    expect(parseMediaName('剑来.国语.1080P.mp4').title).toBe('剑来')
    expect(parseMediaName('剑来-1080P高清国语版.mp4').title).toBe('剑来')
  })
  it('电影名里的数字不当集号', () => {
    expect(parseMediaName('Movie 2.mp4').title).toBe('Movie 2')
    expect(parseMediaName('1917.mp4').title).toBe('1917')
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
  it('刮削器风格的「片名 - poster.jpg」也认，poster 优先于 fanart', () => {
    const siblings = [entry('Interstellar (2014) - fanart.jpg'), entry('Interstellar (2014) - poster.jpg')]
    expect(pickSidecarImage('Interstellar (2014).mkv', siblings)?.name)
      .toBe('Interstellar (2014) - poster.jpg')
    expect(pickSidecarImage('Interstellar.2014.1080p.BluRay.mkv', siblings)?.name)
      .toBe('Interstellar (2014) - poster.jpg')
  })
  it('同名主体 + 后缀装饰（movie-poster / movie.fanart）', () => {
    expect(pickSidecarImage('movie.mkv', [entry('movie-poster.jpg')])?.name).toBe('movie-poster.jpg')
    expect(pickSidecarImage('movie.mkv', [entry('movie.fanart.jpg')])?.name).toBe('movie.fanart.jpg')
  })
})

describe('目录内置封面', () => {
  it('cover.jpg 优先，且大小写不敏感', () => {
    expect(pickFolderInsideCover([entry('Cover.JPG'), entry('song.flac')])?.name).toBe('Cover.JPG')
  })
  it('cover 优先于 folder/poster/front（Kodi/Emby 命名兜底）', () => {
    const files = [entry('front.jpg'), entry('poster.png'), entry('folder.webp'), entry('cover.jpeg')]
    expect(pickFolderInsideCover(files)?.name).toBe('cover.jpeg')
    expect(pickFolderInsideCover(files.filter(f => f.name !== 'cover.jpeg'))?.name).toBe('folder.webp')
  })
  it('同主体不同格式按扩展名顺序；跳过目录与不认识的图', () => {
    expect(pickFolderInsideCover([entry('cover.webp'), entry('cover.jpg'), { ...entry('cover.png'), isDir: true }])?.name)
      .toBe('cover.jpg')
    expect(pickFolderInsideCover([entry('fanart.jpg'), entry('note.txt')])).toBeNull()
  })
})

describe('parseAudioName', () => {
  it('歌手 - 歌名', () => {
    expect(parseAudioName('曾沛慈 - 多年后.flac')).toEqual({ title: '多年后', artist: '曾沛慈' })
  })
  it('音轨号前缀', () => {
    expect(parseAudioName('01. 多年后.mp3')).toEqual({ title: '多年后', track: 1 })
  })
  it('无歌手分隔时只给标题（歌手由文件夹兜底）', () => {
    expect(parseAudioName('多年后.flac')).toEqual({ title: '多年后' })
  })
  it('歌名中的连字符不误拆', () => {
    expect(parseAudioName('Rock-Roll.mp3')).toEqual({ title: 'Rock-Roll' })
  })
})

describe('pickSidecarLrc', () => {
  it('只认同名 .lrc，大小写不敏感', () => {
    const siblings = [entry('曾沛慈 - 多年后.LRC'), entry('别的歌.lrc')]
    expect(pickSidecarLrc('曾沛慈 - 多年后.flac', siblings)?.name).toBe('曾沛慈 - 多年后.LRC')
    expect(pickSidecarLrc('曾沛慈 - 多年后.flac', [entry('别的歌.lrc')])).toBeNull()
  })
  it('跳过目录项', () => {
    const dir = { href: '/A.lrc/', name: 'A.lrc', isDir: true } as any
    expect(pickSidecarLrc('A.flac', [dir])).toBeNull()
  })
})

describe('isThumbableVideo', () => {
  it('放行 Chromium 实测可解的封装（mkv 可用），TS / AVI 排除', () => {
    expect(isThumbableVideo('A.MP4')).toBe(true)
    // 实测 Chromium（Electron 同源）能 demux Matroska 里的 H.264，所以 mkv 放行；
    // 能否解出画面取决于内部编码（HEVC 等解不了时抽帧失败会自动落回图标）。
    expect(isThumbableVideo('A.mkv')).toBe(true)
    // TS 只有在 URL 以 .ts 结尾时才被 Chromium 选中 demuxer；我们的代理 URL 是
    // /dav?path=/x.ts，扩展名在 query 里，会直接 MEDIA_ERR_SRC_NOT_SUPPORTED，故不放行。
    expect(isThumbableVideo('A.ts')).toBe(false)
    expect(isThumbableVideo('A.avi')).toBe(false)
  })
})