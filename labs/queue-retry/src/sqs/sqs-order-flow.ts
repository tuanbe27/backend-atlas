import { randomUUID } from 'node:crypto';
import {
  ChangeMessageVisibilityCommand,
  DeleteMessageCommand,
  ReceiveMessageCommand,
  SQSClient,
  SendMessageCommand,
} from '@aws-sdk/client-sqs';
import { Pool } from 'pg';
import { CreateOrderInput, RedriveInput } from '../shared/order-flow';
import {
  CreateOrderOptions,
  CreateRunOptions,
  createRunInDb,
  getRunFromDb,
  upsertOrderInDb,
} from '../shared/order-store';
import { OrderJobData } from '../shared/queue';
import { TraceEvent } from '../shared/trace';
import { peekSqsMessages } from './sqs-client';

export interface SqsOrderFlowDeps {
  pool: Pool;
  sqs: SQSClient;
  queueUrl: string;
  dlqUrl: string;
  publish: (runId: string, event: Omit<TraceEvent, 'ts' | 'runId'>) => Promise<void>;
  runTtlHours: number;
  log: (obj: object) => void;
}

function parseSqsBody(body: string | undefined): OrderJobData | null {
  if (!body) return null;
  try {
    return JSON.parse(body) as OrderJobData;
  } catch {
    return null;
  }
}

export function createSqsOrderFlow(deps: SqsOrderFlowDeps) {
  return {
    async createRun(options: CreateRunOptions = {}) {
      return createRunInDb(deps.pool, deps.runTtlHours, options);
    },

    async createOrder(runId: string, input: CreateOrderInput, options: CreateOrderOptions = {}) {
      const correlationId = randomUUID();
      const orderId = input.orderId;
      const failMode = input.failMode ?? 'none';

      await upsertOrderInDb(deps.pool, runId, orderId, options);

      const payload: OrderJobData = { runId, orderId, correlationId, failMode };
      const sent = await deps.sqs.send(
        new SendMessageCommand({
          QueueUrl: deps.queueUrl,
          MessageBody: JSON.stringify(payload),
        }),
      );
      const jobId = sent.MessageId ?? randomUUID();

      await deps.publish(runId, { type: 'enqueued', correlationId, orderId, jobId });
      deps.log({
        msg: 'order enqueued (sqs)',
        type: 'enqueued',
        runId,
        orderId,
        correlationId,
        jobId,
      });

      return { jobId, correlationId };
    },

    async getRun(runId: string) {
      return getRunFromDb(deps.pool, runId);
    },

    async getDlq(runId: string) {
      const messages = await peekSqsMessages(deps.sqs, deps.dlqUrl);
      const jobs = messages
        .map((msg) => ({ msg, data: parseSqsBody(msg.Body) }))
        .filter((item): item is { msg: typeof item.msg; data: OrderJobData } =>
          Boolean(item.data && item.data.runId === runId),
        );

      return {
        runId,
        jobs: jobs.map(({ msg, data }) => ({
          jobId: msg.MessageId,
          orderId: data.orderId,
          correlationId: data.correlationId,
          failMode: data.failMode,
          error: data.error,
          receiveCount: Number(msg.Attributes?.ApproximateReceiveCount ?? 1),
        })),
      };
    },

    async redrive(runId: string, input: RedriveInput = {}) {
      const redriven: string[] = [];
      const seenIds = new Set<string>();

      for (let batchIdx = 0; batchIdx < 5; batchIdx++) {
        const res = await deps.sqs.send(
          new ReceiveMessageCommand({
            QueueUrl: deps.dlqUrl,
            MaxNumberOfMessages: 10,
            WaitTimeSeconds: 0,
            VisibilityTimeout: 5,
            MessageSystemAttributeNames: ['ApproximateReceiveCount'],
          }),
        );
        const batch = res.Messages ?? [];
        if (batch.length === 0) break;

        let newInBatch = 0;
        for (const msg of batch) {
          if (msg.MessageId) {
            if (seenIds.has(msg.MessageId)) continue;
            seenIds.add(msg.MessageId);
            newInBatch += 1;
          }

          const data = parseSqsBody(msg.Body);
          const matches =
            data && data.runId === runId && (!input.orderId || data.orderId === input.orderId);

          if (!matches) {
            if (msg.ReceiptHandle) {
              await deps.sqs
                .send(
                  new ChangeMessageVisibilityCommand({
                    QueueUrl: deps.dlqUrl,
                    ReceiptHandle: msg.ReceiptHandle,
                    VisibilityTimeout: 0,
                  }),
                )
                .catch(() => undefined);
            }
            continue;
          }

          const orderId = data.orderId;
          const correlationId = randomUUID();
          const failMode = input.failMode ?? 'none';

          await deps.pool.query(
            `UPDATE orders
             SET status = 'queued', attempts = 0, last_error = NULL, updated_at = now()
             WHERE run_id = $1 AND order_id = $2 AND status = 'dead'`,
            [runId, orderId],
          );

          const sent = await deps.sqs.send(
            new SendMessageCommand({
              QueueUrl: deps.queueUrl,
              MessageBody: JSON.stringify({ runId, orderId, correlationId, failMode }),
            }),
          );
          const jobId = sent.MessageId ?? randomUUID();

          await deps.publish(runId, {
            type: 'redriven',
            correlationId,
            orderId,
            jobId,
          });

          if (msg.ReceiptHandle) {
            await deps.sqs.send(
              new DeleteMessageCommand({
                QueueUrl: deps.dlqUrl,
                ReceiptHandle: msg.ReceiptHandle,
              }),
            );
          }

          redriven.push(orderId);
        }

        if (newInBatch === 0) break;
      }

      return { redriven };
    },
  };
}
