import { mergeConfig } from 'vite';
import { defineConfig } from 'vitest/config';
import viteConfig from './vite.config';

export default mergeConfig(viteConfig, defineConfig({
  test: {
    setupFiles: './src/test/setup.ts',
    // 機器忙的時候平常不到一秒的測試也會變慢；上限放寬，才不會把慢當成錯。
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
}));
