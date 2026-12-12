import pino from 'pino';
import { getConfig } from '../shared/config';
import { createRuntime } from '../shared/runtime';
import { createWebhookWorker } from './worker';

async function bootstrap() {
  const config = getConfig();
  const logger = pino({ level: 'info' });
  const runtime = createRuntime({ config });

  const ctx = createWebhookWorker(runtime, logger);

  async function shutdown(signal: string) {
    logger.info({ msg: 'worker shutting down', signal });
    await ctx.close();
    await runtime.close();
    process.exit(0);
  }

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  logger.info({ msg: 'webhook worker started', queue: config.queueName });
}

void bootstrap();
