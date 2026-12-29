import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'jsdom',
    // Tests name a host where they need one.
    env: { VITE_FORGE_RPC_URL: 'off' },
    setupFiles: ['./vitest.setup.ts'],
  },
});
