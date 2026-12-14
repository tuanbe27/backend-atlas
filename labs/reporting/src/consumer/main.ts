import { log } from '../shared/config';
import { takeFault } from '../shared/faults';
import { disconnect, kafka, poll, reader, topics } from '../shared/kafka';
import { record } from '../shared/metrics';
import { supervise } from '../shared/worker';
import { ingest } from './ingest';
import { reconcile, skip } from './reconcile';

const admin = kafka().admin();
async function consume(run:string,signal:AbortSignal) {
  const {orders:topic,group} = topics(run);
  const c = await reader(group);
  try {
    c.subscribe([topic]);
    let nextCheck = 0;
    while (!signal.aborted) {
      const m = await poll(c);
      if (m) {
        const skipped = await takeFault(run,'skip-messages');
        if (skipped) await skip(run,m);
        else {
          await ingest(run,m);
          if (await takeFault(run,'consumer-crash-after-db')) process.exit(71);
        }
        c.commitSync({topic,partition:m.partition,offset:m.offset+1});
        await record(run,'offset_committed',{partition:m.partition,offset:m.offset+1,skipped});
      }
      if (Date.now()>=nextCheck) {
        await reconcile(run,admin);
        nextCheck = Date.now()+250;
      }
    }
  } finally { await disconnect(c); }
}

admin.connect().then(()=>supervise(consume)).catch(err=>{
  log.error({code:err.code},'Consumer stopped'); process.exitCode=1;
}).finally(()=>admin.disconnect());
