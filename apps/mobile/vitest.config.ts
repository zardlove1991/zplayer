import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  test: {
    include: [
      'src/utils/cache-video/__tests__/**/*.test.ts',
      'src/utils/site-health/__tests__/**/*.test.ts',
      'src/utils/m3u8-ad-strip/__tests__/**/*.test.ts',
    ],
    environment: 'node',
    globals: false,
    passWithNoTests: true,
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
})