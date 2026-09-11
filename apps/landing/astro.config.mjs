// @ts-check
import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://zardlove1991.github.io',
  base: '/zplayer-release/',
  output: 'static',
  build: {
    assets: '_assets',
  },
  // 关闭开发模式底部的 Astro 调试浮条，对落地页无用
  devToolbar: {
    enabled: false,
  },
  i18n: {
    defaultLocale: 'zh',
    locales: ['zh', 'en'],
    routing: {
      prefixDefaultLocale: false,
    },
  },
  server: {
    port: 4321,
    host: '127.0.0.1',
  },
  /*
   * 粒子引擎已抽到 packages/shared/src/particle（@zplayer/shared/particle），
   * 它在本 app 的 root 之外。dev server 默认的 fs 限制会拦掉 root 之外的源码请求，
   * 必须显式放行仓库根 —— 与 apps/desktop/vite.config.js 里 app-core 的处理同理。
   * 生产构建不走这条限制，只有 dev 需要。
   */
  vite: {
    server: {
      fs: {
        allow: ['.', '../..'],
      },
    },
  },
});
