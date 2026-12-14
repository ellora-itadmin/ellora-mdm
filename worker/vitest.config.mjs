import path from 'node:path';
import { defineConfig } from 'vitest/config';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';

// Tests run inside the real Workers runtime (workerd) with a local, throw-away D1 database that
// has every migration applied. Nothing here touches the production database.
export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(import.meta.dirname, 'migrations'));
  return {
    plugins: [
      cloudflareTest({
        main: './src/index.js',
        wrangler: { configPath: './wrangler.toml' },
        miniflare: {
          bindings: { JWT_SECRET: 'test-secret-not-used-anywhere-else', TEST_MIGRATIONS: migrations }
        }
      })
    ],
    test: {
      setupFiles: ['./test/apply-migrations.js']
    }
  };
});
