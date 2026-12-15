import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import type { Mode } from '../src/projection';
import { consume, Item, ready, start } from './support';
import { recorder } from './record';

type Lab = Awaited<ReturnType<typeof start>>;
type Trace = ReturnType<typeof recorder>;

function launch(lab: Lab, name: string, mode: Mode, phase: 'crash' | 'restart') {
  const args = [resolve('dist/test/consumer.js'), name, name, mode, phase];
  const child = spawn(process.execPath, args, {
    env: { LAB_PG: lab.pg, LAB_MONGO: lab.url, SystemRoot: process.env.SystemRoot },
    stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000,
  });
  let output = '';
  let error = '';
  child.stdout.on('data', data => { output += data; });
  child.stderr.on('data', data => { error += data; });
  return new Promise<{ signal: string | null; seen: string[] }>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (phase === 'crash' && signal === 'SIGKILL') return resolve({ signal, seen: [] });
      if (phase === 'restart' && code === 0) {
        try { return resolve({ signal, seen: JSON.parse(output) }); } catch (e) { return reject(e); }
      }
      reject(new Error('Consumer ' + phase + ': ' + code + '/' + signal + ' ' + error));
    });
  });
}

export async function interrupt(lab: Lab, trace: Trace, name: string, mode: Mode) {
  const items = await lab.db.createCollection<Item>(name);
  const [seed, event] = await consume(await ready(items), async stream => {
    await items.insertOne({ _id: 'seed', version: 0 });
    await items.insertOne({ _id: 'sale', version: 1, delta: 7 });
    await items.insertOne({ _id: 'end', version: 2 });
    return [(await stream.next())._id, (await stream.next())._id];
  });
  await lab.projection.checkpoint(name, seed);
  await trace.sample('seed', { mode, seed, event, state: await lab.projection.state(name) });
  const { signal } = await launch(lab, name, mode, 'crash');
  const interrupted = await lab.projection.state(name);
  await trace.sample('consumer-exited', { mode, signal, state: interrupted });
  const { seen } = await launch(lab, name, mode, 'restart');
  const final = await lab.projection.state(name);
  await trace.sample('consumer-restarted', { mode, seen, state: final });
  return { seed, event, interrupted, seen, final };
}
