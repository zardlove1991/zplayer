#!/usr/bin/env bash
# ============================================================
# zplayer mobile（uni-app）Android 离线打包
#
# 用法:
#   bash scripts/build-mobile-apk.sh                 # 打 debug 包
#   bash scripts/build-mobile-apk.sh --release       # 打 release 包（需签名环境变量）
#   bash scripts/build-mobile-apk.sh --skip-build    # 跳过 uni build，用已有资源
#
# 环境变量:
#   DCLOUD_APPKEY              DCloud appkey（默认已内置 __UNI__1F1A5A5 的 Android 密钥）
#   ZPLAYER_KEYSTORE_FILE      release 签名文件路径
#   ZPLAYER_KEYSTORE_PASSWORD  release 密钥库密码
#   ZPLAYER_KEY_ALIAS          release 别名
#   ZPLAYER_KEY_PASSWORD       release 别名密码
#   VERSION / VERSION_CODE     版本号（默认取 apps/desktop/package.json）
# ============================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
MOBILE_DIR="$REPO_ROOT/apps/mobile"
ANDROID_DIR="$MOBILE_DIR/android"
ASSETS_DIR="$ANDROID_DIR/simpleDemo/src/main/assets"

APP_ID="__UNI__1F1A5A5"
DCLOUD_APPKEY="${DCLOUD_APPKEY:-8cb95d57bcc2f50a7ed8f51c1192b2f3}"

BUILD_TYPE="debug"
SKIP_BUILD=false
VERSION="${VERSION:-}"
VERSION_CODE="${VERSION_CODE:-}"

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; NC='\033[0m'
log_info()  { echo -e "${GREEN}[INFO]${NC} $1"; }
log_warn()  { echo -e "${YELLOW}[WARN]${NC} $1"; }
log_error() { echo -e "${RED}[ERROR]${NC} $1"; }

for arg in "$@"; do
  case $arg in
    --debug)      BUILD_TYPE="debug" ;;
    --release)    BUILD_TYPE="release" ;;
    --skip-build) SKIP_BUILD=true ;;
    --help|-h)
      sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) log_error "未知参数: $arg（用 --help 查看用法）"; exit 1 ;;
  esac
done

# ---- 1. 版本号 ----
if [ -z "$VERSION" ]; then
  VERSION=$(node -p "require('$REPO_ROOT/apps/desktop/package.json').version")
fi
if [ -z "$VERSION_CODE" ]; then
  VERSION_CODE="${GITHUB_RUN_NUMBER:-1}"
fi
log_info "版本: $VERSION (code $VERSION_CODE)，类型: $BUILD_TYPE"

# ---- 2. 环境检查 ----
# 逐个候选校验实际版本：macOS 上 /usr/libexec/java_home -v 17 可能返回 JDK 8 的目录，
# 直接采信会让 gradle 以「不支持的 class 文件版本」失败，所以必须跑 java -version 验证。
detect_jdk17() {
  local candidates=(
    "${JAVA_HOME:-}"
    "/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home"
    "/Library/Java/JavaVirtualMachines/temurin-17.jdk/Contents/Home"
  )
  if [ -x /usr/libexec/java_home ]; then
    candidates+=("$(/usr/libexec/java_home -v 17 2>/dev/null || true)")
  fi
  local c ver
  for c in "${candidates[@]}"; do
    [ -n "$c" ] || continue
    [ -x "$c/bin/java" ] || continue
    ver="$("$c/bin/java" -version 2>&1 | head -1)"
    if [[ "$ver" == *'version "17'* ]]; then
      printf '%s' "$c"
      return 0
    fi
  done
  return 1
}

if ! DETECTED_JDK="$(detect_jdk17)" || [ -z "$DETECTED_JDK" ]; then
  log_error "未找到 JDK 17（AGP 8.7.3 要求 JDK 17+）。可选："
  log_error "  brew install openjdk@17"
  log_error "  export JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home"
  exit 1
fi
export JAVA_HOME="$DETECTED_JDK"
log_info "JAVA_HOME: $JAVA_HOME"

# pnpm：CI 上由 pnpm/action-setup 预装；本地可能只有 corepack（项目 packageManager 声明版本）
if command -v pnpm >/dev/null 2>&1; then
  PNPM_CMD="pnpm"
elif command -v corepack >/dev/null 2>&1; then
  PNPM_CMD="corepack pnpm"
else
  log_error "未找到 pnpm，也未找到 corepack（Node 16+ 自带 corepack）"
  exit 1
fi
log_info "包管理器: $PNPM_CMD"

if [ -z "${ANDROID_HOME:-}" ]; then
  for candidate in "$HOME/Library/Android/sdk" "$HOME/Android/Sdk" "/usr/local/android-sdk"; do
    if [ -d "$candidate" ]; then ANDROID_HOME="$candidate"; break; fi
  done
fi
if [ -z "${ANDROID_HOME:-}" ]; then
  log_error "未找到 Android SDK，请设置 ANDROID_HOME"
  exit 1
fi
export ANDROID_HOME
log_info "ANDROID_HOME: $ANDROID_HOME"

# ---- 3. 构建 uni-app 资源 ----
if [ "$SKIP_BUILD" = "false" ]; then
  log_info "构建 uni-app (app 平台)..."
  (cd "$REPO_ROOT" && $PNPM_CMD --filter @zplayer/mobile build:app)
fi

APP_RES="$MOBILE_DIR/dist/build/app"
if [ ! -d "$APP_RES" ]; then
  log_error "未找到 uni-app 产物: $APP_RES"
  exit 1
fi

# ---- 4. 复制资源到 Android 工程 ----
# 用 rsync --delete 精确同步：覆盖新文件的同时清掉上次构建的残留。
# 刻意不用 rm -rf —— 该目录单次有数百个产物文件，整目录删除会触发批量删除确认而中断。
# rsync 只删除真正多余的差异文件，数量极小，且 macOS/Linux/CI 均自带。
WWW_DIR="$ASSETS_DIR/apps/$APP_ID/www"
log_info "同步资源到 $WWW_DIR"
mkdir -p "$WWW_DIR"
if command -v rsync >/dev/null 2>&1; then
  rsync -a --delete "$APP_RES/" "$WWW_DIR/"
else
  cp -R "$APP_RES/." "$WWW_DIR/"
fi
log_info "资源体积: $(du -sh "$WWW_DIR" | cut -f1)"

# ---- 5. 同步版本号到 manifest.json ----
MANIFEST="$WWW_DIR/manifest.json"
if [ -f "$MANIFEST" ]; then
  node -e "
    const fs = require('fs')
    const p = process.argv[1]
    const d = JSON.parse(fs.readFileSync(p, 'utf8'))
    d.versionName = process.argv[2]
    d.versionCode = process.argv[3]
    fs.writeFileSync(p, JSON.stringify(d, null, 2))
  " "$MANIFEST" "$VERSION" "$VERSION_CODE"
  log_info "已同步 manifest 版本: $VERSION ($VERSION_CODE)"
fi

# ---- 6. 生成 dcloud_control.xml（含 appid / 版本 / appkey）----
mkdir -p "$ASSETS_DIR/data"
cat > "$ASSETS_DIR/data/dcloud_control.xml" <<EOF
<hbuilder>
<apps>
    <app appid="$APP_ID" appver="$VERSION" appkey="$DCLOUD_APPKEY"/>
</apps>
</hbuilder>
EOF
log_info "已生成 dcloud_control.xml (appid=$APP_ID)"

# ---- 7. Gradle 构建 ----
log_info "开始 Gradle 构建 ($BUILD_TYPE)..."
cd "$ANDROID_DIR"
chmod +x gradlew

export ZPLAYER_VERSION_CODE="$VERSION_CODE"
export ZPLAYER_VERSION_NAME="$VERSION"

GRADLE_FLAGS=(-Dorg.gradle.java.home="$JAVA_HOME" --no-daemon)

if [ "$BUILD_TYPE" = "release" ]; then
  ./gradlew "${GRADLE_FLAGS[@]}" assembleRelease
  OUT_APK_DIR="$ANDROID_DIR/simpleDemo/build/outputs/apk/release"
  if [ -f "$OUT_APK_DIR/simpleDemo-release.apk" ]; then
    APK_SRC="$OUT_APK_DIR/simpleDemo-release.apk"
  elif [ -f "$OUT_APK_DIR/simpleDemo-release-unsigned.apk" ]; then
    APK_SRC="$OUT_APK_DIR/simpleDemo-release-unsigned.apk"
    log_warn "未配置签名，产出的是未签名 APK（安装前需手动签名）"
  else
    log_error "未找到 release APK，目录内容:"; ls -la "$OUT_APK_DIR"; exit 1
  fi
else
  ./gradlew "${GRADLE_FLAGS[@]}" assembleDebug
  APK_SRC="$ANDROID_DIR/simpleDemo/build/outputs/apk/debug/simpleDemo-debug.apk"
  [ -f "$APK_SRC" ] || { log_error "未找到 debug APK: $APK_SRC"; exit 1; }
fi

# ---- 8. 输出到 dist/apk ----
OUT_DIR="$REPO_ROOT/dist/apk"
mkdir -p "$OUT_DIR"
APK_NAME="ZPlayer-${VERSION}-${BUILD_TYPE}.apk"
cp "$APK_SRC" "$OUT_DIR/$APK_NAME"

log_info "========================================="
log_info "构建成功"
log_info "APK: $OUT_DIR/$APK_NAME"
log_info "大小: $(du -sh "$OUT_DIR/$APK_NAME" | cut -f1)"
log_info "========================================="
