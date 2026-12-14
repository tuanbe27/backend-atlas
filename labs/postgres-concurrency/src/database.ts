import 'reflect-metadata';
import { Injectable, Module, OnModuleDestroy } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool, PoolClient } from 'pg';

export function sqlState(error: unknown): string | undefined {
  if (error && typeof error === 'object' && 'code' in error) return String(error.code);
  return undefined;
}

type Isolation = 'READ COMMITTED' | 'REPEATABLE READ' | 'SERIALIZABLE';

@Injectable()
export class Database implements OnModuleDestroy {
  constructor(readonly pool: Pool) {}

  async session<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      return await fn(client);
    } finally {
      client.release();
    }
  }

  // Retry the whole transaction: never reuse a snapshot or rerun only COMMIT.
  async transaction<T>(
    fn: (client: PoolClient, attempt: number) => Promise<T>,
    isolation: Isolation = 'READ COMMITTED',
    maxRetries = 0,
  ): Promise<{ value: T; retries: number }> {
    for (let attempt = 0; ; attempt++) {
      try {
        const value = await this.session(async client => {
          await client.query('BEGIN ISOLATION LEVEL ' + isolation);
          try {
            const result = await fn(client, attempt);
            await client.query('COMMIT');
            return result;
          } catch (e) {
            await client.query('ROLLBACK');
            throw e;
          }
        });
        return { value, retries: attempt };
      } catch (e) {
        if (sqlState(e) !== '40001' || attempt >= maxRetries) throw e;
      }
    }
  }

  async onModuleDestroy() {
    await this.pool.end();
  }
}

@Module({})
class LabModule {}

export function createLab(connectionString: string) {
  const pool = new Pool({ connectionString, max: 12, statement_timeout: 15_000 });
  return NestFactory.createApplicationContext({
    module: LabModule,
    providers: [{ provide: Pool, useValue: pool }, Database],
  }, { logger: false, abortOnError: false });
}
