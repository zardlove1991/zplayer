import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runCli } from '../src/commands/probe'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zp-cli-doctor-'))
  process.env.ZPLAYER_CLI_CONFIG_DIR = dir
  process.env.ZPLAYER_CLI_CACHE_DIR = dir
  process.env.ZPLAYER_CLI_SKIP_DESKTOP = '1'
})
afterEach(() => {
  delete process.env.ZPLAYER_CLI_CONFIG_DIR
  delete process.env.ZPLAYER_CLI_CACHE_DIR
  delete process.env.ZPLAYER_CLI_SKIP_DESKTOP
  rmSync(dir, { recursive: true, force: true })
})

describe('zplayer doctor', () => {
  it('未配片单时给 CLI 指引，不报 error', async () => {
    const lines: string[] = []
    const code = await runCli(['doctor'], { stdout: (s: string) => lines.push(s), stderr: () => {} })
    expect(code).toBe(0)
    const out = lines.join('')
    expect(out).toContain('Node:')
    expect(out).toContain('片单: none')
    expect(out).toContain('zplayer source add')
  })

  it('Node 版本低于 20 时标红（本机版本由运行环境决定，只校验形状）', async () => {
    const lines: string[] = []
    await runCli(['doctor', '--json'], { stdout: (s: string) => lines.push(s), stderr: () => {} })
    const payload = JSON.parse(lines.join(''))
    expect(typeof payload.nodeOk).toBe('boolean')
    expect(payload.siteList.skipped).toMatchObject({ emby: 0, drpy: 0, disabled: 0, private: 0 })
  })
})
