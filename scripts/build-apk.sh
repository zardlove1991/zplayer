#!/bin/bash
set -euo pipefail

# ============================================================
# zplayer uni-app Android 离线打包一键脚本
# 用法: ./scripts/build-apk.sh [--skip-build] [--debug]
# ============================================================

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
APP_ID="__UNI__1F1A5A5"
APP_VERSION="0.1.0"
# zplayer appkey（可通过环境变量 APP_KEY 覆盖）
APP_KEY="${APP_KEY:-8cb95d57bcc2f50a7ed8f51c1192b2f3}"

# Android SDK 工程路径（可按实际位置修改）
ANDROID_SDK_DIR="${ANDROID_SDK_DIR:-$PROJECT_DIR/android-sdk}"
AS_PROJECT="$ANDROID_SDK_DIR/HBuilder-Integrate-AS"
ASSETS_DIR="$AS_PROJECT/simpleDemo/src/main/assets"

# 输出目录
OUTPUT_DIR="$PROJECT_DIR/dist/apk"

# 颜色
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

log_info()  { echo -e "${GREEN}[INFO]${NC} $1"; }
log_warn()  { echo -e "${YELLOW}[WARN]${NC} $1"; }
log_error() { echo -e "${RED}[ERROR]${NC} $1"; }

# 解析参数
SKIP_BUILD=false
BUILD_TYPE="release"
for arg in "$@"; do
  case $arg in
    --skip-build) SKIP_BUILD=true ;;
    --debug)      BUILD_TYPE="debug" ;;
    --help|-h)
      echo "用法: $0 [--skip-build] [--debug]"
      echo "  --skip-build   跳过 uni build，直接用已有资源打包"
      echo "  --debug        构建 debug 版本（默认 release）"
      exit 0
      ;;
  esac
done

# ---- 1. 环境检查 ----
log_info "检查环境..."

if [[ -z "${JAVA_HOME:-}" ]]; then
  # 尝试自动检测
  if [[ "$(uname)" == "Darwin" ]]; then
    DETECTED_JAVA=$(/usr/libexec/java_home -v 17 2>/dev/null || true)
    if [[ -n "$DETECTED_JAVA" ]]; then
      export JAVA_HOME="$DETECTED_JAVA"
      log_info "自动检测 JAVA_HOME (macOS): $JAVA_HOME"
    fi
  elif [[ "$(uname)" == "MINGW"* || "$(uname)" == "CYGWIN"* || "$(uname)" == "MSYS"* ]]; then
    log_warn "未设置 JAVA_HOME,Windows 请手动指定 JDK 17 安装路径,例如:"
    echo "  export JAVA_HOME=\"C:/Program Files/Java/jdk-17\""
  fi

  if [[ -z "${JAVA_HOME:-}" ]]; then
    log_error "未找到 JDK 17，请安装后设置 JAVA_HOME"
    exit 1
  fi
fi

if [[ ! -d "$ANDROID_SDK_DIR" ]]; then
  log_error "Android 离线 SDK 目录不存在: $ANDROID_SDK_DIR"
  echo "  请下载 SDK 或设置环境变量 ANDROID_SDK_DIR"
  exit 1
fi

if ! command -v java &>/dev/null; then
  log_error "java 命令不可用，请检查 JAVA_HOME 配置"
  exit 1
fi

log_info "Java: $(java -version 2>&1 | head -1)"

# ---- 2. 构建 uni-app 资源 ----
if [[ "$SKIP_BUILD" == "false" ]]; then
  log_info "构建 uni-app (app 平台)..."
  cd "$PROJECT_DIR"
  pnpm build:app
  log_info "uni-app 构建完成"
else
  log_warn "跳过 uni-app 构建，使用已有资源"
  if [[ ! -d "$PROJECT_DIR/dist/build/app" ]]; then
    log_error "dist/build/app 不存在，请先构建或去掉 --skip-build"
    exit 1
  fi
fi

# ---- 3. 复制资源到 Android 工程 ----
log_info "复制 app 资源到 Android 工程..."

APP_ASSETS_DIR="$ASSETS_DIR/apps/$APP_ID/www"
mkdir -p "$APP_ASSETS_DIR"

# 清空旧资源并复制新资源
rm -rf "${APP_ASSETS_DIR:?}"/*
cp -r "$PROJECT_DIR/dist/build/app/"* "$APP_ASSETS_DIR/"

log_info "资源复制完成: $(du -sh "$APP_ASSETS_DIR" | cut -f1)"

# ---- 3.5 修复 manifest.json modules + push plugins ----
MANIFEST_FILE="$APP_ASSETS_DIR/manifest.json"
if [[ -f "$MANIFEST_FILE" ]]; then
  python3 -c "
import json
with open('$MANIFEST_FILE', 'r') as f:
    d = json.load(f)
plus = d.setdefault('plus', {})
changed = False
# 修复 modules
if not plus.get('modules'):
    plus['modules'] = {'Push': {'description': '消息推送'}}
    changed = True
# 修复 distribute.plugins.push
plugins = plus.setdefault('distribute', {}).setdefault('plugins', {})
if 'push' not in plugins:
    plugins['push'] = {}
    changed = True
if changed:
    with open('$MANIFEST_FILE', 'w') as f:
        json.dump(d, f, ensure_ascii=False, indent=2)
    print('已修复 manifest: modules + push plugin')
else:
    print('manifest 已完整，跳过')
"
fi

# ---- 3.5 修复 compilerVersion 匹配 SDK 版本（消除版本不匹配警告） ----
SDK_VERSION="4.71"
if [[ -f "$MANIFEST_FILE" ]]; then
  python3 -c "
import json
with open('$MANIFEST_FILE', 'r') as f:
    d = json.load(f)
uniapp = d.get('plus', {}).get('uni-app', {})
if uniapp.get('compilerVersion') != '$SDK_VERSION':
    uniapp['compilerVersion'] = '$SDK_VERSION'
    with open('$MANIFEST_FILE', 'w') as f:
        json.dump(d, f, ensure_ascii=False, indent=2)
    print(f'已修复 compilerVersion: $SDK_VERSION')
else:
    print('compilerVersion 已匹配，跳过')
"
fi

# ---- 3.6 同步 displayName 到 Android strings.xml ----
STRINGS_XML="$AS_PROJECT/simpleDemo/src/main/res/values/strings.xml"
if [[ -f "$MANIFEST_FILE" && -f "$STRINGS_XML" ]]; then
  python3 -c "
import json, re
with open('$MANIFEST_FILE', 'r') as f:
    d = json.load(f)
display_name = d.get('plus', {}).get('displayName', '') or d.get('name', '')
if display_name:
    with open('$STRINGS_XML', 'r') as f:
        content = f.read()
    content = re.sub(r'<string name=\"app_name\">[^<]*</string>', f'<string name=\"app_name\">{display_name}</string>', content)
    with open('$STRINGS_XML', 'w') as f:
        f.write(content)
    print(f'已同步应用名称: {display_name}')
else:
    print('未找到 displayName，跳过')
"
fi

# ---- 4. 复制 Push 模块 AAR ----
PUSH_AARS=("aps-release.aar" "aps-unipush-release.aar")
SDK_LIBS_DIR="$ANDROID_SDK_DIR/SDK/libs"
for aar in "${PUSH_AARS[@]}"; do
  if [[ -f "$SDK_LIBS_DIR/$aar" ]]; then
    cp "$SDK_LIBS_DIR/$aar" "$AS_PROJECT/simpleDemo/libs/"
    log_info "已复制 Push 模块: $aar"
  else
    log_warn "Push 模块 AAR 不存在: $SDK_LIBS_DIR/$aar"
  fi
done

# ---- 5. 更新 dcloud_control.xml ----
log_info "更新 dcloud_control.xml..."
cat > "$ASSETS_DIR/data/dcloud_control.xml" << EOF
<hbuilder>
<apps>
    <app appid="$APP_ID" appver="$APP_VERSION" appkey="$APP_KEY"/>
</apps>
</hbuilder>
EOF

# ---- 6. Gradle 构建 APK ----
log_info "开始 Gradle 构建 ($BUILD_TYPE)..."
cd "$AS_PROJECT"

chmod +x gradlew

./gradlew clean

if [[ "$BUILD_TYPE" == "release" ]]; then
  ./gradlew assembleRelease
  APK_SRC="$AS_PROJECT/simpleDemo/build/outputs/apk/release/simpleDemo-release.apk"
else
  ./gradlew assembleDebug
  APK_SRC="$AS_PROJECT/simpleDemo/build/outputs/apk/debug/simpleDemo-debug.apk"
fi

if [[ ! -f "$APK_SRC" ]]; then
  log_error "APK 构建失败，未找到产物: $APK_SRC"
  exit 1
fi

# ---- 7. 复制 APK 到输出目录 ----
mkdir -p "$OUTPUT_DIR"
TIMESTAMP=$(date +%Y%m%d_%H%M%S)
APK_NAME="zplayer-${BUILD_TYPE}-${APP_VERSION}-${TIMESTAMP}.apk"
APK_DEST="$OUTPUT_DIR/$APK_NAME"

cp "$APK_SRC" "$APK_DEST"
APK_SIZE=$(du -sh "$APK_DEST" | cut -f1)

log_info "========================================="
log_info "构建成功!"
log_info "APK: $APK_DEST"
log_info "大小: $APK_SIZE"
log_info "========================================="

# 尝试打开 Finder
if [[ "$(uname)" == "Darwin" ]]; then
  open -R "$APK_DEST"
fi
