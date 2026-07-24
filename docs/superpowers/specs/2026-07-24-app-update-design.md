# APP 版本更新功能设计（WGT 热更新 + APK 整包兜底）

- 日期：2026-07-24
- 状态：待实现（设计已与需求方确认）
- 涉及文件：`src/App.vue`、`src/layouts/tabbar.vue`、`src/pages/my/index.vue`
- 后端：HBuilderX uni-upgrade-center（DCloud uniCloud）

## 1. 背景与目标

当前每次 APP 更新都需要手动分发新 APK 给客户重新下载安装。目标：

- 改了前端代码（Vue 组件、适配器逻辑）后，用户在 APP 内点一下"检查更新"，几秒到十几秒就能用上新代码，**不用重新下载安装 APK**。
- APP 能**主动检测**新版本并弹窗告知用户（不用用户自己想起来去检查）。
- 原生模块变更（permissions / sdkConfigs / modules）必须走整包更新时，APP 自动降级为引导下载新 APK。

## 2. 决策汇总

| 决策项 | 选择 |
|--------|------|
| 更新方式 | **C**：WGT 热更新为主 + APK 整包兜底（APP 根据 uni-upgrade-center 返回的 `storeType` 自动判断） |
| 版本托管 | **D1**：HBuilderX uni-upgrade-center（DCloud uniCloud 阿里云/腾讯云） |
| 触发时机 | **T2**：启动静默检查 + 「我的」页手动按钮兜底 |
| 强制策略 | **A**：默认可选更新；发布时勾选 `isForce` 才强制 |
| iOS 处理 | **A**：本期只做 Android；iOS 在「我的」页留占位文案"iOS 用户请前往 App Store 更新"，不接 API |
| 后端部署 | **U1**：DCloud uniCloud（阿里云/腾讯云，免费额度） |
| 实现深度 | **B**：标准版——自定义弹窗 + `composables/useAppUpdate()` 薄封装 |
| 节流策略 | 同版本 24h 内启动不重复弹；强制更新与手动检查不受节流限制 |

## 3. 技术现实

uni-app 有两种 APP 更新方式：

| 方式 | 机制 | 限制 |
|------|------|------|
| **WGT 资源热更新** | 只下载替换 `www/` 下的前端资源（HTML/JS/CSS），`plus.runtime.install(wgtPath)` + `plus.runtime.restart()` | 只能更新前端代码；原生模块变更（manifest 的 permissions/modules/sdkConfigs）必须走整包；HBuilderX 打包时要勾"生成 WGT 资源包" |
| **APK 整包更新** | 下载新 APK，`plus.runtime.install(apkPath)` 调起系统安装器引导安装 | 用户要重新下载安装；Android 需"未知来源安装"权限 |

结论：两者结合。uni-upgrade-center 后台发布时每条版本记录带 `storeType`（`WGT` / `APK`）字段，客户端按字段自动分流，**APP 不自己判断该用哪种**——发布者勾什么，APP 执行什么。

## 4. 范围与非目标

### 范围

- Android 端完整更新闭环：启动检查 + 手动检查 + WGT 热更新 + APK 整包引导安装 + 强制更新 + 节流。
- 自定义弹窗 UI（WotDesign 风格，与项目一致）。
- 「我的」页版本号动态读取 + 可点触发检查。

### 非目标（YAGNI，后续按需做）

- iOS 更新功能：本期只留占位文案。后续接 App Store 跳转提示。
- 子包页面（播放页 `pages-sub/player`、详情页等）的启动检查弹窗：这些页面走 `default` 布局不经过 `tabbar`，弹窗挂载点不在那里。冷启动一般进首页，可接受此限制（见 §10）。
- 定时轮询检查：不做，浪费流量电量。
- 下载断点续传：uni-upgrade-center 不支持，失败从头重下。
- 文件 hash 校验：依赖 uni-upgrade-center 的 URL 可靠性，不做客户端校验。
- 版本灰度发布 / 分渠道发布：uni-upgrade-center 后台支持，但客户端本期不区分渠道。

## 5. 架构

5 层，从下到上：

```
┌─────────────────────────────────────────────────────┐
│  1. 触发层：App.vue onLaunch + 我的页面手动按钮        │  ← 已有/简单接入
├─────────────────────────────────────────────────────┤
│  2. 协调层：composables/useAppUpdate.ts              │  ← 新增（单例响应式状态）
├─────────────────────────────────────────────────────┤
│  3. UI 层：components/AppUpdateModal.vue            │  ← 新增（自定义弹窗）
├─────────────────────────────────────────────────────┤
│  4. 适配层：utils/upgrade-center/index.ts            │  ← 新增（uni-upgrade-center API 薄封装）
│            utils/upgrade-center/types.ts             │  ← 新增（类型定义）
├─────────────────────────────────────────────────────┤
│  5. 后端：HBuilderX uni-upgrade-center 云函数 + 云数据库│  ← 需求方在 uniCloud 控制台部署
└─────────────────────────────────────────────────────┘
```

**分层理由**：

- 触发层与 UI 层完全用项目已有约定（`#ifdef APP-PLUS`、WotDesign、`useTheme`）。
- 协调层用 composable 模式，与项目里 `useSource()` / `useFilm()` / `useTheme()` / `useSiteHealth()` 一致（CLAUDE.md 明确约定）。
- 适配层抽出"是否真的用 uni-upgrade-center"的实现细节，未来想换云端（自建 OSS / GitHub Release）只改这一层。
- 后端用官方模板，不写后端代码，只在 uniCloud 控制台部署。

## 6. 数据流

三条路径共用同一份协调层状态（`useAppUpdate()` 单例）与同一个弹窗组件。

### 路径 A：启动自动检查

```
App.vue onLaunch
    │
    ├─ #ifdef APP-PLUS
    │   └─ useAppUpdate().checkOnLaunch()
    │         ├─ getCurrentVersion() → { version, versionCode }
    │         ├─ checkVersion()（调 uni-upgrade-center 云函数）
    │         │      传参：appid、platform=android、version
    │         ├─ 无新版本 → 静默结束（不弹 UI）
    │         ├─ 有新版本：
    │         │     ├─ 读 storeType（WGT / APK）、isForce
    │         │     ├─ 节流判断（见下）
    │         │     │     同版本 24h 内弹过 → 跳过（不弹）
    │         │     │     isForce=true → 不节流（每次启动都弹）
    │         │     └─ 显示 AppUpdateModal
    │         └─ 任何错误 → console.warn + 静默（绝不阻塞 APP 启动）
    └─ #endif
```

### 路径 B：手动触发

```
「我的」页版本号 row @tap
    │
    └─ useAppUpdate().checkManually()
          ├─ 显示 loading（row 右侧 refresh icon 转圈）
          ├─ checkVersion()
          ├─ 无新版本 → uni.showToast('已是最新版本')
          ├─ 有新版本 → 显示 AppUpdateModal
          └─ 错误 → uni.showToast('检查失败，请检查网络')
```

手动检查**不受节流限制**：用户主动点，哪怕 1 分钟前刚弹过也响应。

### 路径 C：用户点"立即更新"（弹窗内）

```
AppUpdateModal "立即更新"按钮 @tap
    │
    └─ useAppUpdate().startDownload()
          ├─ progress: 0% → 100%（监听下载进度回调）
          ├─ 下载完成：
          │     ├─ storeType=WGT → plus.runtime.install(path, {}, restart)
          │     └─ storeType=APK → plus.runtime.install(path, {}, openURL 引导安装)
          ├─ 下载失败 → 弹窗内显示"重试"按钮 + 错误信息
          └─ isForce 时弹窗不可关；可选更新时可点"暂不更新"取消下载
```

### 节流策略

- 用 `uni.setStorageSync('app_update_last_prompt_' + version, Date.now())` 记录上次弹窗时间。
- `checkOnLaunch()` 时读这个 key，若距今 < 24h 且 `isForce=false` → 跳过弹窗。
- 用户点"暂不更新"或"立即更新"都会写入这个时间戳。
- `checkManually()` 不读不写这个 key。
- `isForce=true` 不读不写这个 key（每次启动都弹）。

## 7. 组件拆分

### 新增文件

#### `src/utils/upgrade-center/types.ts`

纯类型定义，无依赖。

```ts
export type StoreType = 'WGT' | 'APK'

export interface UpdateInfo {
  version: string              // 新版本号，如 '0.2.0'
  versionCode: number          // 新版本 code
  storeType: StoreType         // WGT 热更新 or APK 整包
  downloadUrl: string          // 下载地址
  updateLog?: string           // 更新日志（多行文本）
  isForce: boolean             // 是否强制更新
  packageSize?: number         // 包大小（字节，用于显示）
  minVersionCode?: number      // 最低兼容版本（低于此版本必须整包更新）
}

export type CheckResult =
  | { hasUpdate: false }
  | { hasUpdate: true; info: UpdateInfo }
```

#### `src/utils/upgrade-center/index.ts`

uni-upgrade-center API 薄封装，纯函数，**无 Vue 依赖**。

```ts
// 读当前 APP 版本（plus.runtime.getProperty）
getCurrentVersion(): Promise<{ version: string; versionCode: string }>

// 调 uni-upgrade-center 云函数查版本
// 传参：appid=__UNI__1F1A5A5、platform=android、当前 version
// 返回 null = 无更新；返回 UpdateInfo = 有更新
checkVersion(): Promise<UpdateInfo | null>

// 下载包，onProgress 回调 0-100
// 用 plus.downloader.createDownload 实现
downloadPackage(
  info: UpdateInfo,
  onProgress: (progress: number) => void
): Promise<string>  // 返回本地文件路径

// 安装
// storeType=WGT → plus.runtime.install(path, {force:false}, success) + plus.runtime.restart()
// storeType=APK → plus.runtime.install(path, {}, success) 自动调起系统安装器
installPackage(localPath: string, storeType: StoreType): Promise<void>
```

**注意**：`checkVersion()` 的具体云函数调用方式（`uniCloud.callFunction` 还是 `uniCloud.importObject`）及参数名以 uni-upgrade-center 官方文档为准，plan 阶段查证并固化。

#### `src/composables/useAppUpdate.ts`

协调层，**模块级单例 state**（所有调用方共享同一份响应式状态，与项目里 `useSiteHealth()` 模式一致）。

```ts
// state（模块级 ref，非函数内）
currentVersion: Ref<string>           // 当前版本号，onLaunch 时动态读取
isChecking: Ref<boolean>              // 检查中（手动按钮 loading 态）
isDownloading: Ref<boolean>           // 下载中
progress: Ref<number>                 // 0-100
updateInfo: Ref<UpdateInfo | null>    // 当前要更新的信息
modalVisible: Ref<boolean>            // 弹窗显隐
error: Ref<string | null>             // 错误信息（下载阶段用）
retryCount: Ref<number>               // 连续失败次数（强制更新兜底用）

// methods
checkOnLaunch(): Promise<void>        // 启动用，带 24h 节流，失败静默
checkManually(): Promise<void>        // 手动用，不节流，失败 toast
startDownload(): Promise<void>        // 下载 + 安装 + 重启
dismiss(): void                       // 关弹窗（isForce 时无效）
```

#### `src/components/AppUpdateModal.vue`

自定义弹窗，WotDesign 风格。

```ts
props: {
  visible: boolean                    // v-model
  updateInfo: UpdateInfo | null
  isForce: boolean                    // 控制有无"暂不更新"按钮 + 能否物理返回
}
emits: ['update:visible']
```

UI 内容（从上到下）：
- 顶部图标（上传/刷新图标，主题色）
- 新版本号 `v{{ updateInfo.version }}`
- 更新日志（`updateInfo.updateLog`，多行，可滚动区域）
- 包大小提示（若 `packageSize` 存在，显示 `约 XX MB`）
- 下载进度条（`wd-progress`，下载阶段显示）
- 按钮区：
  - `isForce=false`：`[暂不更新] [立即更新]`
  - `isForce=true`：`[立即更新]`（占满宽度）
  - 下载失败：`[重试]`（替代"立即更新"）
  - `isForce=true` 且 `retryCount >= 3`：底部小字"跳过本次（仅本次）"

`isForce=true` 时：
- 不渲染"暂不更新"按钮
- **不额外拦截物理返回键**——Android tab 页按返回键默认退出 APP，用户下次启动仍会被强制更新弹窗拦住，更新绕不过去，语义没破坏。若后续要严格阻止退出，在各 tab 页加 `onBackPress(() => true)`，本期不做。

### 改动文件

#### `src/App.vue`

`onLaunch` 内追加（现有逻辑不动）：

```ts
onLaunch(() => {
  syncNativeTabBarStyle()
  reconcileVideoCacheOnBoot().catch(...)
  // ... 现有逻辑

  // #ifdef APP-PLUS
  // 启动检查更新（失败静默，绝不阻塞启动）
  useAppUpdate().checkOnLaunch().catch((e) => console.warn('[app-update] launch check failed:', e))
  // #endif
})
```

#### `src/layouts/tabbar.vue`

`<wd-config-provider>` 内部挂载全局弹窗：

```html
<wd-config-provider :theme-vars="themeVars">
  <slot />
  <MiniPlayer v-if="isMusicEnabled" />
  <wd-tabbar ...>...</wd-tabbar>
  <!-- #ifdef APP-PLUS -->
  <AppUpdateModal
    v-model:visible="modalVisible"
    :update-info="updateInfo"
    :is-force="updateInfo?.isForce ?? false"
  />
  <!-- #endif -->
</wd-config-provider>
```

`<script setup>` 内 `const { modalVisible, updateInfo } = useAppUpdate()` 解构出 ref（ref 本身是模块级单例，解构不丢失响应性），template 里直接用不加 `.value`。与 App.vue / 我的页共享同一份 state。

#### `src/pages/my/index.vue`

把现有版本号 section（line 182-187）改成动态 + 可点：

```html
<!-- #ifdef APP-PLUS -->
<view class="section">
  <view class="setting-row" @tap="checkManually">
    <view class="setting-label-with-icon">
      <wd-icon name="refresh" size="20px" color="var(--zy-accent)" />
      <text class="setting-label">检查更新</text>
    </view>
    <view class="setting-value">
      <text class="setting-val-dim">v{{ currentVersion }}</text>
      <wd-icon
        :name="isChecking ? 'loading' : 'arrow-right'"
        size="14px"
        color="var(--zy-text-dim)"
      />
    </view>
  </view>
</view>
<!-- #endif -->

<!-- #ifndef APP-PLUS -->
<!-- H5 / 其他端：保留只读版本号 -->
<view class="section">
  <view class="setting-row">
    <text class="setting-label">版本</text>
    <text class="setting-val-dim">{{ appVersion }}</text>
  </view>
</view>
<!-- #endif -->
```

`<script setup>` 内 `const { currentVersion, isChecking, checkManually } = useAppUpdate()` 解构。

**iOS 占位文案**：在 Android 版本 section 下方加一行（`#ifdef APP-PLUS` 内，iOS 运行时显示）：
```html
<!-- #ifdef APP-PLUS -->
<view v-if="platform === 'ios'" class="setting-tip">
  iOS 用户请前往 App Store 更新
</view>
<!-- #endif -->
```
（`platform` 通过 `uni.getSystemInfoSync().platform` 获取。本期不验证 iOS 实际渲染。）

## 8. 错误处理

**总原则**（与 CLAUDE.md 里 App.vue onLaunch 其他异步任务一致的兜底哲学）：

1. 启动检查失败**绝不阻塞** APP 启动——`checkOnLaunch()` 全程 try/catch，任何异常 `console.warn` 后吞掉。
2. H5 优雅降级——无 `plus.runtime`，所有方法 no-op，不暴露更新交互。
3. 错误信息对用户友好——不把 `plus.runtime` 原始错误码抛给用户，统一转中文提示。

### 错误矩阵

| 场景 | 启动检查 | 手动检查 | 下载/安装 |
|------|----------|----------|-----------|
| 网络不通 / 超时 | 静默 + `console.warn` | `toast('检查失败，请检查网络')` | 弹窗内显示"重试"按钮 |
| 云函数返回错误 | 静默 | `toast('检查失败，请稍后再试')` | 弹窗内"重试" |
| H5 环境 | 不执行（`#ifdef APP-PLUS`） | 按钮不渲染 | — |
| WGT 安装失败（包损坏 / appid 不匹配） | — | — | `toast('安装失败，请重试')` + 弹窗回可重试态 |
| 存储空间不足 | — | — | `toast('存储空间不足')` |
| 下载中断 | — | — | 弹窗内"重试"（从头重下） |
| Android 未知来源安装权限被拒 | — | — | catch 系统回调失败 → `toast('请在设置中允许安装')` |

### 关键边界

**① WGT 包 appid 校验**：`plus.runtime.install` 装 WGT 时，若包内 appid 与当前 APP 的 `__UNI__1F1A5A5` 不匹配会报错。**根本预防**——HBuilderX 打 WGT 包时必须用**同一个 appid 的工程**。发布流程（§9）会强调。

**② APK 安装是"引导式"不是"静默式"**：Android 装 APK 必须弹系统安装器（`plus.runtime.install` 装 APK 类型会自动调起系统 PackageInstaller）。APP 不能静默装——这是 Android 系统限制。用户可能在系统安装器页面点取消，APP 的 callback 收到失败，toast 提示即可。

**③ 下载进度卡住 watchdog**：uni-upgrade-center 的下载 task 若网络实际断开但 TCP 未断，会一直卡无进度。`useAppUpdate` 内部加超时 watchdog——60 秒无进度变化 → 主动 abort + 标记失败 + 弹窗显示"重试"。

**④ 强制更新 + 下载失败死循环兜底**：`isForce=true` 时用户没法关弹窗，若下载一直失败会被困住。`retryCount >= 3` 后弹窗底部临时显示"跳过本次（仅本次）"小字链接，让用户能进 APP（下次启动再弹）。`retryCount` 不持久化，重启 APP 归零。

## 9. 发布流程（需求方手动操作）

### 一次性配置

1. **DCloud 账号 + uniCloud 空间**：登录 HBuilderX → 创建 uniCloud 空间（关联阿里云/腾讯云）。
2. **部署 uni-upgrade-center**：uniCloud 控制台导入 `uni-upgrade-center` 模板（云函数 + 云数据库），一键上传。
3. **manifest.json 配置**：按 uni-upgrade-center 文档在 `app-plus` 加升级中心相关模块配置（具体字段 plan 阶段查证）。

### 每次发版

**WGT 热更新发版**（前端代码改动，原生未变）：

1. HBuilderX 云打包，勾选**"生成 WGT 资源包"**（关键步骤，不勾没法热更新）。
2. 打包时**必须用同一 appid `__UNI__1F1A5A5` 的工程**（否则安装时 appid 校验失败）。
3. uniCloud 后台上传 WGT 文件 + 填版本记录：
   - 版本号（如 `0.2.0`，需 > 当前 `versionName`）
   - `storeType = WGT`
   - 下载 URL（上传后的 WGT 文件地址）
   - 更新日志（多行文本）
   - `isForce`（默认不勾）
4. 旧版 APP 启动 → 自动检查 → 弹窗 → 下载安装重启 → 新版本生效。

**APK 整包发版**（原生模块变更）：

1. HBuilderX 云打包 APK。
2. uniCloud 后台填版本记录：
   - `storeType = APK`
   - 下载 URL（APK 文件地址）
   - 其余同上
3. 旧版 APP 启动 → 弹窗 → 下载 → 调起系统安装器 → 用户安装。

## 10. 已知限制

| 限制 | 影响 | 缓解 |
|------|------|------|
| 子包页面（`pages-sub/player` 等）不经过 tabbar 布局 | 从深链直接进子包页时，启动检查弹窗弹不出 | 冷启动一般进首页；检查失败静默；下次进 tab 页（首页/我的）会补弹（节流允许） |
| 下载无断点续传 | 大 APK 包下载中断要从头重下 | 接受；WGT 包通常 < 5MB 影响小 |
| 无文件 hash 校验 | 依赖 uni-upgrade-center URL 可靠性 | 接受；`plus.runtime.install` 对损坏包有内置校验会报错 |
| iOS 无更新功能 | iOS 用户收不到更新提示 | 本期留占位文案；后续接 App Store 跳转 |
| 节流基于 localStorage | 用户清缓存会重置节流 | 接受；清缓存后下次启动多弹一次，无害 |

## 11. 诊断日志

所有关键路径加 `console.log`，统一前缀 `[app-update]`，方便真机 console 过滤（与项目里 `[app-pLoader]` / `[cache-reconcile]` 模式一致）：

```
[app-update] check onLaunch: current=0.1.0
[app-update] server returned: { version: '0.2.0', storeType: 'WGT', isForce: false }
[app-update] no update, skip
[app-update] throttled, last prompt 2h ago, skip
[app-update] show modal: v0.2.0 (WGT, force=false)
[app-update] download: 45%
[app-update] download complete: /path/to/update.wgt
[app-update] install WGT success, restarting
[app-update] error: <message>
```

## 12. 验收清单

开发完真机照跑。

### A. 基础功能

- A1. 启动（无新版本）→ 不弹窗，console `[app-update] no update, skip`
- A2. 启动（有 WGT 新版本）→ 弹窗显示新版本号 + 更新日志
- A3. 启动（有 APK 新版本）→ 弹窗显示
- A4. 「我的」页点版本号 row → loading → 弹窗 / `toast('已是最新版本')`

### B. 下载安装

- B1. WGT 更新 → 进度条 0-100% → 自动重启 → 新版本生效（验证：新功能可见 / 版本号变化）
- B2. APK 更新 → 下载完弹系统安装器 → 装完新版本生效
- B3. 下载中断网 → 弹窗显示"重试" → 重试能从头下
- B4. 下载卡住 60 秒无进度 → watchdog 触发 → 标记失败 → 显示"重试"

### C. 节流 & 强制

- C1. 可选更新弹过后 1h 再启动 → 不弹（节流生效）
- C2. 可选更新弹过后 25h 再启动 → 重新弹
- C3. 强制更新版本 → 弹窗无"暂不更新"按钮；按返回键退出 APP 后重进，仍弹强制更新弹窗
- C4. 强制更新下载失败 3 次 → 出现"跳过本次（仅本次）"链接

### D. 错误兜底

- D1. 断网启动 → 不弹窗，APP 正常用（不阻塞），console `[app-update] error: ...`
- D2. 断网点手动检查 → `toast('检查失败，请检查网络')`
- D3. H5 环境 → 「我的」页只读版本号（无 refresh icon），APP 不报错

### E. 发布流程（需求方手动跑一次完整闭环）

- E1. HBuilderX 打 WGT 包（同 appid `__UNI__1F1A5A5` 工程）
- E2. uniCloud 后台上传 WGT + 填版本信息（版本号 / `storeType=WGT` / 更新日志 / `isForce`）
- E3. 旧版 APP 启动 → 收到新版本 → 完整走一遍下载安装 → 新版本生效

## 13. type-check 收尾

按需求方偏好，实现期间**不做** `pnpm type-check`（噪音大）。功能跑通后收尾时跑一次 `pnpm type-check` + `pnpm lint:fix`。

## 14. 实现顺序建议（供 plan 阶段参考）

1. `types.ts` → `utils/upgrade-center/index.ts`（纯逻辑，可先 mock 云函数返回验证下载安装链路）
2. `composables/useAppUpdate.ts`（接 wrapper，实现状态 + 节流 + watchdog）
3. `components/AppUpdateModal.vue`（UI，静态 props 先跑通样式）
4. `App.vue` + `tabbar.vue` + `pages/my/index.vue`（接线）
5. 真机验收 A 组 → B 组 → C 组 → D 组
6. 需求方跑 E 组（发布流程闭环）
