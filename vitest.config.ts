import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/pure.ts', 'src/dom.ts', 'src/media.ts', 'src/app.ts'],
      thresholds: {
        'src/pure.ts': {
          lines: 100,
          functions: 100,
          statements: 100,
          branches: 95
        }
      }
    }
  }
});
