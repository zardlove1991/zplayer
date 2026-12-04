// @vitest-environment happy-dom
// WebDAV 列目录：href 归一（绝对 URL）+ 子目录 404 换写法重试 + 401 文案。
import { afterAll, beforeEach, expect, it } from 'vitest'
import { resetDesktopPlatformForTest, setDesktopPlatform } from '@/platform/current'
import { createFakePlatform } from '../../test/fake-platform'
import { listWebDAVDir } from './webdav'

const fake = createFakePlatform()
setDesktopPlatform(fake.platform)
afterAll(() => { resetDesktopPlatformForTest() })

const CONFIG = { url: 'http://192.168.1.10:5005', username: 'u', password: 'p', remotePath: '/' }

const XML_ABSOLUTE_HREF = `<?xml version="1.0"?>
<D:multistatus xmlns:D="DAV:">
  <D:response>
    <D:href>http://192.168.1.10:5005/TV/</D:href>
    <D:propstat><D:prop><D:displayname>TV</D:displayname><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat>
  </D:response>
  <D:response>
    <D:href>http://192.168.1.10:5005/TV/a.mp4</D:href>
    <D:propstat><D:prop><D:displayname>a.mp4</D:displayname><D:resourcetype/><D:getcontentlength>1</D:getcontentlength></D:prop></D:propstat>
  </D:response>
</D:multistatus>`

beforeEach(() => {
  fake.legacy.invokeLog.length = 0
})

it('绝对 URL 的 href 归一为路径（否则拼进下一次 PROPFIND 会 404）', async () => {
  fake.legacy.respond('zplayer:fetch', () => ({ statusCode: 207, data: XML_ABSOLUTE_HREF }))

  const entries = await listWebDAVDir(CONFIG)

  expect(entries.map(e => e.href)).toEqual(['/TV/', '/TV/a.mp4'])
  expect(entries[0]!.isDir).toBe(true)
  expect(entries[1]!.isDir).toBe(false)
})

it('子目录带尾斜杠 404 时，去掉斜杠重试一次', async () => {
  fake.legacy.respond('zplayer:fetch', (data: any) =>
    data.url.endsWith('/TV/') ? { statusCode: 404, data: '' } : { statusCode: 207, data: XML_ABSOLUTE_HREF })

  const entries = await listWebDAVDir({ ...CONFIG, remotePath: '/TV' })

  // 目录自身被跳过，只剩里面的文件；文件名不带尾斜杠
  expect(entries.map(e => e.href)).toEqual(['/a.mp4'])
  const urls = fake.legacy.invokeLog.filter(l => l.channel === 'zplayer:fetch').map(l => (l.data as any).url)
  expect(urls).toEqual(['http://192.168.1.10:5005/TV/', 'http://192.168.1.10:5005/TV'])
})

it('去尾斜杠重试后，目录自身 href 无尾斜杠时仍被跳过', async () => {
  const xmlNoSlash = `<?xml version="1.0"?>
<D:multistatus xmlns:D="DAV:">
  <D:response><D:href>/TV</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>
  <D:response><D:href>/TV/a.mp4</D:href><D:propstat><D:prop><D:resourcetype/><D:getcontentlength>1</D:getcontentlength></D:prop></D:propstat></D:response>
</D:multistatus>`
  fake.legacy.respond('zplayer:fetch', (data: any) =>
    data.url.endsWith('/TV/') ? { statusCode: 404, data: '' } : { statusCode: 207, data: xmlNoSlash })
  const entries = await listWebDAVDir({ ...CONFIG, remotePath: '/TV' })
  expect(entries.map(e => e.href)).toEqual(['/a.mp4']) // 自身被跳过
})

it('401 直接给出认证失败文案，且不重试', async () => {
  fake.legacy.respond('zplayer:fetch', () => ({ statusCode: 401, data: '' }))

  await expect(listWebDAVDir(CONFIG)).rejects.toThrow('WebDAV 认证失败（401）')
  expect(fake.legacy.invokeLog).toHaveLength(1)
})