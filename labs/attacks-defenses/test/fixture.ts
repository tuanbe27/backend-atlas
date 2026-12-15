import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os, { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { GenericContainer, Wait } from 'testcontainers';
import { MongoClient } from 'mongodb';
import { Pool } from 'pg';
import { createApp, Settings } from '../src/app';
import { digest, Identity, Login } from '../src/session';

const temporary = () => randomBytes(24).toString('hex');
const logs = { Type: 'json-file', Config: { 'max-size': '5m', 'max-file': '2' } };

class Catalog extends PostgreSqlContainer {
  constructor() {
    super('postgres:16-alpine');
    this.withPassword(temporary()).withResourcesQuota({ cpu: 1, memory: 0.5 });
    this.hostConfig.PidsLimit = 150;
    this.hostConfig.LogConfig = logs;
  }
}

class Directory extends GenericContainer {
  constructor(password: string) {
    super('mongo:7');
    this.withExposedPorts(27017)
      .withEnvironment({ MONGO_INITDB_ROOT_USERNAME: 'bootstrap', MONGO_INITDB_ROOT_PASSWORD: password })
      .withWaitStrategy(Wait.forLogMessage('MongoDB init process complete; ready for start up.'))
      .withResourcesQuota({ cpu: 1, memory: 1 });
    this.hostConfig.PidsLimit = 256;
    this.hostConfig.LogConfig = logs;
  }
}

async function identity(account: string, password: string): Promise<Identity> {
  const salt = temporary();
  return { account, salt, digest: (await digest(password, salt)).toString('hex') };
}

export async function fixture() {
  const cleanup: (() => Promise<unknown>)[] = [];
  async function close() {
    const errors: unknown[] = [];
    for (const stop of cleanup.reverse()) {
      try { await stop(); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, 'Lab 12 teardown failed');
  }
  try {
    const pg = await new Catalog().start();
    cleanup.push(() => pg.stop());
    const admin = new Pool({ connectionString: pg.getConnectionUri() });
    const readerPassword = temporary();
    try {
      await admin.query(await readFile('migrations/001_catalog.sql', 'utf8'));
      await admin.query(`INSERT INTO products VALUES
        (1, 'Citrus', 'food', 8), (2, 'Berry', 'food', 5), (3, 'Apron', 'other', 4);
        CREATE ROLE lab_reader LOGIN;
        GRANT SELECT ON products TO lab_reader;`);
      const { rows } = await admin.query("SELECT format('ALTER ROLE lab_reader PASSWORD %L', $1::text) AS ddl", [readerPassword]);
      await admin.query(rows[0].ddl);
    } finally { await admin.end(); }
    const db = new Pool({
      host: pg.getHost(), port: pg.getPort(), database: pg.getDatabase(), user: 'lab_reader',
      password: readerPassword, max: 1, connectionTimeoutMillis: 5_000,
    });
    cleanup.push(() => db.end());

    const initial = temporary();
    const directory = await new Directory(initial).start();
    cleanup.push(() => directory.stop());
    const url = `mongodb://${directory.getHost()}:${directory.getMappedPort(27017)}/lab12`;
    // Jest's CommonJS VM cannot run the driver's dynamic import of os. Supply the real Node module.
    const runtimeAdapters = { os };
    const bootstrap = new MongoClient(url, {
      runtimeAdapters, authSource: 'admin', auth: { username: 'bootstrap', password: initial }, directConnection: true,
    });
    const credentials = { account: 'reader', password: temporary() };
    const password = temporary();
    try {
      await bootstrap.connect();
      const mongo = bootstrap.db();
      await mongo.collection<Identity>('identities').insertOne(await identity(credentials.account, credentials.password));
      await mongo.command({ createUser: 'read_only', pwd: password, roles: [{ role: 'read', db: 'lab12' }] });
    } finally { await bootstrap.close(); }
    const mongo = new MongoClient(url, {
      runtimeAdapters, authSource: 'lab12', auth: { username: 'read_only', password }, directConnection: true,
    });
    cleanup.push(() => mongo.close());
    await mongo.connect();
    const users = mongo.db().collection<Identity>('identities');
    const login = new Login(users, await identity('placeholder', temporary()));

    const root = await mkdtemp(join(tmpdir(), 'atlas-lab12-'));
    cleanup.push(() => rm(root, { recursive: true, force: true }));
    const downloads = join(root, 'downloads');
    const uploads = join(root, 'uploads');
    await mkdir(downloads);
    await mkdir(uploads);
    await writeFile(join(downloads, 'guide.txt'), 'fixture');
    const settings: Settings = { db, login, downloads, uploads, revisions: 0, bearer: temporary() };
    const app = await createApp(settings);
    cleanup.push(() => app.close());
    const origin = await app.getUrl();
    async function request(route: string, init: RequestInit = {}) {
      const url = new URL(route, origin);
      if (url.origin !== origin) throw new Error('Only the local fixture is allowed');
      return fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    }
    async function state() {
      return {
        catalog: (await db.query('SELECT * FROM products ORDER BY id')).rows,
        identities: await users.find({}, { projection: { _id: 0 } }).toArray(),
        files: await readdir(uploads), revisions: settings.revisions,
      };
    }
    return { request, credentials, settings, users, state, close };
  } catch (error) {
    await close();
    throw error;
  }
}
