import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    testTimeout: 15000,
    // 串行跑：本机并发时会静默丢测试文件（45→44→42 且无失败报告），套件本身只有十几秒。
    // 门禁的可靠性比这几秒重要；CI 另有「测试文件数守卫」兜底。
    fileParallelism: false,
  },
})
