// apps/desktop/electron/novel-export-stream.test.js
// 流式导出句柄管理单测：真实临时文件 IO + 桩 ipcMain/dialog。
// 运行环境：vitest node（desktop `pnpm test`）。
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  registerNovelExportStreamHandlers, closeAllNovelExportHandles, activeNovelExportCount, NOVEL_EXPORT_CHANNELS,
} from './novel-export-stream.js'

const tmpDir = () => fsp.mkdtemp(path.join(os.tmpdir(), 'novel-export-test-'))

function makeHarness(dialogResult, dir) {
  const handlers = new Map()
  const ipcMain = { handle: (channel, fn) => handlers.set(channel, fn) }
  const dialogCalls = []
  registerNovelExportStreamHandlers(ipcMain, {
    showSaveDialog: async (options) => {
      dialogCalls.push(options)
      return typeof dialogResult === 'function' ? dialogResult(options) : dialogResult
    },
    defaultDir: () => dir,
  })
  const event = { sender: { id: 1 } }
  const call = (channel, payload) => handlers.get(NOVEL_EXPORT_CHANNELS[channel])(event, payload)
  const callAs = (senderId, channel, payload) =>
    handlers.get(NOVEL_EXPORT_CHANNELS[channel])({ sender: { id: senderId } }, payload)
  return { call, callAs, dialogCalls }
}

describe('novel-export-stream 句柄管理', () => {
  let dir
  beforeEach(async () => {
    dir = await tmpDir()
  })
  afterEach(async () => {
    await closeAllNovelExportHandles()
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {})
  })

  it('另存为取消时返回 canceled 且不开句柄', async () => {
    const h = makeHarness({ canceled: true }, dir)
    const res = await h.call('begin', { format: 'txt', defaultName: '书名' })
    expect(res).toEqual({ canceled: true })
  })

  it('begin → write×2 → close：字节按序落盘', async () => {
    const target = path.join(dir, 'book.txt')
    const h = makeHarness({ canceled: false, filePath: target }, dir)
    const begin = await h.call('begin', { format: 'txt', defaultName: '测试之书' })
    expect(begin.canceled).toBe(false)
    expect(begin.filePath).toBe(target)
    expect(begin.handle).toBeTruthy()

    await h.call('write', { handle: begin.handle, chunk: new TextEncoder().encode('第一段\n\n') })
    await h.call('write', { handle: begin.handle, chunk: new TextEncoder().encode('第二段') })
    const close = await h.call('close', { handle: begin.handle })

    expect(close.bytes).toBe(20) // 9 + 2 + 9 字节（中文 UTF-8 每字 3 字节）
    const text = await fsp.readFile(target, 'utf8')
    expect(text).toBe('第一段\n\n第二段')
  })

  it('patch 在指定 offset 原位回写，不推进文件长度', async () => {
    const target = path.join(dir, 'book.txt')
    const h = makeHarness({ canceled: false, filePath: target }, dir)
    const begin = await h.call('begin', { format: 'txt', defaultName: 'b' })

    await h.call('write', { handle: begin.handle, chunk: new TextEncoder().encode('AABBBB') })
    // 把开头 AA 回填为 XX（模拟统计行占位回填）
    await h.call('patch', { handle: begin.handle, offset: 0, chunk: new TextEncoder().encode('XX') })
    const close = await h.call('close', { handle: begin.handle })

    expect(close.bytes).toBe(6) // patch 不推进 pos
    expect(await fsp.readFile(target, 'utf8')).toBe('XXBBBB')
  })

  it('未知/已关闭 handle 写入直接拒绝', async () => {
    const target = path.join(dir, 'book.txt')
    const h = makeHarness({ canceled: false, filePath: target }, dir)
    await expect(h.call('write', { handle: 'nex-nope', chunk: new Uint8Array([1]) })).rejects.toThrow('导出会话已失效')

    const begin = await h.call('begin', { format: 'txt', defaultName: 'b' })
    await h.call('close', { handle: begin.handle })
    await expect(h.call('write', { handle: begin.handle, chunk: new Uint8Array([1]) })).rejects.toThrow('导出会话已失效')
  })

  it('handle 与窗口绑定：别的 sender 不能写', async () => {
    const target = path.join(dir, 'book.txt')
    const h = makeHarness({ canceled: false, filePath: target }, dir)
    const begin = await h.call('begin', { format: 'txt', defaultName: 'b' })
    await expect(h.callAs(99, 'write', { handle: begin.handle, chunk: new Uint8Array([1]) }))
      .rejects.toThrow('导出会话不属于当前窗口')
  })

  it('closeAllNovelExportHandles 兜底关闭全部句柄，文件保留已写部分', async () => {
    const target = path.join(dir, 'book.txt')
    const h = makeHarness({ canceled: false, filePath: target }, dir)
    const begin = await h.call('begin', { format: 'txt', defaultName: 'b' })
    await h.call('write', { handle: begin.handle, chunk: new TextEncoder().encode('半截') })
    expect(activeNovelExportCount()).toBe(1)

    await closeAllNovelExportHandles()
    expect(activeNovelExportCount()).toBe(0)
    await expect(h.call('write', { handle: begin.handle, chunk: new Uint8Array([1]) })).rejects.toThrow()
    expect(await fsp.readFile(target, 'utf8')).toBe('半截')
  })

  it('不支持的格式与空内容分别报错', async () => {
    const h = makeHarness({ canceled: false, filePath: path.join(dir, 'x.txt') }, dir)
    await expect(h.call('begin', { format: 'pdf', defaultName: 'b' })).rejects.toThrow('不支持的导出格式')
    const begin = await h.call('begin', { format: 'txt', defaultName: 'b' })
    await expect(h.call('write', { handle: begin.handle, chunk: new Uint8Array() })).rejects.toThrow('写入内容为空')
  })

  it('另存为对话框收到净化后的默认文件名与扩展名', async () => {
    const h = makeHarness({ canceled: true }, dir)
    await h.call('begin', { format: 'txt-gbk', defaultName: '非/法:字符"书名"' })
    expect(h.dialogCalls[0].defaultPath).toBe(path.join(dir, '非法字符书名.txt'))
  })

  it('defaultName 已带扩展名时不产生双扩展名', async () => {
    const h = makeHarness({ canceled: true }, dir)
    // 渲染层 writer.fileName 已带 .txt（回归：曾出现「书名.txt.txt」）
    await h.call('begin', { format: 'txt', defaultName: '书名.txt' })
    expect(h.dialogCalls[0].defaultPath).toBe(path.join(dir, '书名.txt'))

    await h.call('begin', { format: 'epub', defaultName: '书名.epub' })
    expect(h.dialogCalls[1].defaultPath).toBe(path.join(dir, '书名.epub'))

    // 大小写混用的扩展名同样剥掉（.TXT）
    await h.call('begin', { format: 'txt', defaultName: '书名.TXT' })
    expect(h.dialogCalls[2].defaultPath).toBe(path.join(dir, '书名.txt'))

    // 正文里真带点的书名不受影响（只剥当前格式的扩展名）
    await h.call('begin', { format: 'txt', defaultName: 'v1.2 说明.txt' })
    expect(h.dialogCalls[3].defaultPath).toBe(path.join(dir, 'v1.2 说明.txt'))
  })
})
