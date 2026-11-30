// 构建变体 alias：把 @zplayer/desktop-ui 的裸包名指向全量 / 极简两个入口。
// find 用 ^...$ 锚定，只替换裸包名，不吞 @zplayer/desktop-ui/entries/* 子路径。
// 未设置 VITE_APP_VARIANT 时 minimal 为 false，行为与今天完全一致。
export function variantAliases(uiRoot, minimal) {
  return [
    {
      find: /^@zplayer\/desktop-ui$/,
      replacement: `${uiRoot}/${minimal ? 'index.minimal.ts' : 'index.ts'}`,
    },
    // WebDAV 隔离（spec §5.8）：极简图把 @/utils/webdav 指向空实现 stub，
    // 全量仍指向真实现。必须排在通用 '@' alias 之前（两个 vite config 已保证）。
    {
      find: /^@\/utils\/webdav$/,
      replacement: `${uiRoot}/${minimal ? 'utils/webdav.stub.ts' : 'utils/webdav.ts'}`,
    },
  ]
}
