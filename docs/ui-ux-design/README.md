# UI/UX 设计稿（zplayer.pen）

`zplayer.pen` 是 Pencil（pen.dev）设计稿，`images/` 是文档内引用的图片资源。

## 工作流：仓库文件即工作文档

这份 `.pen` 就是 Pencil 的**工作文档本体**（通过 Pencil 另存为到本路径），不是任何其他位置的副本：

- macOS / Windows 都直接用 Pencil 打开 `docs/ui-ux-design/zplayer.pen` 编辑，**保存即落盘仓库**，无需任何同步脚本
- 编辑产生的图片资源会自动写入同目录 `images/`，提交时一起带上
- 提交/推送按你平时的节奏手动执行；另一台设备 `git pull` 后打开同一文件继续开发

## 注意

- 不要再把 `~/.pencil/documents/<文档ID>/` 下的旧副本当主文档编辑，避免两份漂移
- Pencil 若把文档「另存为」到别处，记得最终仍要保存回本路径，否则仓库拿不到最新版
