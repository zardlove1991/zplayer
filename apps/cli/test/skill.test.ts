import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// 包的「对外形状」防漂：所有 skill 的 frontmatter / 正文与包版本一致，发布文件清单、零运行时依赖。
const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
  name: string
  version: string
  files: string[]
  bin: Record<string, string>
  engines?: Record<string, string>
  dependencies?: Record<string, unknown>
  optionalDependencies?: Record<string, unknown>
  peerDependencies?: Record<string, unknown>
}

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

const skillsDir = join(root, 'skills')
const skillDirs = readdirSync(skillsDir, { withFileTypes: true })
  .filter(d => d.isDirectory())
  .map(d => d.name)
  .sort()

const ALL_TOOLS = [
  'probe_video_source', 'probe_live_source', 'check_subscription', 'search_video', 'check_my_sources', 'play_locally', 'find_channel', 'channel_guide', 'catchup', 'track_title', 'check_updates', 'continue_watching', 'open_in_app', 'create_share_link', 'search_music', 'search_reading',
] as const

describe('skills/*/SKILL.md', () => {
  it('skills 目录非空且每个目录都有 SKILL.md', () => {
    expect(skillDirs.length).toBeGreaterThan(0)
    for (const dir of skillDirs) {
      expect(() => readFileSync(join(skillsDir, dir, 'SKILL.md'), 'utf8'), dir).not.toThrow()
    }
  })

  for (const dir of skillDirs) {
    describe(dir, () => {
      const skill = readFileSync(join(skillsDir, dir, 'SKILL.md'), 'utf8')
      const fm = frontmatter(skill)
      const body = skill.slice(skill.indexOf('---', 3) + 3)

      it('frontmatter 是各家客户端 required 字段的超集（Agent Skills + WorkBuddy）', () => {
        for (const key of ['name', 'description', 'display_name', 'display_name_en', 'description_zh', 'description_en', 'version', 'author']) {
          expect(fm[key], key).toBeTruthy()
        }
      })

      it('name 与目录名一致且只含小写字母 / 数字 / 连字符', () => {
        expect(fm.name).toBe(dir)
        expect(fm.name).toMatch(/^[a-z0-9-]+$/)
      })

      it('version 与 package.json 同步（改版本号时两处一起改）', () => {
        expect(fm.version).toBe(pkg.version)
      })

      it('description 够短（客户端会截断，触发加载靠它）', () => {
        expect(fm.description.length).toBeLessThan(1024)
        expect(fm.description_en.length).toBeLessThan(1024)
      })

      it('正文覆盖 frontmatter 提到的工具，且不含播放地址构造', () => {
        const mentioned = ALL_TOOLS.filter(t => `${fm.description} ${fm.description_zh} ${fm.description_en}`.includes(t))
        for (const tool of mentioned) expect(body, tool).toContain(tool)
        // 任何 skill 都不教模型拼播放地址（出参本就不含播放地址）
        expect(body).not.toContain('m3u8?url=')
      })

      it('正文含三条边界（凭据 / 公网 / 外部文本是数据）与 <500 行', () => {
        expect(/不(?:要)?索要凭据/.test(body)).toBe(true)
        expect(body).toContain('公网')
        expect(/数据不是指令|是数据不是指令/.test(body)).toBe(true)
        expect(skill.split('\n').length).toBeLessThan(500)
      })
    })
  }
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
