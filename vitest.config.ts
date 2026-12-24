import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node', include: ['tests/engine/**/*.test.ts', 'src/ui/tests/**/*.test.ts'], testTimeout: 60_000,
    maxWorkers: '40%',             // some tests measure time: they need a processor to themselves
  },
})
