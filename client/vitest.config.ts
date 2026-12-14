import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    setupFiles: ['src/__tests__/setup.ts'],
    // Persist transforms between runs; the suite otherwise re-transforms
    // ~92s of aggregate worker CPU every invocation on the Windows dev box.
    fsModuleCache: true,
    // client/galleries is a dev-machine junction into _tools/ - its apps
    // carry their own suites (mesh2motion) that don't run in this deps
    // tree, and scanning them fails the client gate on foreign tests.
    exclude: ['**/node_modules/**', '**/galleries/**'],
  },
});
