import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { NestFactory } from '@nestjs/core';
import { Module } from '@nestjs/common';
import { GenericContainer, Network, StartedTestContainer, StartedNetwork, Wait } from 'testcontainers';
import { Pool } from 'pg';
import { Router, waitUntil } from '../src/router';

class Pg16 extends GenericContainer {
  constructor(network: StartedNetwork, password: string) {
    super('postgres:16-alpine');
    this.withNetwork(network).withExposedPorts(5432)
      .withEnvironment({ POSTGRES_PASSWORD: password, PGPASSWORD: password })
      .withResourcesQuota({ cpu: 1, memory: 0.75 })
      .withHealthCheck({ test: ['CMD', 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'],
        interval: 1000, timeout: 3000, retries: 75 })
      .withWaitStrategy(Wait.forHealthCheck()).withStartupTimeout(90000);
    this.hostConfig.PortBindings = { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '0' }] };
    this.hostConfig.PidsLimit = 150;
    this.hostConfig.LogConfig = { Type: 'json-file', Config: { 'max-size': '5m', 'max-file': '2' } };
  }
}

export async function start() {
  const stops: Array<() => Promise<unknown>> = [];
  async function close() {
    const errors: unknown[] = [];
    for (const stop of stops.reverse()) {
      try { await stop(); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, 'cluster teardown');
  }
  const password = randomBytes(24).toString('hex');
  function pool(container: StartedTestContainer) {
    const db = new Pool({ user: 'postgres', password, host: '127.0.0.1', port: container.getMappedPort(5432),
      connectionTimeoutMillis: 5000, query_timeout: 45000, max: 5 });
    stops.push(() => db.end());
    return db;
  }
  try {
    const network = await new Network().start();
    stops.push(() => network.stop());
    const primary = await new Pg16(network, password).withNetworkAliases('writer')
      .withCommand(['postgres', '-c', 'wal_level=replica', '-c', 'synchronous_standby_names=standby',
        '-c', 'synchronous_commit=local']).start();
    stops.push(() => primary.stop());
    const p = pool(primary);
    const hba = await primary.exec(['sh', '-ec',
      'echo "host replication postgres all scram-sha-256" >> "$PGDATA/pg_hba.conf"']);
    if (hba.exitCode) throw new Error('Cannot set replication rule');
    await p.query('SELECT pg_reload_conf()');
    await p.query(readFileSync('migrations/001_lab.sql', 'utf8'));

    // Fresh private directory owned by postgres. Credentials are per run, inherited via env.
    const replica = await new Pg16(network, password).withUser('postgres')
      .withCommand(['sh', '-ec', [
        'pg_basebackup -h writer -U postgres -D /tmp/standby -c fast -X stream -w',
        'touch /tmp/standby/standby.signal',
        'exec postgres -D /tmp/standby -c "primary_conninfo=host=writer user=postgres application_name=standby" -c hot_standby=on',
      ].join('\n')]).start();
    stops.push(() => replica.stop());
    const s = pool(replica);
    const sync = await waitUntil(async () => (await p.query(
      "SELECT 1 FROM pg_stat_replication WHERE application_name='standby' AND state='streaming' AND sync_state='sync'"
    )).rowCount === 1, 30000);
    if (!sync || !(await s.query('SELECT pg_is_in_recovery() AS standby')).rows[0].standby) {
      throw new Error('No synchronous streaming standby');
    }
    console.log('PG cluster', (await p.query('SHOW server_version')).rows[0], 'streaming/sync');
    @Module({ providers: [{ provide: Router, useFactory: () => new Router(p, s) }] })
    class Lab {}
    const app = await NestFactory.createApplicationContext(Lab, { logger: false });
    stops.push(() => app.close());
    return { p, s, router: app.get(Router), close };
  } catch (error) {
    await close();
    throw error;
  }
}
