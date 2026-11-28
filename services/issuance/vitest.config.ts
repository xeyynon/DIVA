import { defineConfig } from 'vitest/config';

// The integration test files share one database and Redis index, so they run one after another.
export default defineConfig({ test: { fileParallelism: false, testTimeout: 30_000, hookTimeout: 30_000 } });
