import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  test: {
    include: ['src/**/__tests__/**/*.test.ts'],
    environment: 'node',
    globals: false,
    passWithNoTests: true,
    setupFiles: ['./test-setup.ts'],
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  define: {
    // 测试环境默认开启内置源：builtInRules / default-sites 相关用例依赖它
    __INCLUDE_DEFAULT_SOURCES__: 'true',
  },
})
