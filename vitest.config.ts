import { defineConfig } from 'vitest/config'

const integration = process.env.ECAMP_INTEGRATION === '1'

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // integration tests need a running eCamp instance; opt in with ECAMP_INTEGRATION=1
    exclude: integration ? [] : ['test/integration/**', 'node_modules/**'],
  },
})
