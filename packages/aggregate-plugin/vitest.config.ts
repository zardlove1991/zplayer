import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'
import { dirname } from 'node:path'

const root = dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  root,
  test: {
    include: ['src/**/__tests__/**/*.test.ts'],
    environment: 'node',
    globals: false,
    passWithNoTests: true,
    setupFiles: ['./test-setup.ts'],
  },
  define: {
    // 空壳模式：内置源全部由聚合插件提供（applyAggregatePlugin 测试需要）
    __INCLUDE_DEFAULT_SOURCES__: 'false',
  },
})