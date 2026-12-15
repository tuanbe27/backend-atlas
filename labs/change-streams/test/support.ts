import os from 'node:os';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { GenericContainer } from 'testcontainers';
import { ChangeStream, ChangeStreamOptions, Collection, MongoClient } from 'mongodb';
import { openLab, Projection } from '../src/projection';

const logConfig = { Type: 'json-file', Config: { 'max-size': '5m', 'max-file': '2' } };

class Replica extends GenericContainer {
  constructor() {
    super('mongo:7');
    this.withCommand(['mongod', '--replSet', 'rs0', '--bind_ip_all', '--oplogSize', '8',
      '--syncdelay', '1', '--setParameter', 'minSnapshotHistoryWindowInSeconds=1']);
    this.withExposedPorts(27017).withResourcesQuota({ cpu: 1.5, memory: 1 });
    this.hostConfig.PortBindings = { '27017/tcp': [{ HostIp: '127.0.0.1', HostPort: '0' }] };
    this.hostConfig.PidsLimit = 220;
    this.hostConfig.LogConfig = logConfig;
  }
}

class Postgres extends PostgreSqlContainer {
  constructor() {
    super('postgres:16-alpine');
    this.withPassword(randomBytes(20).toString('hex')).withResourcesQuota({ cpu: 1, memory: 0.5 });
    this.hostConfig.PidsLimit = 150;
    this.hostConfig.LogConfig = logConfig;
  }
}

export type Item = { _id: string; version: number; delta?: number; padding?: string };
export type Items = Collection<Item>;

export async function start() {
  const cleanup: Array<() => Promise<unknown>> = [];
  const close = async () => {
    const errors: unknown[] = [];
    for (const stop of cleanup.reverse()) {
      try { await stop(); } catch (e) { errors.push(e); }
    }
    if (errors.length) throw new AggregateError(errors, 'Lab teardown failed');
  };
  try {
    const replica = await new Replica().start();
    cleanup.push(() => replica.stop());
    const init = await replica.exec(['mongosh', '--quiet', '--eval',
      'rs.initiate({_id:"rs0",members:[{_id:0,host:"localhost:27017"}]})']);
    if (init.exitCode) throw new Error('Replica set initialization failed: ' + init.output);
    const url = 'mongodb://127.0.0.1:' + replica.getMappedPort(27017) +
      '/lab14?replicaSet=rs0&directConnection=true&w=majority';
    // The Jest CommonJS VM cannot dynamically import the driver's OS adapter.
    const mongo = await MongoClient.connect(url, { runtimeAdapters: { os }, serverSelectionTimeoutMS: 30000 });
    cleanup.push(() => mongo.close());
    const db = mongo.db();
    const deadline = Date.now() + 30000;
    while (!(await db.admin().command({ hello: 1 })).isWritablePrimary) {
      if (Date.now() >= deadline) throw new Error('No elected primary');
      await pause(100);
    }
    const postgres = await new Postgres().start();
    cleanup.push(() => postgres.stop());
    const pg = postgres.getConnectionUri();
    const app = await openLab(pg);
    cleanup.push(() => app.close());
    const projection = app.get(Projection);
    await projection.pool.query(readFileSync('migrations/001_projection.sql', 'utf8'));
    const server = (await db.admin().command({ buildInfo: 1 })).version;
    const sql = (await projection.pool.query('SHOW server_version')).rows[0].server_version;
    console.log({ server, sql });
    if (!server.startsWith('7.') || !sql.startsWith('16.')) throw new Error('Unexpected server version');
    return { db, pg, url, mongo, projection, close, server, sql };
  } catch (error) {
    await close();
    throw error;
  }
}

export function watch(items: Items, options: ChangeStreamOptions = {}, pipeline: object[] = []) {
  return items.watch(pipeline, { maxAwaitTimeMS: 200, ...options });
}

// watch() is lazy: wait for an empty initial batch before writing the first event.
export async function ready(items: Items) {
  const stream = watch(items);
  if (await stream.tryNext()) throw new Error('Expected an empty new stream');
  return stream;
}

export async function consume<T>(stream: ChangeStream<Item>, read: (stream: ChangeStream<Item>) => Promise<T>) {
  try { return await read(stream); } finally { await stream.close(); }
}
