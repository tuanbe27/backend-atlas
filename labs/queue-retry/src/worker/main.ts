import pino from 'pino';
import { getConfig } from '../shared/config';
import { createOrderWorker } from './worker';

const config = getConfig();
const logger = pino({ level: 'info' });
const ctx = createOrderWorker(config.databaseUrl, config.redisUrl);

async function shutdown(signal: string) {
  logger.info({ msg: 'worker shutting down', signal });
  await ctx.close();
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

logger.info({ msg: 'worker started' });
