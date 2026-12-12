import { Worker } from 'bullmq';
import pino from 'pino';
import { sweep } from '../shared/flow';
import { redisConnection, WebhookJobData } from '../shared/queue';
import { WebhookRuntime } from '../shared/runtime';
import { processWebhookJob } from './process-webhook';

export interface WebhookWorkerContext {
  worker: Worker<WebhookJobData>;
  close(): Promise<void>;
}

export function createWebhookWorker(
  runtime: WebhookRuntime,
  logger: pino.Logger = pino({ level: 'info' }),
): WebhookWorkerContext {
  const worker = new Worker<WebhookJobData>(
    runtime.config.queueName,
    (job) => processWebhookJob(runtime, job, logger),
    {
      connection: redisConnection(runtime.config.redisUrl),
      concurrency: 4,
    },
  );

  // Inbox Sweeper: the API may have persisted the row but failed to enqueue it.
  // 0 disables the timer (tests drive /sweeper/tick instead).
  let sweepTimer: NodeJS.Timeout | undefined;
  if (runtime.config.sweepIntervalMs > 0) {
    sweepTimer = setInterval(() => {
      void sweep(runtime, undefined, 5000)
        .then((result) => {
          if (result.replayed > 0) {
            logger.info({ msg: 'inbox sweep replayed', ...result });
          }
        })
        .catch((err) => logger.error({ msg: 'inbox sweep failed', err: String(err) }));
    }, runtime.config.sweepIntervalMs);
  }

  return {
    worker,
    async close() {
      if (sweepTimer) clearInterval(sweepTimer);
      await worker.close();
    },
  };
}
