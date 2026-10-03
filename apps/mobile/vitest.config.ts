import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  server: {
    host: '127.0.0.1',
  },
  test: {
    include: [
      'src/utils/cache-video/__tests__/**/*.test.ts',
      'src/utils/site-health/__tests__/**/*.test.ts',
      'src/utils/live-health/__tests__/**/*.test.ts',
      'src/api/__tests__/**/*.test.ts',
    ],
    setupFiles: ['./test-setup.ts'],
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
