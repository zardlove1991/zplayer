// @ts-check
import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://zardlove1991.github.io',
  base: '/zplayer-release/',
  output: 'static',
  build: {
    assets: '_assets',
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
