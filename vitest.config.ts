import { defineConfig } from 'vitest/config'

const integration = process.env.ECAMP_INTEGRATION === '1'

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // integration tests need a running eCamp instance; opt in with ECAMP_INTEGRATION=1
    exclude: integration ? [] : ['test/integration/**', 'node_modules/**'],
    // a restarting local API makes the live tests retry for a while
    testTimeout: integration ? 180_000 : 5_000,
    hookTimeout: integration ? 180_000 : 10_000,
  },
})
