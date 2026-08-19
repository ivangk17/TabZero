import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Sin alias '@': las suites de caracterización importan por ruta relativa.
  test: {
    // Environment `node` is enough: the characterization suites exercise pure
    // functions (URL parsing, string matching). No DOM, no chrome.* APIs.
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
