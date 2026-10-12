/**
 * 重复弹幕合并 —— Kazumi utils/danmaku.dart::mergeDuplicateDanmakus 算法移植（批次 B）。
 *
 * 解决「同一个梗被刷几十遍」：归一化文本（全角→半角 / 去空白 / 去标点 / 叠字折叠 / 小写）
 * 后按时间窗聚类，窗内多条合并为「第一条原文 x N」顶部固定显示（DPlayer type=1）。
 * 纯函数、零依赖；windowSeconds <= 0 时退化为「同文本全局合并」（Kazumi 同款语义）。
 *
 * 与 Kazumi 的一处刻意分歧：归一化后为空（纯标点/表情）的弹幕**原样透传不参与合并**——
 * Kazumi 把它们全并进同一个空 key 组，「。。。」和「！！」会被误合并成一条。
 */
import type { DanmakuItem } from './types'

/** 归一化弹幕文本：形态变体折叠为同一个分组 key（导出供测试与诊断）。 */
export function normalizeDanmakuText(text: string): string {
  let s = text.trim().toLowerCase()
  // 全角→半角：0x3000 全角空格→普通空格；0xFF01-0xFF5E 全角 ASCII 区→半角（偏移 0xFEE0）
  let folded = ''
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i)
    if (code === 0x3000) folded += ' '
    else if (code >= 0xFF01 && code <= 0xFF5E) folded += String.fromCharCode(code - 0xFEE0)
    else folded += s.charAt(i)
  }
  s = folded
  // 去空白
  s = s.replace(/\s+/g, '')
  // 去标点：仅保留字母数字下划线、CJK、假名、半角假名
  // （全角假名区 0x30A0-0x30FF 本身是常规片假名块，宽度折叠不涉及，原样保留）
  s = s.replace(/[^\w\u4e00-\u9fff\u3040-\u309F\u30A0-\u30FF\u31F0-\u31FF\uFF65-\uFF9F]/g, '')
  // 叠字折叠：3+ 连续同字符压到 3（「哈哈哈哈哈」≡「哈哈哈」）
  s = s.replace(/(.)\1{2,}/g, '$1$1$1')
  return s
}

function emitMerged(out: DanmakuItem[], cluster: DanmakuItem[]): void {
  if (cluster.length === 1) {
    out.push(cluster[0])
    return
  }
  const first = cluster[0]
  out.push({
    time: first.time,
    // DPlayer 协议 1=顶部固定（Kazumi 的 type 5 是其弹幕库自己的顶部语义，此处按本端协议）
    type: 1,
    color: 0xffffff,
    author: first.author,
    text: `${first.text} x${cluster.length}`,
  })
}

/**
 * 时间窗内同文本弹幕合并为一条「原文 x N」（保留首条原文形态与时间）。
 * 窗口判定与 Kazumi 一致：按组内时间排序后**相邻两条间隔** <= windowSeconds 才同簇
 * （非簇首尾跨度），长刷屏隔一段时间再刷会各成各簇。
 * 输出按 time 稳定排序（分组迭代顺序不定，确定性输出便于测试与调试）。
 */
export function mergeDuplicateDanmakus(
  items: DanmakuItem[],
  opts: { windowSeconds: number },
): DanmakuItem[] {
  if (items.length < 2) return items

  const out: DanmakuItem[] = []
  const groups = new Map<string, DanmakuItem[]>()
  for (const item of items) {
    const key = normalizeDanmakuText(item.text)
    if (!key) {
      // 纯标点/表情：无有效分组 key，原样透传（不互相合并，见文件头分歧说明）
      out.push(item)
      continue
    }
    const list = groups.get(key)
    if (list) list.push(item)
    else groups.set(key, [item])
  }

  for (const list of groups.values()) {
    if (list.length === 1) {
      out.push(list[0])
      continue
    }
    if (opts.windowSeconds <= 0) {
      emitMerged(out, list)
      continue
    }
    list.sort((a, b) => a.time - b.time)
    let cluster: DanmakuItem[] = []
    for (const item of list) {
      if (!cluster.length || item.time - cluster[cluster.length - 1].time <= opts.windowSeconds) {
        cluster.push(item)
      }
      else {
        emitMerged(out, cluster)
        cluster = [item]
      }
    }
    if (cluster.length) emitMerged(out, cluster)
  }

  out.sort((a, b) => a.time - b.time)
  return out
}
