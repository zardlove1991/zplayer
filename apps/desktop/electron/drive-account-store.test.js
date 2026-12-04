// drive-account-store 单测：归一化校验 / 加密编码可注入 / 覆盖与删除 / 坏档降级。
// pack/unpack 由调用方注入（生产是 safeStorage，测试是可逆 base64）。
import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createDriveAccountStore, normalizeDriveAccount } from './drive-account-store.js'

const dirs = []
async function tmpStore() {
  const dir = await mkdtemp(path.join(tmpdir(), 'zplayer-drive-'))
  dirs.push(dir)
  const file = path.join(dir, 'drive-accounts.json')
  const store = createDriveAccountStore({
    file,
    // 编码语义与生产一致：落盘字符串不是明文；'enc:' 前缀便于测试断言
    pack: list => `enc:${Buffer.from(JSON.stringify(list)).toString('base64')}`,
    unpack: text => JSON.parse(Buffer.from(text.replace(/^enc:/, ''), 'base64').toString('utf8')),
  })
  return { dir, file, store }
}
afterEach(async () => { await Promise.all(dirs.splice(0).map(d => rm(d, { recursive: true, force: true }))) })

describe('normalizeDriveAccount', () => {
  it('缺 id 时生成；provider/name/credential 必填', () => {
    const acc = normalizeDriveAccount({ provider: 'quark', name: '主账号', credential: '__pus=x; __uid=y' })
    expect(acc.id).toMatch(/^[a-z0-9-]{8,64}$/i)
    expect(() => normalizeDriveAccount({ provider: 'quark', name: '', credential: 'x' })).toThrow('账号名称不能为空')
    expect(() => normalizeDriveAccount({ provider: 'quark', name: 'a', credential: '' })).toThrow('凭据不能为空')
  })
})

describe('createDriveAccountStore', () => {
  it('保存后可列出；落盘内容不含明文凭据', async () => {
    const { file, store } = await tmpStore()
    const saved = await store.save({ provider: 'quark', name: '主账号', credential: '__pus=secret' })
    expect(saved.id).toBeTruthy()
    expect(await store.list()).toEqual([saved])
    const raw = await readFile(file, 'utf8')
    expect(raw).not.toContain('__pus=secret')
    expect(raw.startsWith('enc:')).toBe(true)
  })

  it('同 id 保存覆盖；remove 后列表为空', async () => {
    const { store } = await tmpStore()
    const saved = await store.save({ id: 'quark-1', provider: 'quark', name: 'a', credential: 'c1' })
    await store.save({ ...saved, name: 'b' })
    expect((await store.list())[0].name).toBe('b')
    await store.remove('quark-1')
    expect(await store.list()).toEqual([])
  })

  it('文件不存在 → 空列表', async () => {
    const { store } = await tmpStore()
    expect(await store.list()).toEqual([])
  })

  it('文件损坏 / unpack 抛错 → 报错而不是当空列表（避免 save 覆盖原文件）', async () => {
    const { file, store } = await tmpStore()
    await writeFile(file, 'not-encrypted', 'utf8')
    await expect(store.list()).rejects.toThrow('损坏')
    // 关键：list 失败时 save 也必须失败，且原文件一个字节都不动
    await expect(store.save({ provider: 'quark', name: 'a', credential: 'c' })).rejects.toThrow('损坏')
    expect(await readFile(file, 'utf8')).toBe('not-encrypted')
    await expect(store.remove('quark-1')).rejects.toThrow('损坏')
    expect(await readFile(file, 'utf8')).toBe('not-encrypted')
  })

  it('reset() 不读旧文件，直接写空列表（损坏恢复）', async () => {
    const { file, store } = await tmpStore()
    await writeFile(file, 'corrupted-garbage', 'utf8')
    // list/save/remove 都抛错
    await expect(store.list()).rejects.toThrow('损坏')
    // reset 不读旧文件，直接覆盖
    await store.reset()
    expect(await store.list()).toEqual([])
    // reset 后可以正常保存
    const saved = await store.save({ provider: 'quark', name: 'a', credential: 'c' })
    expect((await store.list()).map(a => a.id)).toEqual([saved.id])
  })
})