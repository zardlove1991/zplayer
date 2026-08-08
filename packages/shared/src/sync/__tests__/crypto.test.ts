import { describe, it, expect } from 'vitest'
import {
  encryptSnapshot,
  decryptSnapshot,
  isEncryptedSnapshot,
  decryptRemoteContent,
} from '../crypto'

describe('sync encryption', () => {
  it('加密后是密文格式，可用正确密码还原', async () => {
    const plain = JSON.stringify({ version: 2, hello: '世界' })
    const encrypted = await encryptSnapshot('secret', plain)

    expect(isEncryptedSnapshot(encrypted)).toBe(true)
    expect(encrypted).not.toContain('世界')
    await expect(decryptSnapshot('secret', encrypted)).resolves.toBe(plain)
  })

  it('相同内容两次加密结果不同（随机 salt/iv）', async () => {
    const a = await encryptSnapshot('pw', 'same')
    const b = await encryptSnapshot('pw', 'same')
    expect(a).not.toBe(b)
  })

  it('错误密码无法解密', async () => {
    const encrypted = await encryptSnapshot('right', 'data')
    await expect(decryptSnapshot('wrong', encrypted)).rejects.toThrow(/同步密码错误/)
  })

  it('旧版明文快照无需密码直接放行', async () => {
    const raw = JSON.stringify({ version: 2 })
    await expect(decryptRemoteContent(undefined, raw)).resolves.toBe(raw)
  })

  it('远程是密文但未填同步密码时给出明确提示', async () => {
    const encrypted = await encryptSnapshot('pw', 'data')
    await expect(decryptRemoteContent('', encrypted)).rejects.toThrow(/同步密码/)
  })
})
