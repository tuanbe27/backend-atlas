import { BSON, MongoClient } from 'mongodb';
import { Mode, openLab, Projection } from '../src/projection';

async function consume() {
  const [collection, stream, mode, phase] = process.argv.slice(2);
  const app = await openLab(process.env.LAB_PG!);
  const projection = app.get(Projection);
  const mongo = await MongoClient.connect(process.env.LAB_MONGO!, { serverSelectionTimeoutMS: 5000 });
  try {
    const resumeAfter = (await projection.state(stream)).token;
    const cursor = mongo.db().collection(collection).watch([], { resumeAfter, maxAwaitTimeMS: 200 });
    const seen: string[] = [];
    try {
      for (;;) {
        const event = await cursor.next();
        if (event.operationType !== 'insert') throw new Error('Expected insert');
        const { _id, delta } = event.fullDocument;
        seen.push(String(_id));
        if (String(_id) === 'end') break;
        await projection.apply(stream, event._id, delta, mode as Mode,
          phase === 'crash' ? () => {
            process.kill(process.pid, 'SIGKILL');
            throw new Error('SIGKILL failed');
          } : undefined);
      }
      process.stdout.write(BSON.EJSON.stringify(seen));
    } finally { await cursor.close(); }
  } finally {
    await mongo.close();
    await app.close();
  }
}

consume().catch(error => {
  console.error(error.name, error.code, error.message);
  process.exitCode = 1;
});

