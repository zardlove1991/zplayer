// apps/cli/src/commands/comic.ts
// zplayer comic source：本机漫画源规则管理（第 8 步）。
// 内置站（拷贝漫画 + 热辣镜像）不用配；只有自定义规则需要导入。
// 规则可能含 cookies，只从文件或 https URL 导入；list 只显示来源与能力，绝不回规则全文。

import type { Command } from 'commander'
import { http, type ComicSourceRule } from '@zplayer/shared/cli-kit'
import { importComicRules, readComicRules, removeComicRule } from '../config/store'
import { redactUrl } from '../redact'
import type { CliIo } from './probe'

/** 把 JSON 文本解析成规则数组：接受数组、单条规则、{ rules: [...] } 三种常见形态。 */
function parseRules(text: string): ComicSourceRule[] {
  const parsed = JSON.parse(text)
  if (Array.isArray(parsed)) return parsed as ComicSourceRule[]
  if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { rules?: unknown }).rules)) {
    return (parsed as { rules: ComicSourceRule[] }).rules
  }
  if (parsed && typeof parsed === 'object') return [parsed as ComicSourceRule]
  throw new Error('JSON 顶层必须是规则数组、单条规则或 { "rules": [...] }')
}

async function loadInput(input: string): Promise<string> {
  if (/^https?:\/\//i.test(input)) {
    const resp = await http<string>({ url: input, timeout: 10_000 })
    if (resp.statusCode >= 400) throw new Error(`HTTP ${resp.statusCode}`)
    return String(resp.data ?? '')
  }
  const { readFileSync } = await import('node:fs')
  return readFileSync(input, 'utf8')
}

export function registerComicCommand(program: Command, io: CliIo): void {
  const comic = program.command('comic').description('找漫画与漫画源规则管理')

  const source = comic.command('source').description('漫画源规则（内置站免配；自定义规则本机导入，不会上传）')

  source.command('import <input>').description('导入漫画源规则 JSON 文件或 http(s) URL')
    .action(async (input: string) => {
      let rules: ComicSourceRule[]
      try {
        rules = parseRules(await loadInput(input))
      }
      catch (err) {
        io.stderr(`导入失败：${err instanceof Error ? err.message : String(err)}\n`)
        process.exitCode = 2
        return
      }
      const result = importComicRules(rules)
      io.stdout(`已导入：写入 ${result.written} 条（新增 ${result.added} / 更新 ${result.updated}，跳过 ${result.skipped}），现有 ${result.total} 条\n`)
      for (const rule of readComicRules()) {
        io.stdout(`  ${redactUrl(rule.origin)}  ${rule.name}\n`)
      }
    })

  source.command('list').description('列出已导入漫画源（不显示规则全文 / cookies）')
    .action(() => {
      const rules = readComicRules()
      if (!rules.length) {
        io.stdout('（无自定义漫画源；内置站免配，自定义规则用 zplayer comic source import <json文件或url> 导入）\n')
        return
      }
      for (const r of rules) {
        const caps = [r.search && 'search', r.catalogs && 'detail', r.content && 'read', r.rank && 'rank', r.home && 'home']
          .filter(Boolean).join(',') || '-'
        io.stdout(`${redactUrl(r.origin)}  ${r.name}  [${caps}]  updatedAt=${r.updatedAt ?? 0}\n`)
      }
    })

  source.command('remove <origin>').description('按 origin 移除一条漫画源规则')
    .action((origin: string) => {
      if (!removeComicRule(origin)) {
        io.stderr(`未找到漫画源：${redactUrl(origin)}\n`)
        process.exitCode = 2
        return
      }
      io.stdout('已移除\n')
    })
}
