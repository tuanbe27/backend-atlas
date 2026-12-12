import {
  DeleteMessageCommand,
  Message,
  ReceiveMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import { Redis } from 'ioredis';
import { Pool } from 'pg';
import pino from 'pino';
import { recordOrderEffectTx } from '../shared/order-store';
import { OrderJobData, parseFailMode } from '../shared/queue';
import { publishTraceEvent } from '../shared/trace';
import { createSqsClient, ensureSqsQueues } from './sqs-client';

const CRASH_ONCE_TTL_SECONDS = 3600;

export interface SqsWorkerOptions {
  databaseUrl: string;
  redisUrl: string;
  sqsEndpoint: string;
  sqsRegion?: string;
  queueName?: string;
  dlqName?: string;
  visibilityTimeoutSeconds?: number;
  maxReceiveCount?: number;
  waitTimeSeconds?: number;
  logger?: pino.Logger;
}

export interface SqsWorkerContext {
  queueUrl: string;
  dlqUrl: string;
  close(): Promise<void>;
}

export async function createSqsWorker(opts: SqsWorkerOptions): Promise<SqsWorkerContext> {
  const logger = opts.logger ?? pino({ level: 'info' });
  const pool = new Pool({ connectionString: opts.databaseUrl });
  const pub = new Redis(opts.redisUrl);
  const sqs: SQSClient = createSqsClient(opts.sqsEndpoint, opts.sqsRegion ?? 'elasticmq');
  const maxReceiveCount = opts.maxReceiveCount ?? 3;
  const visibilityTimeoutSeconds = opts.visibilityTimeoutSeconds ?? 5;
  const waitTimeSeconds = opts.waitTimeSeconds ?? 1;

  const { queueUrl, dlqUrl } = await ensureSqsQueues(sqs, {
    queueName: opts.queueName ?? 'orders',
    dlqName: opts.dlqName ?? 'orders-dlq',
    visibilityTimeoutSeconds,
    maxReceiveCount,
  });

  const publish = (runId: string, event: Parameters<typeof publishTraceEvent>[2]) =>
    publishTraceEvent(pub, runId, event);

  let stopped = false;
  const abortController = new AbortController();

  async function handleMessage(msg: Message): Promise<void> {
    if (!msg.Body || !msg.ReceiptHandle) return;

    let data: OrderJobData;
    try {
      data = JSON.parse(msg.Body) as OrderJobData;
    } catch {
      logger.warn({ msg: 'invalid sqs message body', messageId: msg.MessageId });
      await sqs.send(new DeleteMessageCommand({ QueueUrl: queueUrl, ReceiptHandle: msg.ReceiptHandle }));
      return;
    }

    const startedAt = Date.now();
    const { runId, orderId, correlationId, failMode } = data;
    const receiveCount = Number(msg.Attributes?.ApproximateReceiveCount ?? 1);
    const jobId = msg.MessageId ?? `${runId}:${orderId}`;
    const parsed = parseFailMode(failMode);

    logger.info({
      msg: 'sqs message received',
      type: 'started',
      runId,
      orderId,
      correlationId,
      jobId,
      receiveCount,
      failMode,
    });
    await publish(runId, {
      type: 'started',
      correlationId,
      orderId,
      jobId,
      attempt: receiveCount,
      receiveCount,
    });

    try {
      if (parsed.kind === 'permanent') {
        throw new Error('simulated permanent failure');
      }
      if (parsed.kind === 'transient' && receiveCount <= (parsed.n ?? 0)) {
        throw new Error(`simulated transient failure (receive ${receiveCount} of ${parsed.n})`);
      }

      const { inserted } = await recordOrderEffectTx(pool, {
        runId,
        orderId,
        jobId,
        attempt: receiveCount,
        throwAfterInsert: parsed.kind === 'throw-after-insert',
      });

      const durationMs = Date.now() - startedAt;
      const eventType = inserted ? 'effect_written' : 'effect_duplicate_skipped';
      logger.info({
        msg: inserted ? 'effect written (sqs)' : 'effect duplicate skipped (sqs)',
        type: eventType,
        runId,
        orderId,
        correlationId,
        jobId,
        receiveCount,
        durationMs,
      });
      await publish(runId, {
        type: eventType,
        correlationId,
        orderId,
        jobId,
        attempt: receiveCount,
        receiveCount,
        durationMs,
      });

      if (parsed.kind === 'skip-delete' && receiveCount === 1) {
        logger.info({
          msg: 'skipping DeleteMessage to simulate visibility timeout redelivery',
          type: 'delete_skipped',
          runId,
          orderId,
          jobId,
          receiveCount,
        });
        await publish(runId, {
          type: 'delete_skipped',
          correlationId,
          orderId,
          jobId,
          attempt: receiveCount,
          receiveCount,
        });
        return;
      }

      if (parsed.kind === 'crash-after-write') {
        const crashKey = `crash-once:sqs:${runId}:${orderId}`;
        const alreadyCrashed = await pub.get(crashKey);
        if (alreadyCrashed !== '1') {
          await pub.set(crashKey, '1', 'EX', CRASH_ONCE_TTL_SECONDS);
          logger.info({ msg: 'sqs worker crashing after write', runId, orderId, jobId });
          await publish(runId, {
            type: 'worker_crashed',
            correlationId,
            orderId,
            jobId,
            attempt: receiveCount,
            receiveCount,
          });
          process.exit(1);
        }
      }

      await sqs.send(
        new DeleteMessageCommand({
          QueueUrl: queueUrl,
          ReceiptHandle: msg.ReceiptHandle,
        }),
      );

      logger.info({
        msg: 'sqs message completed',
        type: 'completed',
        runId,
        orderId,
        correlationId,
        jobId,
        receiveCount,
        durationMs,
      });
      await publish(runId, {
        type: 'completed',
        correlationId,
        orderId,
        jobId,
        attempt: receiveCount,
        receiveCount,
        durationMs,
      });
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      const isExhausted = receiveCount >= maxReceiveCount;

      // Do not DeleteMessage on failure: SQS/ElasticMQ will redeliver after
      // visibility timeout expires, or move to DLQ once maxReceiveCount is exceeded.
      await pool.query(
        `UPDATE orders
         SET status = $3, attempts = $4, last_error = $5, updated_at = now()
         WHERE run_id = $1 AND order_id = $2`,
        [runId, orderId, isExhausted ? 'dead' : 'queued', receiveCount, errorMsg],
      );

      await publish(runId, {
        type: isExhausted ? 'dead_lettered' : 'failed',
        correlationId,
        orderId,
        jobId,
        attempt: receiveCount,
        receiveCount,
        error: errorMsg,
      });

      logger.warn({
        msg: isExhausted ? 'sqs message exhausted maxReceiveCount' : 'sqs message failed',
        runId,
        orderId,
        jobId,
        receiveCount,
        maxReceiveCount,
        error: errorMsg,
      });
    }
  }

  async function pollLoop(): Promise<void> {
    while (!stopped) {
      try {
        const res = await sqs.send(
          new ReceiveMessageCommand({
            QueueUrl: queueUrl,
            MaxNumberOfMessages: 5,
            WaitTimeSeconds: waitTimeSeconds,
            MessageSystemAttributeNames: ['ApproximateReceiveCount'],
          }),
          { abortSignal: abortController.signal },
        );

        const messages = res.Messages ?? [];
        if (messages.length > 0) {
          await Promise.all(messages.map((m) => handleMessage(m)));
        }
      } catch (err) {
        if (stopped || (err instanceof Error && err.name === 'AbortError')) {
          break;
        }
        logger.error({ msg: 'sqs poll error', err: String(err) });
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
  }

  const loopPromise = pollLoop();

  return {
    queueUrl,
    dlqUrl,
    async close() {
      stopped = true;
      abortController.abort();
      await loopPromise;
      sqs.destroy();
      pub.disconnect();
      await pool.end();
    },
  };
}
