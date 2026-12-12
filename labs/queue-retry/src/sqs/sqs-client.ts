import {
  ChangeMessageVisibilityCommand,
  CreateQueueCommand,
  GetQueueAttributesCommand,
  Message,
  ReceiveMessageCommand,
  SQSClient,
  SetQueueAttributesCommand,
} from '@aws-sdk/client-sqs';

export interface SqsQueueConfig {
  queueName: string;
  dlqName: string;
  visibilityTimeoutSeconds: number;
  maxReceiveCount: number;
}

export interface EnsuredSqsQueues {
  queueUrl: string;
  dlqUrl: string;
  dlqArn: string;
}

export function createSqsClient(endpoint: string, region = 'elasticmq'): SQSClient {
  return new SQSClient({
    endpoint,
    region,
    credentials: {
      accessKeyId: 'test',
      secretAccessKey: 'test',
    },
  });
}

export async function ensureSqsQueues(
  client: SQSClient,
  cfg: SqsQueueConfig,
): Promise<EnsuredSqsQueues> {
  const dlqRes = await client.send(new CreateQueueCommand({ QueueName: cfg.dlqName }));
  const dlqUrl = dlqRes.QueueUrl;
  if (!dlqUrl) {
    throw new Error(`Failed to create or resolve DLQ: ${cfg.dlqName}`);
  }

  const attrsRes = await client.send(
    new GetQueueAttributesCommand({
      QueueUrl: dlqUrl,
      AttributeNames: ['QueueArn'],
    }),
  );
  const dlqArn = attrsRes.Attributes?.QueueArn;
  if (!dlqArn) {
    throw new Error(`Missing QueueArn for DLQ: ${dlqUrl}`);
  }

  const redrivePolicy = JSON.stringify({
    deadLetterTargetArn: dlqArn,
    maxReceiveCount: cfg.maxReceiveCount,
  });

  const queueAttrs = {
    VisibilityTimeout: String(cfg.visibilityTimeoutSeconds),
    RedrivePolicy: redrivePolicy,
  };

  const queueRes = await client.send(
    new CreateQueueCommand({
      QueueName: cfg.queueName,
      Attributes: queueAttrs,
    }),
  );
  const queueUrl = queueRes.QueueUrl;
  if (!queueUrl) {
    throw new Error(`Failed to create or resolve queue: ${cfg.queueName}`);
  }

  // Re-apply attributes in case the queue already existed with different settings.
  await client.send(
    new SetQueueAttributesCommand({
      QueueUrl: queueUrl,
      Attributes: queueAttrs,
    }),
  );

  return { queueUrl, dlqUrl, dlqArn };
}

/**
 * Peeks messages in a queue by receiving with a short visibility timeout
 * and immediately resetting VisibilityTimeout to 0 so messages remain visible.
 */
export async function peekSqsMessages(
  client: SQSClient,
  queueUrl: string,
  maxBatches = 5,
): Promise<Message[]> {
  const seen = new Map<string, Message>();

  for (let i = 0; i < maxBatches; i++) {
    const res = await client.send(
      new ReceiveMessageCommand({
        QueueUrl: queueUrl,
        MaxNumberOfMessages: 10,
        WaitTimeSeconds: 0,
        VisibilityTimeout: 2,
        MessageSystemAttributeNames: ['ApproximateReceiveCount'],
      }),
    );
    const batch = res.Messages ?? [];
    if (batch.length === 0) break;

    let added = 0;
    for (const msg of batch) {
      if (msg.MessageId && !seen.has(msg.MessageId)) {
        seen.set(msg.MessageId, msg);
        added += 1;
      }
    }
    if (added === 0) break;
  }

  await Promise.all(
    Array.from(seen.values()).map((msg) =>
      msg.ReceiptHandle
        ? client
            .send(
              new ChangeMessageVisibilityCommand({
                QueueUrl: queueUrl,
                ReceiptHandle: msg.ReceiptHandle,
                VisibilityTimeout: 0,
              }),
            )
            .catch(() => undefined)
        : Promise.resolve(),
    ),
  );

  return Array.from(seen.values());
}
