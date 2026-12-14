import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';

// Builds the schema in the local test database before the tests run.
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
