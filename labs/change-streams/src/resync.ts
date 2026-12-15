import { Collection, Db, MongoServerError, ResumeToken, Timestamp } from 'mongodb';
import { Projection } from './projection';

type Entry = { _id: string; version: number };

export async function operationTime(db: Db): Promise<Timestamp> {
  const result = await db.command({ ping: 1 });
  if (!(result.operationTime instanceof Timestamp)) throw new Error('No replica operationTime');
  return result.operationTime;
}

// This exercise has one insert-only writer during the rebuild. The fence is a
// real majority write, not a timer. A general CDC service must also replay deletes.
export async function recover(db: Db, items: Collection<Entry>, sink: Projection,
  stream: string, stale: ResumeToken, rebuild: boolean,
  report: (event: string, values: object) => Promise<void>) {
  const resume = items.watch([], { resumeAfter: stale, maxAwaitTimeMS: 200 });
  try {
    const first = await resume.tryNext();
    return { status: 'continued', first: first?.operationType };
  } catch (error) {
    if (!(error instanceof MongoServerError) || error.code !== 286) throw error;
    await report('history-lost', { code: error.code, name: error.codeName, incomplete: true });
    if (!rebuild) return { status: 'stalled', code: error.code };
  } finally { await resume.close(); }

  const at = await operationTime(db);
  const snapshot = await items.find({}, { readConcern: { level: 'majority' } }).toArray();
  await report('resync-snapshot', { at, ids: snapshot.map(row => row._id) });
  await items.insertOne({ _id: 'during-resync', version: 1 });
  const backlog = items.watch([], { startAtOperationTime: at });
  try {
    const replay: Entry[] = [];
    let token: ResumeToken;
    for (;;) {
      const change = await backlog.next();
      if (change.operationType !== 'insert') continue;
      replay.push(change.fullDocument);
      token = change._id;
      if (change.documentKey._id === 'during-resync') break;
    }
    await sink.destroyableTransaction(async tx => {
      await tx.query('DELETE FROM projected WHERE stream=$1', [stream]);
      await sink.upsert(stream, [...snapshot, ...replay], tx);
      await sink.checkpoint(stream, token, tx);
    });
    await report('resync-published', { replayed: replay.map(row => row._id), token });
    return { status: 'rebuilt', code: 286, historyIncomplete: true };
  } finally { await backlog.close(); }
}
