// packages/shared/src/index.ts
// 顶层入口：只 re-export core。video/music 用子路径 import（@zplayer/shared/video），
// 避免全量引入（video 进来后顶层 . 只导 core，video/music 各自独立子路径）。
export * from './sync'
export * from './core'
