import type { CapacitorConfig } from '@capacitor/cli'

/**
 * zPlayer TV Capacitor 配置。
 * - webDir dist：vite build 产物（pnpm build:tv 后 npx cap sync android）
 * - androidScheme https：Capacitor 内置 server 的 scheme（默认值，显式声明）
 * - live-reload 联调：取消下方 server 注释并指向 PC 的 dev server（同网段 IP 或 adb reverse tcp:2001）
 */
const config: CapacitorConfig = {
  appId: 'com.zplayer.tv',
  appName: 'ZPlayer TV',
  webDir: 'dist',
  android: {
    // WebView 调试（chrome://inspect）。发布构建前设 TV_RELEASE=1 再 cap sync 关闭
    webContentsDebuggingEnabled: process.env.TV_RELEASE !== '1',
  },
  // dev live-reload（模拟器/真机加载 PC dev server，热更新）：
  // server: {
  //   url: 'http://192.168.x.x:2001',
  //   cleartext: true,
  //   androidScheme: 'http',
  // },
}

export default config
