// apps/cli/src/commands/novel.ts
// zplayer novel source：本机小说书源规则管理（第 7 步）。
// 规则可能含 cookies，只从文件或 https URL 导入；list 只显示来源与能力，绝不回规则全文。

import type { Command } from 'commander'
import { http, type NovelSourceRule } from '@zplayer/shared/cli-kit'
import { importNovelRules, readNovelRules, removeNovelRule } from '../config/store'
import { redactUrl } from '../redact'
import type { CliIo } from './probe'

/** 把 JSON 文本解析成规则数组：接受数组、单条规则、{ rules: [...] } 三种常见形态。 */
function parseRules(text: string): NovelSourceRule[] {
  const parsed = JSON.parse(text)
  if (Array.isArray(parsed)) return parsed as NovelSourceRule[]
  if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { rules?: unknown }).rules)) {
    return (parsed as { rules: NovelSourceRule[] }).rules
  }
  if (parsed && typeof parsed === 'object') return [parsed as NovelSourceRule]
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

export function registerNovelCommand(program: Command, io: CliIo): void {
  const novel = program.command('novel').description('小说找书与书源规则管理')

  const source = novel.command('source').description('小说书源规则（本机导入，不会上传）')

  source.command('import <input>').description('导入书源规则 JSON 文件或 http(s) URL')
    .action(async (input: string) => {
      let rules: NovelSourceRule[]
      try {
        rules = parseRules(await loadInput(input))
      }
      catch (err) {
        io.stderr(`导入失败：${err instanceof Error ? err.message : String(err)}\n`)
        process.exitCode = 2
        return
      }
      const result = importNovelRules(rules)
      io.stdout(`已导入：写入 ${result.written} 条（新增 ${result.added} / 更新 ${result.updated}，跳过 ${result.skipped}），现有 ${result.total} 条\n`)
      for (const rule of readNovelRules()) {
        io.stdout(`  ${redactUrl(rule.origin)}  ${rule.name}\n`)
      }
    })

  source.command('list').description('列出已导入书源（不显示规则全文 / cookies）')
    .action(() => {
      const rules = readNovelRules()
      if (!rules.length) {
        io.stdout('（无小说书源；用 zplayer novel source import <json文件或url> 导入）\n')
        return
      }
      for (const r of rules) {
        const caps = [r.search && 'search', r.catalogs && 'detail', r.content && 'read']
          .filter(Boolean).join(',') || '-'
        io.stdout(`${redactUrl(r.origin)}  ${r.name}  [${caps}]  updatedAt=${r.updatedAt ?? 0}\n`)
      }
    })

  source.command('remove <origin>').description('按 origin 移除一条书源规则')
    .action((origin: string) => {
      if (!removeNovelRule(origin)) {
        io.stderr(`未找到书源：${redactUrl(origin)}\n`)
        process.exitCode = 2
        return
      }
      io.stdout('已移除\n')
    })
}
