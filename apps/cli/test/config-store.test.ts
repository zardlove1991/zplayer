import { mkdtempSync, rmSync, existsSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { addSubscription, configDir, loadConfig, removeSubscription, resolveCredentials, saveConfig } from '../src/config/store'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zp-cli-cfg-'))
  process.env.ZPLAYER_CLI_CONFIG_DIR = dir
})
afterEach(() => {
  delete process.env.ZPLAYER_CLI_CONFIG_DIR
  delete process.env.ZPLAYER_WEBDAV_PASSWORD
  delete process.env.ZPLAYER_SYNC_PASSWORD
  rmSync(dir, { recursive: true, force: true })
})

describe('config store', () => {
  it('configDir 尊重 ZPLAYER_CLI_CONFIG_DIR', () => {
    expect(configDir()).toBe(dir)
  })

  it('缺省配置 = 空订阅列表，且读不落盘', () => {
    expect(loadConfig()).toEqual({ subscriptions: [] })
    expect(existsSync(join(dir, 'config.json'))).toBe(false)
  })

  it('saveConfig 落盘且权限 0600（POSIX）', () => {
    saveConfig({ subscriptions: [{ id: 'a', name: 'A', url: 'https://x/cfg.json', kind: 'auto' }] })
    const p = join(dir, 'config.json')
    expect(JSON.parse(readFileSync(p, 'utf8')).subscriptions).toHaveLength(1)
    if (process.platform !== 'win32') {
      expect(statSync(p).mode & 0o777).toBe(0o600)
    }
  })

  it('add/remove 订阅；同 url 幂等', () => {
    const s = addSubscription('https://x/cfg.json', { name: '自用' })
    expect(s.kind).toBe('auto')
    expect(addSubscription('https://x/cfg.json').id).toBe(s.id)
    expect(loadConfig().subscriptions).toHaveLength(1)
    expect(removeSubscription(s.id)).toBe(true)
    expect(loadConfig().subscriptions).toHaveLength(0)
    expect(removeSubscription('nope')).toBe(false)
  })

  it('凭据 env > 配置文件', () => {
    saveConfig({ subscriptions: [], webdav: { endpoint: 'https://dav', remotePath: '/zplayer/', username: 'cfg-u', password: 'cfg-p', syncPassword: 'cfg-s' } })
    expect(resolveCredentials(loadConfig()).webdavPassword).toBe('cfg-p')
    process.env.ZPLAYER_WEBDAV_PASSWORD = 'env-p'
    process.env.ZPLAYER_SYNC_PASSWORD = 'env-s'
    expect(resolveCredentials(loadConfig()).webdavPassword).toBe('env-p')
    expect(resolveCredentials(loadConfig()).syncPassword).toBe('env-s')
  })
})
