#!/usr/bin/env node
// scripts/sync-pen-design.mjs
// 把 Pencil 桌面端的 zplayer.pen 设计稿 + images 资源复制到仓库 docs/ui-ux-design/。
//
// 只做复制，不做 git 提交 —— 提交与推送由用户自己决定（约定：代码/文件不自动提交）。
// 由 launchd（com.zplayer.pen-sync）在 Pencil 保存后自动触发，也可手动 `pnpm sync:design`。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEST_DIR = path.join(ROOT, 'docs', 'ui-ux-design')
const PEN_NAME = 'zplayer.pen'
const PENCIL_DOCS = path.join(os.homedir(), '.pencil', 'documents')
const LOCK_FILE = path.join(os.tmpdir(), 'zplayer-pen-sync.lock.json')

// 已知的 Pencil 文档 ID 优先；Pencil 重建文档后 ID 会变，此时回退到按文件名扫描
const KNOWN_DOC_ID = '6b076579-0d12-44bd-a28a-a76162248dd2'

function log(...args) {
  console.log(`[pen-sync ${new Date().toLocaleTimeString('zh-CN')}]`, ...args)
}

// launchd 触发的短命进程里没有 setTimeout 需要的等待语义，直接同步睡
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function findSourcePen() {
  const known = path.join(PENCIL_DOCS, KNOWN_DOC_ID, PEN_NAME)
  if (fs.existsSync(known))
    return known

  if (!fs.existsSync(PENCIL_DOCS))
    return null

  const hits = []
  for (const id of fs.readdirSync(PENCIL_DOCS)) {
    const p = path.join(PENCIL_DOCS, id, PEN_NAME)
    if (fs.existsSync(p))
      hits.push(p)
  }
  if (!hits.length)
    return null

  // 多个同名副本时取最近修改的那个（用户正在编辑的那份）
  hits.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
  return hits[0]
}

function isAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  }
  catch {
    return false
  }
}

function acquireLock() {
  try {
    const old = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'))
    if (old?.pid && isAlive(old.pid))
      return false
  }
  catch {}
  fs.writeFileSync(LOCK_FILE, JSON.stringify({ pid: process.pid, ts: Date.now() }))
  process.on('exit', () => {
    try {
      fs.unlinkSync(LOCK_FILE)
    }
    catch {}
  })
  return true
}

// Pencil 保存会连续写多次，等 size/mtime 稳定 1 秒再复制，避免读到半截文件
function waitUntilStable(file, timeoutMs = 10000) {
  const startedAt = Date.now()
  let last = ''
  let stableSince = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    const st = fs.statSync(file)
    const sig = `${st.size}:${st.mtimeMs}`
    if (sig === last) {
      if (Date.now() - stableSince >= 1000)
        return true
    }
    else {
      last = sig
      stableSince = Date.now()
    }
    sleepSync(200)
  }
  return true
}

function filesEqual(a, b) {
  try {
    const sa = fs.statSync(a)
    const sb = fs.statSync(b)
    if (sa.size !== sb.size)
      return false
    return fs.readFileSync(a).equals(fs.readFileSync(b))
  }
  catch {
    return false
  }
}

function copyIfChanged(src, dest, changed) {
  if (filesEqual(src, dest))
    return
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.copyFileSync(src, dest)
  changed.push(path.relative(ROOT, dest))
}

function copyImages(srcDir, destDir, changed) {
  if (!fs.existsSync(srcDir))
    return
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const src = path.join(srcDir, entry.name)
    const dest = path.join(destDir, entry.name)
    if (entry.isDirectory())
      copyImages(src, dest, changed)
    else if (entry.isFile())
      copyIfChanged(src, dest, changed)
  }
}

function main() {
  if (!acquireLock()) {
    log('已有同步实例在运行，跳过本次触发')
    return
  }

  const srcPen = findSourcePen()
  if (!srcPen) {
    log('未找到 Pencil 文档目录中的 zplayer.pen，跳过（先在 Pencil 里打开设计稿）')
    return
  }

  waitUntilStable(srcPen)

  const changed = []
  copyIfChanged(srcPen, path.join(DEST_DIR, PEN_NAME), changed)
  copyImages(path.join(path.dirname(srcPen), 'images'), path.join(DEST_DIR, 'images'), changed)

  if (changed.length) {
    log(`已复制 ${changed.length} 个文件：`)
    for (const f of changed)
      log(`  ${f}`)
    log('提示：提交/推送由你手动执行（git add docs/ui-ux-design）。')
  }
  else {
    log('设计稿无变化，未复制。')
  }
}

main()
