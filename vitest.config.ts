import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Node 环境：被测代码大量用 node:crypto、jsdom，不需要浏览器 DOM
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/setup.ts'],
    // eval/ 有独立 package.json，不参与主项目测试收集
    exclude: ['node_modules', 'eval/node_modules', '.next'],
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
});
