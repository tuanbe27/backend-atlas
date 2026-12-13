import { delay, log } from './config';
import { activeRuns, pool } from './db';

export async function supervise(work:(run:string,signal:AbortSignal)=>Promise<void>) {
  let stopping = false;
  process.once('SIGINT',()=>{ stopping=true; });
  process.once('SIGTERM',()=>{ stopping=true; });
  const workers = new Map<string,{controller:AbortController;done:Promise<void>}>();
  try {
    while (!stopping) {
      const runs = await activeRuns();
      for (const [id,w] of workers) if (!runs.includes(id)) w.controller.abort();
      for (const id of runs) {
        if (workers.has(id)) continue;
        const controller = new AbortController();
        const done = work(id,controller.signal)
          .catch(err=>log.warn({id,code:err.code,name:err.name},'Worker failed, retrying active run'))
          .finally(()=>workers.delete(id));
        workers.set(id,{controller,done});
      }
      await delay(200);
    }
  } finally {
    for (const w of workers.values()) w.controller.abort();
    await Promise.all(Array.from(workers.values(),w=>w.done));
    await pool.end();
  }
}
