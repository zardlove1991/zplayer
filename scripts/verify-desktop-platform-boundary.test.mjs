import test from 'node:test'
import assert from 'node:assert/strict'
import { findForbiddenBridgeReferences } from './verify-desktop-platform-boundary.mjs'

test('UI 中出现 Electron API 时报告文件与行号', () => {
  const hits = findForbiddenBridgeReferences('const x = 1\nwindow.electronAPI.invoke("x")', 'Example.ts')
  assert.equal(hits.length, 1)
  assert.equal(hits[0].line, 2)
})

test('注释行豁免', () => {
  assert.equal(findForbiddenBridgeReferences('// electronAPI 历史说明', 'Example.ts').length, 0)
  assert.equal(findForbiddenBridgeReferences('* JSDoc 提到 electronAPI', 'Example.ts').length, 0)
})

test('Tauri 专用导入同样拦截', () => {
  const hits = findForbiddenBridgeReferences("import { invoke } from '@tauri-apps/api/core'", 'Example.vue')
  assert.equal(hits.length, 1)
})
