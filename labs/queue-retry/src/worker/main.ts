import pino from 'pino';
import { getConfig } from '../shared/config';
import { createSqsWorker } from '../sqs/sqs-worker';
import { createOrderWorker } from './worker';

async function bootstrap() {
  const config = getConfig();
  const logger = pino({ level: 'info' });

  const ctx =
    config.queueDriver === 'sqs'
      ? await createSqsWorker({
          databaseUrl: config.databaseUrl,
          redisUrl: config.redisUrl,
          sqsEndpoint: config.sqsEndpoint!,
          sqsRegion: config.sqsRegion,
          queueName: config.sqsQueueName,
          dlqName: config.sqsDlqName,
          visibilityTimeoutSeconds: config.sqsVisibilityTimeoutSeconds,
          maxReceiveCount: config.sqsMaxReceiveCount,
          logger,
        })
      : createOrderWorker(config.databaseUrl, config.redisUrl, logger);

  async function shutdown(signal: string) {
    logger.info({ msg: 'worker shutting down', signal, driver: config.queueDriver });
    await ctx.close();
    process.exit(0);
  }

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  logger.info({ msg: 'worker started', driver: config.queueDriver });
}

void bootstrap();
