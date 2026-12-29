import { defineConfig } from 'vitest/config'

// The API is a separate Node package. Do not inherit the frontend jsdom setup.
export default defineConfig({
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
})
