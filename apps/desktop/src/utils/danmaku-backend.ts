import type { DPlayerApiBackend, DPlayerDanmakuItem } from 'dplayer'
import type { DanmakuClient, DanmakuItem } from '@zplayer/shared/danmaku'

/**
 * DPlayer backend 适配器 —— 把 shared DanmakuClient 包装成 DPlayerApiBackend
 *
 * shared 层的 DanmakuClient 接口(本地 / 远程两种实现都遵循)不依赖 DPlayer,
 * 避免 dplayer 包污染 shared 层。端内做适配:
 * - read():client.getComments → DPlayerDanmakuItem[]
 * - send():client.sendComment → 仅本地 backend 实际写入,公共/内嵌返回 false
 *   (DPlayer 内部 code != 0 会提示"发送失败",对内嵌只读是合理提示)
 */
export function makeDPlayerBackend(
  client: DanmakuClient,
  matchId: string,
): DPlayerApiBackend {
  return {
    read({ success, error }) {
      client.getComments(matchId)
        .then(items => success(items.map(toDPlayerItem)))
        .catch((e: unknown) => error?.(e instanceof Error ? e.message : '弹幕读取失败'))
    },
    send({ data, success, error }) {
      client.sendComment(matchId, {
        time: Number(data.time) || 0,
        type: Number(data.type) || 0,
        color: Number(data.color) || 0xffffff,
        author: String(data.author || '观众'),
        text: String(data.text || ''),
      })
        .then(ok => success?.({ code: ok ? 0 : 1, message: ok ? 'ok' : '当前源不支持发送弹幕' }))
        .catch((e: unknown) => error?.(e instanceof Error ? e.message : '弹幕发送失败'))
    },
  }
}

function toDPlayerItem(item: DanmakuItem): DPlayerDanmakuItem {
  return {
    time: item.time,
    type: item.type ?? 0,
    color: item.color ?? 0xffffff,
    author: item.author ?? '',
    text: item.text,
  }
}
