// 构建变体 alias：把 @zplayer/desktop-ui 的裸包名指向全量 / 极简两个入口。
// find 用 ^...$ 锚定，只替换裸包名，不吞 @zplayer/desktop-ui/entries/* 子路径。
// 未设置 VITE_APP_VARIANT 时 minimal 为 false，行为与今天完全一致。
export function variantAliases(uiRoot, minimal) {
  return [
    {
      find: /^@zplayer\/desktop-ui$/,
      replacement: `${uiRoot}/${minimal ? 'index.minimal.ts' : 'index.ts'}`,
    },
  ]
}