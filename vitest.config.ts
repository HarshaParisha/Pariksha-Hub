import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@pariksha/contracts': path.resolve(__dirname, 'packages/contracts/src/index.ts'),
      '@pariksha/clock': path.resolve(__dirname, 'packages/clock/src/index.ts'),
      '@pariksha/tracing': path.resolve(__dirname, 'packages/tracing/src/index.ts'),
      '@pariksha/infra': path.resolve(__dirname, 'packages/infra/src/index.ts'),
    },
  },
});
