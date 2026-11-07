// Playwright 配置：两个 project 分离 Electron 壳与 share H5 页。
// desktop project 无需下载浏览器（_electron.launch 直起 apps/desktop 产物）；share-h5 用 chromium。
// 全局纪律：零真实源——假 CMS/假上游全在 127.0.0.1 或注入桥内。
import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  timeout: 120_000,
  expect: { timeout: 15_000 },
  retries: 2,
  workers: 1,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    trace: 'on-first-retry',
  },
  projects: [
    { name: 'desktop', testMatch: /desktop-.*\.spec\.ts/ },
    {
      name: 'share-h5',
      testMatch: /share-.*\.spec\.ts/,
      use: {
        launchOptions: {
          args: ['--autoplay-policy=no-user-gesture-required'],
        },
      },
    },
  ],
})
