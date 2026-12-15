import { Timestamp } from 'mongodb';
import { setTimeout as pause } from 'node:timers/promises';
import type { start } from './support';

// Use a fresh, tiny oplog at startup. Never resize an existing deployment.
// The event is really gone only when the oldest retained entry has moved past it.
export async function rollPast(lab: Awaited<ReturnType<typeof start>>, tokenTime: Timestamp) {
  const oplog = lab.mongo.db('local').collection('oplog.rs');
  const filler = lab.db.collection('padding');
  const padding = 'x'.repeat(512 * 1024);
  const start = Date.now();
  let writes = 0;
  do {
    await filler.insertMany(Array.from({ length: 8 }, () => ({ padding })));
    writes += 8;
    const oldest = await oplog.findOne({}, { sort: { $natural: 1 }, projection: { ts: 1 } });
    if (oldest?.ts instanceof Timestamp && oldest.ts.greaterThan(tokenTime)) {
      return { writes, oldest: oldest.ts, tokenTime, elapsedMs: Date.now() - start };
    }
    await pause(350);
  } while (writes < 256);
  throw new Error('No confirmed oplog rollover; refuse to label a simulated gap as real');
}
