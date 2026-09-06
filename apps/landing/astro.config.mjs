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
});
