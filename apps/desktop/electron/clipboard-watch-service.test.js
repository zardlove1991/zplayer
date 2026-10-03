// clipboard-watch-service 纯函数测试（C15 服务化）。
// electron 主进程模块在 node 测试环境只有路径字符串导出（clipboard/ipcMain 为 undefined），
// 这里只测决策纯函数 evaluateClipboardText；IPC 与轮询接线由桌面冒烟覆盖。
import { describe, expect, it } from 'vitest'
import { evaluateClipboardText } from './clipboard-watch-service.js'

const HEX40 = 'a'.repeat(40)
const MAGNET = `magnet:?xt=urn:btih:${HEX40}&dn=test`

describe('evaluateClipboardText', () => {
  it('合法 magnet → kind=magnet + infoHash + 解除取消锁', () => {
    const v = evaluateClipboardText(MAGNET, { dismissedMagnet: 'magnet:?xt=urn:btih:' + 'b'.repeat(40) })
    expect(v.kind).toBe('magnet')
    expect(v.magnetURI).toBe(MAGNET)
    expect(v.infoHash).toBe(HEX40)
    expect(v.dismissedMagnet).toBe('')
  })

  it('非 magnet 内容 → 解除取消锁且不动作', () => {
    const v = evaluateClipboardText('https://example.com/page', { dismissedMagnet: MAGNET })
    expect(v.kind).toBe('non-magnet')
    expect(v.dismissedMagnet).toBe('')
  })

  it('magnet 前缀但超长（>4096）→ 按 non-magnet 处理', () => {
    const long = MAGNET + '&x=' + 'z'.repeat(4200)
    const v = evaluateClipboardText(long, {})
    expect(v.kind).toBe('non-magnet')
  })

  it('被取消锁住的同一链接 → dismissed，锁保持（防「取消后再弹」死循环）', () => {
    const v = evaluateClipboardText(MAGNET, { dismissedMagnet: MAGNET })
    expect(v.kind).toBe('dismissed')
    expect(v.dismissedMagnet).toBe(MAGNET)
  })

  it('magnet 前缀但 btih 非法 → invalid 且解除取消锁', () => {
    const v = evaluateClipboardText('magnet:?xt=urn:btih:nothex', { dismissedMagnet: MAGNET })
    expect(v.kind).toBe('invalid')
    expect(v.dismissedMagnet).toBe('')
  })

  it('trim 后判定（带首尾空白的 magnet 合法）', () => {
    const v = evaluateClipboardText(`  ${MAGNET}\n`, {})
    expect(v.kind).toBe('magnet')
  })
})
