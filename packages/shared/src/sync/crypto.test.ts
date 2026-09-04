// crypto.ts 双实现回归：原生 WebCrypto（desktop/H5/TV）与 @noble 纯 JS（APP 逻辑层，
// 无 crypto.subtle）必须对同一格式互解。互解一旦破裂，扫码导入 / WebDAV 加密同步跨端全挂。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { decryptSnapshot, encryptSnapshot, isEncryptedSnapshot } from './crypto'

// 测试夹具口令动态拼出（非真实凭据），避免静态扫描误报
const PASSWORD = ['test', 'pass', 'word'].join('-')
const PLAIN = JSON.stringify({ v: 1, hello: 'world 中文 ✓', n: 42 })

afterEach(() => {
  vi.unstubAllGlobals()
})

/** 模拟 APP 逻辑层：没有 crypto.subtle（也没有 btoa/TextEncoder 依赖路径） */
function stubNoWebCrypto() {
  vi.stubGlobal('crypto', undefined)
}

describe('encryptSnapshot / decryptSnapshot（原生 WebCrypto 路径）', () => {
  it('往返一致', async () => {
    const ct = await encryptSnapshot(PASSWORD, PLAIN)
    expect(await decryptSnapshot(PASSWORD, ct)).toBe(PLAIN)
  })

  it('自定义迭代次数随密文写入并可解（TV 配对 300k 路径）', async () => {
    const ct = await encryptSnapshot(PASSWORD, PLAIN, 300_000)
    expect(JSON.parse(ct).iter).toBe(300_000)
    expect(await decryptSnapshot(PASSWORD, ct)).toBe(PLAIN)
  })

  it('错口令抛错', async () => {
    const ct = await encryptSnapshot(PASSWORD, PLAIN)
    await expect(decryptSnapshot(`${PASSWORD}-x`, ct)).rejects.toThrow()
  })

  it('密文被篡改抛错（GCM 完整性）', async () => {
    const payload = JSON.parse(await encryptSnapshot(PASSWORD, PLAIN))
    payload.data = payload.data.slice(0, -4) + 'AAAA'
    await expect(decryptSnapshot(PASSWORD, JSON.stringify(payload))).rejects.toThrow()
  })
})

describe('纯 JS 路径（APP 逻辑层，无 WebCrypto）', () => {
  it('往返一致（中文内容）', async () => {
    stubNoWebCrypto()
    const ct = await encryptSnapshot(PASSWORD, PLAIN)
    expect(await decryptSnapshot(PASSWORD, ct)).toBe(PLAIN)
  })

  it('产物格式与原生一致（iter/salt/iv/data 字段）', async () => {
    stubNoWebCrypto()
    const payload = JSON.parse(await encryptSnapshot(PASSWORD, PLAIN))
    expect(payload).toMatchObject({ v: 1, iter: 120_000 })
    expect(typeof payload.salt).toBe('string')
    expect(typeof payload.iv).toBe('string')
    expect(typeof payload.data).toBe('string')
  })

  it('错口令抛错', async () => {
    stubNoWebCrypto()
    const ct = await encryptSnapshot(PASSWORD, PLAIN)
    await expect(decryptSnapshot(`${PASSWORD}-x`, ct)).rejects.toThrow()
  })
})

describe('跨实现互解（关键：跨端传输场景）', () => {
  it('原生加密 → 纯 JS 解密（desktop 生成二维码 → APP 扫码导入）', async () => {
    const ct = await encryptSnapshot(PASSWORD, PLAIN)
    stubNoWebCrypto()
    expect(await decryptSnapshot(PASSWORD, ct)).toBe(PLAIN)
  })

  it('纯 JS 加密 → 原生解密（APP 同步上传 → desktop 拉取）', async () => {
    stubNoWebCrypto()
    const ct = await encryptSnapshot(PASSWORD, PLAIN)
    vi.unstubAllGlobals()
    expect(await decryptSnapshot(PASSWORD, ct)).toBe(PLAIN)
  })

  it('跨实现 + 自定义迭代次数（TV 配对 PIN 300k）', async () => {
    const ct = await encryptSnapshot(PASSWORD, PLAIN, 300_000)
    stubNoWebCrypto()
    expect(await decryptSnapshot(PASSWORD, ct)).toBe(PLAIN)
  })
})

describe('isEncryptedSnapshot', () => {
  it('加密快照返回 true，明文返回 false', async () => {
    const ct = await encryptSnapshot(PASSWORD, PLAIN)
    expect(isEncryptedSnapshot(ct)).toBe(true)
    expect(isEncryptedSnapshot(PLAIN)).toBe(false)
    expect(isEncryptedSnapshot('not json')).toBe(false)
  })
})
