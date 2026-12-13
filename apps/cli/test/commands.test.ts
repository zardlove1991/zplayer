import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runCli } from '../src/commands/probe'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zp-cli-cmd-'))
  process.env.ZPLAYER_CLI_CONFIG_DIR = dir
  process.env.ZPLAYER_CLI_CACHE_DIR = dir
})
afterEach(() => {
  delete process.env.ZPLAYER_CLI_CONFIG_DIR
  delete process.env.ZPLAYER_CLI_CACHE_DIR
  rmSync(dir, { recursive: true, force: true })
})

describe('source/config 命令', () => {
  it('source add → list → remove 全链', async () => {
    const lines: string[] = []
    const io = { stdout: (s: string) => lines.push(s), stderr: () => {} }
    expect(await runCli(['source', 'add', 'https://a/cfg.json', '--name', '测试'], io)).toBe(0)
    expect(await runCli(['source', 'list'], io)).toBe(0)
    expect(lines.join('\n')).toContain('https://a/cfg.json')
    expect(await runCli(['source', 'remove', 'https://a/cfg.json'], io)).toBe(0)
    expect(await runCli(['source', 'remove', 'https://a/cfg.json'], io)).toBe(2)
  })

  it('config path 输出目录', async () => {
    const lines: string[] = []
    expect(await runCli(['config', 'path'], { stdout: (s: string) => lines.push(s), stderr: () => {} })).toBe(0)
    expect(lines.join('')).toContain(dir)
  })

  it('config show 掩码凭据', async () => {
    const lines: string[] = []
    const io = { stdout: (s: string) => lines.push(s), stderr: () => {} }
    await runCli(['config', 'set', 'webdav.password', 'super-secret'], io)
    lines.length = 0
    expect(await runCli(['config', 'show'], io)).toBe(0)
    const out = lines.join('')
    expect(out).toContain('***')
    expect(out).not.toContain('super-secret')
  })

  it('config set 非法键退出码 2', async () => {
    expect(await runCli(['config', 'set', 'nope.key', 'v'])).toBe(2)
  })

  it('search --json：无片单时给出可解析 JSON 与 CLI 指引', async () => {
    const lines: string[] = []
    process.env.ZPLAYER_CLI_SKIP_DESKTOP = '1'
    try {
      expect(await runCli(['search', '庆余年', '--json', '--timeout', '1000'], {
        stdout: (s: string) => lines.push(s), stderr: () => {},
      })).toBe(0)
    }
    finally {
      delete process.env.ZPLAYER_CLI_SKIP_DESKTOP
    }
    const payload = JSON.parse(lines.join(''))
    expect(payload.titles).toEqual([])
    expect(payload.coverage.sources).toBe(0)
    expect(typeof payload.listOrigin).toBe('string')
  })

  it('doctor --json：报 Node 版本与片单状态', async () => {
    const lines: string[] = []
    process.env.ZPLAYER_CLI_SKIP_DESKTOP = '1'
    try {
      expect(await runCli(['doctor', '--json'], {
        stdout: (s: string) => lines.push(s), stderr: () => {},
      })).toBe(0)
    }
    finally {
      delete process.env.ZPLAYER_CLI_SKIP_DESKTOP
    }
    const payload = JSON.parse(lines.join(''))
    expect(payload.node).toBe(process.version)
    expect(payload.siteList.origin).toBe('none')
  })

  it('未知命令退出码 2', async () => {
    expect(await runCli(['nonsense'])).toBe(2)
  })

  it('--help 退出码 0 且不漏错误文本（esbuild 改名后 err.name 不可靠）', async () => {
    const errLines: string[] = []
    const code = await runCli(['--help'], { stdout: () => {}, stderr: (s: string) => errLines.push(s) })
    expect(code).toBe(0)
    expect(errLines.join('')).not.toContain('outputHelp')
  })
})
