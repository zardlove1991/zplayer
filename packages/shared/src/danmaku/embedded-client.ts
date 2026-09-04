import type { DanmakuClient, DanmakuItem } from './types'

/**
 * 内嵌弹幕 client —— 资源站 m3u8 内置弹幕轨道(不依赖外部 API)
 *
 * 数据来源:Player.vue 在 extendOptions 内 fetch m3u8 playlist → 提取弹幕 URL →
 * fetch 弹幕 XML → 解析成 DanmakuItem[] → 构造本 client
 *
 * 行为:
 * - matchByName() 同步返回传入的 matchId(与 localStorage key 体系对齐)
 * - getComments() 返回 entries(内部已 fetch + parse 完成,不再二次 IO)
 * - sendComment() 返回 false(内嵌弹幕严格只读,用户发弹幕走 local backend)
 *
 * 不写 localStorage:避免覆盖用户在自己机器上发的本地弹幕
 */
export function createEmbeddedDanmakuClient(options: {
  matchId: string
  entries: DanmakuItem[]
}): DanmakuClient {
  return {
    async matchByName() {
      return options.matchId
    },

    async getComments() {
      return options.entries
    },

    async sendComment() {
      // 内嵌弹幕只读,不允许用户修改源站的弹幕
      return false
    },
  }
}