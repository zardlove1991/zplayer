// gzip v2 信封测试：压缩管线 + 向后兼容（v1 信封 / 明文直通）。
import { describe, it, expect } from 'vitest'
import {
  encryptSnapshot,
  encryptSnapshotGzip,
  decryptSnapshot,
  decryptRemoteContent,
  isEncryptedSnapshot,
  isCompressedSnapshot,
} from '../crypto'

const PLAIN = JSON.stringify({
  msg: '你好，世界 🎬 emoji/CJK 混排',
  n: 123,
  pad: 'x'.repeat(2000),
})

describe('v2 gzip 信封', () => {
  it('encryptSnapshotGzip → decryptRemoteContent 往返还原', async () => {
    const raw = await encryptSnapshotGzip('密码123', PLAIN)
    expect(isCompressedSnapshot(raw)).toBe(true)
    expect(isEncryptedSnapshot(raw)).toBe(false)
    expect(await decryptRemoteContent('密码123', raw)).toBe(PLAIN)
  })

  it('信封形状 v:2/comp:gzip 且不含明文子串', async () => {
    const raw = await encryptSnapshotGzip('pw', PLAIN)
    const envelope = JSON.parse(raw)
    expect(envelope).toMatchObject({ v: 2, comp: 'gzip' })
    expect(typeof envelope.iter).toBe('number')
    expect(typeof envelope.salt).toBe('string')
    expect(typeof envelope.iv).toBe('string')
    expect(typeof envelope.data).toBe('string')
    expect(raw).not.toContain('你好，世界')
  })

  it('旧 v1 信封经 decryptRemoteContent 仍可读（存量 WebDAV 快照兼容）', async () => {
    const raw = await encryptSnapshot('pw', PLAIN)
    expect(isEncryptedSnapshot(raw)).toBe(true)
    expect(isCompressedSnapshot(raw)).toBe(false)
    expect(await decryptRemoteContent('pw', raw)).toBe(PLAIN)
  })

  it('旧版明文快照直通', async () => {
    expect(await decryptRemoteContent(undefined, PLAIN)).toBe(PLAIN)
  })

  it('v2 无密码抛「请填写同步密码」', async () => {
    const raw = await encryptSnapshotGzip('pw', PLAIN)
    await expect(decryptRemoteContent(undefined, raw)).rejects.toThrow('同步密码')
  })

  it('v2 密码错误报统一错误（不泄露原因）', async () => {
    const raw = await encryptSnapshotGzip('pw', PLAIN)
    await expect(decryptRemoteContent('wrong', raw)).rejects.toThrow('同步密码错误或远程数据已损坏')
  })

  it('压缩有效性：可压缩内容整体小于明文（含 base64 膨胀后）', async () => {
    const raw = await encryptSnapshotGzip('pw', PLAIN)
    expect(raw.length).toBeLessThan(PLAIN.length)
  })

  it('v1 encryptSnapshot 输出形状不变（防字节级重构漂移）', async () => {
    const raw = await encryptSnapshot('pw', PLAIN)
    const envelope = JSON.parse(raw)
    expect(Object.keys(envelope).sort()).toEqual(['data', 'iter', 'iv', 'salt', 'v'])
    expect(envelope.v).toBe(1)
    expect(await decryptSnapshot('pw', raw)).toBe(PLAIN)
  })
})
