# Android 端 ATS 配置（自定义基座）

## 背景

`migu_video` 直播流实际地址 `http://hlszymgsplive.miguvideo.com:8080` 是明文 HTTP。
iOS 已通过 `manifest.json` 的 `NSAppTransportSecurity` 单域允许。

Android 默认禁止明文流量（Android 9+ / API 28+ `usesCleartextTraffic="false"`），
但 **uni-app 标准 JSON manifest 不支持 networkSecurityConfig**，
需要通过 HBuilderX 自定义基座 + 手动编辑原生资源。

## 步骤（HBuilderX）

### 1. 制作自定义基座

1. HBuilderX → 运行 → 运行到手机或模拟器 → 制作自定义调试基座
2. 选择 Android → 等待打包完成
3. 打包产物在 `unpackage/debug/android_debug.apk` 或类似路径

### 2. 修改自定义基座的 networkSecurityConfig

1. 解压自定义基座 APK（用 jadx / apktool / 7zip）
2. 编辑 `res/xml/network_security_config.xml`：

```xml
<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <domain-config cleartextTrafficPermitted="true">
    <domain includeSubdomains="false">hlszymgsplive.miguvideo.com</domain>
  </domain-config>
</network-security-config>
```

3. 编辑 `AndroidManifest.xml`，给 `<application>` 标签加：
```xml
<application
  android:name="io.dcloud.application.DCloudApplication"
  android:networkSecurityConfig="@xml/network_security_config"
  ...>
```

4. 重新打包 APK 并签名（推荐 `apktool b decoded/ → zipalign -v 4 unsigned.apk aligned.apk → apksigner sign --ks my-release-key.jks aligned.apk` 三步；或直接用 HBuilderX「运行 → 运行到 Android App 基座」让 IDE 帮你打包签名），安装到真机

### 3. 替代方案（不推荐生产）

HBuilderX manifest UI 的 **「允许 HTTP 协议」** 全局开关（manifest.json → App 模块配置 → 安卓打包配置 → 安全与隐私）：

- 优点：HBuilderX 一键开，不需要解包
- 缺点：**全局允许**，不推荐生产环境（安全风险大）

## 为什么不 commit 到 zplayer repo

- 自定义基座是 build 产物，按项目惯例不入仓
- 原生 manifest 改动属于 HBuilderX 工程配置，不在 src/manifest.json JSON 表达范围

## 相关

- 实际验证：HBuilderX 真机打 debug 包，添加咪咕直播源，播放 CCTV1
- 预期：明文 m3u8 流不再被 Android cleartext 拦截
