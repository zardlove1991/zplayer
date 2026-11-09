#!/usr/bin/env bash
# scripts/install-pen-sync-mac.sh
# 安装/更新 macOS launchd 监听：Pencil 保存 zplayer.pen 后自动复制到仓库 docs/ui-ux-design/。
# 只复制，不做 git 提交 —— 提交/推送由用户手动执行。
#
# 用法：bash scripts/install-pen-sync-mac.sh
# 卸载：launchctl bootout "gui/$(id -u)/com.zplayer.pen-sync" && rm ~/Library/LaunchAgents/com.zplayer.pen-sync.plist
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PENCIL_DOCS="$HOME/.pencil/documents"
KNOWN_ID="6b076579-0d12-44bd-a28a-a76162248dd2"
SERVICE="com.zplayer.pen-sync"
PLIST="$HOME/Library/LaunchAgents/$SERVICE.plist"
LOG="$HOME/Library/Logs/zplayer-pen-sync.log"

NODE_BIN="$(command -v node || true)"
if [[ -z "$NODE_BIN" ]]; then
  echo "未找到 node：请先确保当前 shell 里 node 可用（nvm use 20 等）后再运行本脚本" >&2
  exit 1
fi

# 优先使用已知文档 ID；文档被 Pencil 重建后 ID 会变，回退到扫描最新修改的 zplayer.pen
if [[ -f "$PENCIL_DOCS/$KNOWN_ID/zplayer.pen" ]]; then
  DOC_DIR="$PENCIL_DOCS/$KNOWN_ID"
else
  DOC_FILE="$(find "$PENCIL_DOCS" -maxdepth 2 -name zplayer.pen -type f 2>/dev/null \
    -exec stat -f '%m|%N' {} \; | sort -rn | head -1 | cut -d'|' -f2- || true)"
  if [[ -z "$DOC_FILE" ]]; then
    echo "未找到 zplayer.pen：请先在 Pencil 里打开设计稿，再重新运行本脚本" >&2
    exit 1
  fi
  DOC_DIR="$(dirname "$DOC_FILE")"
fi

mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"

cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$SERVICE</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE_BIN</string>
    <string>$ROOT/scripts/sync-pen-design.mjs</string>
  </array>
  <key>WatchPaths</key>
  <array>
    <string>$PENCIL_DOCS</string>
    <string>$DOC_DIR</string>
    <string>$DOC_DIR/zplayer.pen</string>
    <string>$DOC_DIR/images</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>ThrottleInterval</key><integer>15</integer>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
EOF

launchctl bootout "gui/$(id -u)/$SERVICE" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
launchctl kickstart -k "gui/$(id -u)/$SERVICE"

echo "已安装并启动 $SERVICE"
echo "  监听：$DOC_DIR"
echo "  复制到：$ROOT/docs/ui-ux-design"
echo "  日志：$LOG"
echo "  注意：只自动复制，不自动提交；提交/推送仍由你手动执行。"
