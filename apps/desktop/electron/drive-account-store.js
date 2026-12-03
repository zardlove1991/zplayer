// ========== 网盘账号存储（Electron 主进程） ==========
// 账号凭据（夸克 Cookie 等）落 userData/drive-accounts.json，编码由调用方注入：
// 生产用 safeStorage（Windows DPAPI / macOS Keychain / Linux libsecret），测试用可逆编码。
// 文件损坏 / 解密失败一律当空列表处理——用户重新填，不阻塞应用启动。
// 写路径串行化 + 临时文件 rename，避免并发保存互相覆盖或留下半截 JSON。
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'

const ID_RE = /^[a-z0-9-]{1,64}$/i

/** 校验并归一化账号输入；id 缺省时生成。非法输入抛中文错误。 */
export function normalizeDriveAccount(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('账号数据格式非法')
  const provider = String(input.provider || '').trim()
  if (!provider) throw new Error('网盘类型不能为空')
  const name = String(input.name || '').trim()
  if (!name) throw new Error('账号名称不能为空')
  const credential = String(input.credential || '').trim()
  if (!credential) throw new Error('凭据不能为空')
  let id = String(input.id || '').trim()
  if (!id) {
    id = crypto.randomUUID()
  }
  else if (!ID_RE.test(id)) {
    throw new Error('账号 id 非法')
  }
  return { id, provider, name, credential }
}

function isValidStored(item) {
  return !!item && typeof item === 'object'
    && typeof item.id === 'string' && ID_RE.test(item.id)
    && typeof item.provider === 'string' && !!item.provider
    && typeof item.name === 'string' && !!item.name
    && typeof item.credential === 'string' && !!item.credential
}

/**
 * @param {{ file: string, pack: (list: object[]) => string, unpack: (text: string) => object[] }} options
 */
export function createDriveAccountStore({ file, pack, unpack }) {
  // 写串行化：读-改-写必须原子地跑完，否则并发保存会丢账号
  let chain = Promise.resolve()
  function enqueue(fn) {
    const run = chain.then(fn, fn)
    chain = run.catch(() => {})
    return run
  }

  async function read() {
    try {
      const raw = await fsp.readFile(file, 'utf8')
      const list = unpack(raw)
      return Array.isArray(list) ? list.filter(isValidStored) : []
    }
    catch {
      // 文件不存在 / 编码损坏 / 解密失败：都当空列表
      return []
    }
  }

  async function write(list) {
    await fsp.mkdir(path.dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    await fsp.writeFile(tmp, pack(list), 'utf8')
    await fsp.rename(tmp, file)
  }

  return {
    list: () => enqueue(read),

    save: input => enqueue(async () => {
      const account = normalizeDriveAccount(input)
      const list = await read()
      const next = [account, ...list.filter(item => item.id !== account.id)]
      await write(next)
      return account
    }),

    remove: id => enqueue(async () => {
      const key = String(id || '')
      const list = await read()
      await write(list.filter(item => item.id !== key))
    }),
  }
}