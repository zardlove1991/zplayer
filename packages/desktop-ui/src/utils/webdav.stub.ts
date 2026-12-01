// 极简变体的 WebDAV 空实现：`@/utils/webdav` 在 minimal 构建经 variant/alias.js
// 指向本文件（全量仍指向 utils/webdav.ts）。只导出 scheduleDataSync，若极简模块图
// 将来新增其他 webdav 符号，构建会立刻失败——这是刻意保留的边界警报。
// 参考 spec §5.8：同步配置、二维码、配对均不进入极简模块图。
export function scheduleDataSync(): void {}
