import { defineConfig, mergeConfig } from 'vitest/config'
import base from '../../vitest.config.ts'

// Needs both the app and server dependencies, unlike the regular PWA suite.
export default mergeConfig(base, defineConfig({
  test: { include: ['tests/integration/**/*.test.ts'] },
}))
