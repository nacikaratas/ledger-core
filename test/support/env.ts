import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Kysely } from 'kysely';
import { INestApplication } from '@nestjs/common';
import 'reflect-metadata';
import { createApp } from '../../src/create-app';
import { AppConfig, loadConfig } from '../../src/config';
import { createDatabase } from '../../src/infrastructure/db/database';
import { migrateUp } from '../../src/infrastructure/db/migrate';
import { Database } from '../../src/infrastructure/db/schema';
import { RateProvider } from '../../src/application/ports';

export interface TestEnv {
  container: StartedPostgreSqlContainer;
  db: Kysely<Database>;
  config: AppConfig;
  app: INestApplication;
  stop(): Promise<void>;
}

/** Real PostgreSQL 16 in Docker, migrated with the project's own SQL migrations. */
export async function startTestEnv(
  overrides: Record<string, string> = {},
  rateProvider?: RateProvider,
): Promise<TestEnv> {
  const container = await new PostgreSqlContainer('postgres:16-alpine').start();
  const url = container.getConnectionUri();
  await migrateUp(url);
  const config = loadConfig({ DATABASE_URL: url, BASE_CURRENCY: 'TRY', ...overrides });
  const db = createDatabase(url, config.DB_POOL_SIZE);
  const app = await createApp({ config, db, rateProvider, logger: false });
  await app.init();
  return {
    container,
    db,
    config,
    app,
    async stop() {
      await app.close();
      await db.destroy();
      await container.stop();
    },
  };
}
