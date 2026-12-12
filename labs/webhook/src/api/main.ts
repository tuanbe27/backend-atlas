import 'reflect-metadata';
import { getConfig } from '../shared/config';
import { runMigrations } from '../shared/migrate';
import { createRuntime } from '../shared/runtime';
import { createWebhookApp } from './app.module';

async function bootstrap() {
  const config = getConfig();
  await runMigrations(config.databaseUrl);

  const runtime = createRuntime({ config });
  const app = await createWebhookApp(runtime);
  await app.listen(config.port, '0.0.0.0');

  const shutdown = async (signal: string) => {
    void signal;
    await app.close();
    await runtime.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

void bootstrap();
