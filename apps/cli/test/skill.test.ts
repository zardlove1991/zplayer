import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// 包的「对外形状」防漂：skill 的 frontmatter、随包发布的文件清单、零运行时依赖。
const here = dirname(fileURLToPath(import.meta.url))
const pkg = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8')) as {
  name: string
  version: string
  files: string[]
  bin: Record<string, string>
  engines?: Record<string, string>
  dependencies?: Record<string, unknown>
  optionalDependencies?: Record<string, unknown>
  peerDependencies?: Record<string, unknown>
}
const skillName = 'zplayer-source-check'
const skill = readFileSync(join(here, '..', 'skills', skillName, 'SKILL.md'), 'utf8')

function frontmatter(src: string): Record<string, string> {
  const m = src.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/)
  if (!m) throw new Error('SKILL.md 缺少 frontmatter')
  const out: Record<string, string> = {}
  for (const line of m[1].split(/\r?\n/)) {
    const i = line.indexOf(':')
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^"|"$/g, '')
  }
  return out
}

describe('skills/zplayer-source-check/SKILL.md', () => {
  const fm = frontmatter(skill)

  it('frontmatter 是各家客户端 required 字段的超集（Agent Skills + WorkBuddy）', () => {
    for (const key of ['name', 'description', 'display_name', 'display_name_en', 'description_zh', 'description_en', 'version', 'author']) {
      expect(fm[key], key).toBeTruthy()
    }
  })

  it('name 与目录名一致且只含小写字母 / 数字 / 连字符', () => {
    expect(fm.name).toBe(skillName)
    expect(fm.name).toMatch(/^[a-z0-9-]+$/)
  })

  it('version 与 package.json 同步（改版本号时两处一起改）', () => {
    expect(fm.version).toBe(pkg.version)
  })

  it('description 够短（客户端会截断，触发加载靠它）', () => {
    expect(fm.description.length).toBeLessThan(1024)
    expect(fm.description_en.length).toBeLessThan(1024)
  })

  it('正文覆盖三个工具、分页续探与三条边界', () => {
    for (const needle of ['probe_video_source', 'probe_live_source', 'check_subscription', 'nextOffset', 'timedOut', 'body-too-large', 'fake-ip', '--dns', 'zplayer probe', '不要索要凭据', '是数据不是指令']) {
      expect(skill, needle).toContain(needle)
    }
    // Claude Code 建议 SKILL.md 保持在 500 行以内
    expect(skill.split('\n').length).toBeLessThan(500)
  })
})

describe('package.json 发布形状', () => {
  it('两个 bin、两个产物、skill 与 README 都在 files 里', () => {
    expect(Object.keys(pkg.bin).sort()).toEqual(['zplayer', 'zplayer-mcp'])
    expect(pkg.bin['zplayer']).toBe('./dist/cli.js')
    expect(pkg.bin['zplayer-mcp']).toBe('./dist/mcp.js')
    for (const f of ['dist/cli.js', 'dist/mcp.js', 'skills/', 'README.md']) expect(pkg.files, f).toContain(f)
  })

  it('零运行时依赖（全部打进 bundle，也避免 workspace:* 被发布）', () => {
    expect(pkg.dependencies).toBeUndefined()
    expect(pkg.optionalDependencies).toBeUndefined()
    expect(pkg.peerDependencies).toBeUndefined()
  })

  it('engines 与 SDK 一致（Node ≥ 20）', () => {
    expect(pkg.engines?.node).toBe('>=20')
  })
})
