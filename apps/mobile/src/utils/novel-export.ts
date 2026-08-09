/**
 * 小说导出 TXT 的平台落地层（H5 / APP-PLUS）。
 *
 * H5：Blob + <a download> 触发浏览器下载（带 UTF-8 BOM，Windows 记事本打开不乱码）。
 * APP-PLUS：写入 _doc/novels/<fileName>（复用 cache-video/fs 的 Android Java IO bridge，
 *   已验证可靠；iOS 降级 plus.io FileWriter）。
 *
 * 说明：cache-video/fs 注释建议通用 IO 迁到 src/utils/plus-io.ts，这里直接复用现有
 *   实现避免重复维护 Android bridge；后续若多模块共用可再整体抽离。
 */
import { sanitizeFileName } from '@zplayer/shared/novel'
import { ensureDir, writeTextFile } from '@/utils/cache-video/fs'

export interface NovelTxtSaveResult {
  /** 保存通道：h5 = 浏览器下载；app = 写入 _doc 沙盒 */
  kind: 'h5' | 'app'
  /** APP 端保存的相对路径（_doc/...），H5 为空 */
  savedPath?: string
}

/** 把整本 txt 文本落到当前平台；失败 reject（带错误消息）。 */
export function saveNovelTxt(text: string, fileName: string): Promise<NovelTxtSaveResult> {
  // 二次防御：调用方漏传安全文件名时，这里再兜底一次（去掉 Windows/Unix 非法字符）
  const safeName = sanitizeFileName(fileName.replace(/\.txt$/i, '')) + '.txt'
  // #ifdef H5
  return new Promise<NovelTxtSaveResult>((resolve, reject) => {
    try {
      const blob = new Blob(['\ufeff' + text], { type: 'text/plain;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = safeName
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 2000)
      resolve({ kind: 'h5' })
    }
    catch (e) {
      reject(e instanceof Error ? e : new Error(String(e)))
    }
  })
  // #endif

  // #ifdef APP-PLUS
  const dir = '_doc/novels/'
  const full = dir + safeName
  return ensureDir(dir)
    .then(() => writeTextFile(full, '\ufeff' + text))
    .then(() => ({ kind: 'app' as const, savedPath: full }))
  // #endif

  // 兜底：非 H5 / APP 平台（如小程序）返回空实现
  return Promise.resolve({ kind: 'h5' })
}
