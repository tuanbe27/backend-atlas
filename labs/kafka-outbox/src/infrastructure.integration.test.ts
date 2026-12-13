import { assertSafe } from './shared/trace';
import { shop, startHarness, until, type Harness } from './test-support/harness';

let h: Harness;
beforeAll(async () => {
  h = await startHarness({LAB_MODE:'false', LAB_FAULT:'kafka-fail-send:5',
    LAB_BUG:'projector-crash-before-db', MAX_RUNS:'1', MAX_ORDERS_PER_RUN:'2'});
});
afterAll(async () => { await h?.shutdown(); });

it('T10: lab mode off rejects faults and bounds runs/orders; expiry drains group and deletes topics', async () => {
  const r = await h.run();
  const relay = r.relay();
  const projector = r.projector();
  await h.request('/__lab'+r.root+'/faults','POST',{fault:'relay-crash-after-send'},404);
  await h.request('/runs','POST',{},429);
  for (const invalid of [
    {shop:'wrong',totalCents:1},{shop,totalCents:-1},{shop,totalCents:1.1},{shop,totalCents:'1'},
    {shop,totalCents:10_000_001},{shop,totalCents:1,orderId:'client-controlled'},
  ]) await h.request(r.root+'/orders','POST',invalid,400);
  await r.create(0);
  await r.create(10_000_000);
  await h.request(r.root+'/orders','POST',{shop,totalCents:2},409);
  await until(async () => {
    const s = await r.state();
    return s.projection.length===2 && s.lag===0 && !s.outbox.length;
  },'both boundary orders applied');
  expect(await h.request('/metrics')).toMatchObject({orders_written:2,outbox_publish_failed:0,projection_applied:2});
  expect(await r.read()).toHaveLength(2);
  expect(relay.exitCode).toBeNull();
  expect(projector.exitCode).toBeNull();
  expect(h.logs.join('')).toContain('Ignoring fault env: LAB_MODE disabled');
  expect(r.trace().some(e=>e.type==='projection_applied')).toBe(true);
  // The API can race an active consumer. It must retry deleting the group
  // until the projector notices the expired run and disconnects.
  await h.db.query("UPDATE runs SET expires_at=now()-interval '1 second' WHERE run_id=$1",[r.id]);
  await until(async ()=> {
    if ((await h.db.query('SELECT 1 FROM runs WHERE run_id=$1',[r.id])).rowCount) return false;
    const names = await h.admin.listTopics();
    const groups = await h.admin.listGroups();
    return !groups.errors.length && !groups.groups.some(g=>g.groupId===r.topics.group)
      && [r.topics.orders,r.topics.state,r.topics.dlt].every(t=>!names.includes(t));
  },'run + group + topics removed',30000,500);
  await h.request(r.root+'/state','GET',undefined,404);
  const data = JSON.stringify({logs:h.logs,events:h.events});
  assertSafe(data);
  expect(data).not.toContain(h.db.options.connectionString);
});
