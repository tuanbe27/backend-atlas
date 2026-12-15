import 'reflect-metadata';
import { Injectable, Module, OnModuleDestroy } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool, PoolClient } from 'pg';
import { BSON, ResumeToken } from 'mongodb';

export function encode(token: ResumeToken): string {
  return BSON.EJSON.stringify(token, { relaxed: false });
}

export type Mode = 'first' | 'atomic' | 'last' | 'dedupe';

@Injectable()
export class Projection implements OnModuleDestroy {
  constructor(readonly pool: Pool) {}

  async destroyableTransaction(work: (client: PoolClient) => Promise<void>) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await work(client);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async checkpoint(stream: string, token: ResumeToken, client: Pool | PoolClient = this.pool) {
    await client.query(`
      INSERT INTO checkpoints VALUES ($1, $2)
      ON CONFLICT (stream) DO UPDATE SET token = EXCLUDED.token`, [stream, encode(token)]);
  }

  async state(stream: string) {
    const { rows } = await this.pool.query(`
      SELECT token, COALESCE(amount, 0) AS amount,
        (SELECT count(*)::int FROM applied_tokens WHERE stream=$1) AS receipts
      FROM checkpoints LEFT JOIN totals USING (stream) WHERE stream=$1`, [stream]);
    if (!rows[0]) throw new Error('Missing checkpoint');
    return { ...rows[0], token: BSON.EJSON.parse(rows[0].token, { relaxed: false }) };
  }

  async apply(stream: string, token: ResumeToken, delta: number, mode: Mode,
              afterFirstWrite?: () => never) {
    const increment = async (client: Pool | PoolClient) => {
      await client.query(`
        INSERT INTO totals VALUES ($1, $2)
        ON CONFLICT (stream) DO UPDATE SET amount = totals.amount + EXCLUDED.amount`, [stream, delta]);
    };
    if (mode === 'first') {
      await this.checkpoint(stream, token);
      afterFirstWrite?.();
      await increment(this.pool);
    } else if (mode === 'atomic') {
      await this.destroyableTransaction(async tx => {
        await this.checkpoint(stream, token, tx);
        afterFirstWrite?.();
        await increment(tx);
      });
    } else {
      if (mode === 'dedupe') {
        await this.destroyableTransaction(async tx => {
          const receipt = await tx.query(
            'INSERT INTO applied_tokens VALUES ($1,$2) ON CONFLICT DO NOTHING', [stream, encode(token)]);
          if (receipt.rowCount) await increment(tx);
        });
      } else {
        await increment(this.pool);
      }
      afterFirstWrite?.();
      await this.checkpoint(stream, token);
    }
  }

  async upsert(stream: string, rows: Array<{ _id: string; version: number }>,
               client: Pool | PoolClient = this.pool) {
    for (const row of rows) {
      await client.query(`
        INSERT INTO projected VALUES ($1, $2, $3)
        ON CONFLICT (stream, id) DO UPDATE SET version = EXCLUDED.version
        WHERE projected.version < EXCLUDED.version`, [stream, row._id, row.version]);
    }
  }

  async versions(stream: string) {
    const { rows } = await this.pool.query(
      'SELECT id,version FROM projected WHERE stream=$1 ORDER BY id', [stream]);
    return rows;
  }

  async onModuleDestroy() { await this.pool.end(); }
}

@Module({})
class Lab {}

export function openLab(connectionString: string) {
  const pool = new Pool({ connectionString, max: 4, statement_timeout: 10000 });
  return NestFactory.createApplicationContext({
    module: Lab,
    providers: [{ provide: Pool, useValue: pool }, Projection],
  }, { logger: false, abortOnError: false });
}
