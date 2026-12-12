import { HttpException } from '@nestjs/common';
import { WebhookError } from '../shared/errors';

export async function handleWebhookErrors<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof WebhookError) {
      throw new HttpException({ status: 'error', message: err.message }, err.status);
    }
    throw err;
  }
}
