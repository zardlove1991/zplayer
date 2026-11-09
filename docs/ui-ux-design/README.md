# UI/UX 设计稿（zplayer.pen）

`zplayer.pen` 是 Pencil（pen.dev）设计稿，`images/` 是文档内引用的参考截图。

## 为什么放在仓库里

设计稿在 macOS 上用 Pencil 编辑，入库后 Windows 等设备 `git pull` 即可拿到同一份设计稿。

## macOS 自动同步（只复制，不提交）

`scripts/install-pen-sync-mac.sh` 会安装一个 launchd 监听（`com.zplayer.pen-sync`）：

- Pencil 保存设计稿后，自动把 `~/.pencil/documents/<文档ID>/zplayer.pen` + `images/` 复制到本目录
- **不会自动 git 提交/推送** —— 提交仍由你手动执行，符合仓库「不自动提交」约定
- 日志：`~/Library/Logs/zplayer-pen-sync.log`

首次安装：

```bash
pnpm install:pen-sync
```

手动同步一次（比如怀疑没触发时）：

```bash
pnpm sync:design
```

卸载监听：

```bash
launchctl bootout "gui/$(id -u)/com.zplayer.pen-sync"
rm ~/Library/LaunchAgents/com.zplayer.pen-sync.plist
```

> Pencil 若删除并重建文档，文档 ID 会变；重新跑一次 `pnpm install:pen-sync` 即可更新监听路径。

## Windows 端

`git pull` 后直接用 Pencil 打开本目录的 `zplayer.pen`，`images/` 需要一起保留（pen 里有对这些截图的引用）。
