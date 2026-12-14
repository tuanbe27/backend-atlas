const http = require('node:http');
const { randomUUID } = require('node:crypto');
const { docker, inspect, sql, start, until, grace, optimized } = require('./docker');

function slowOrder(origin, runId) {
  const admitted = Promise.withResolvers();
  const result = new Promise(resolve => {
    const req = http.request(origin + '/__lab/slow-order', {
      method: 'POST', headers: { 'content-type': 'application/json' }, agent: false,
      signal: AbortSignal.timeout(15_000),
    }, res => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
      res.on('error', error => resolve(error.code));
    });
    req.on('information', data => {
      if (data.statusCode === 102) admitted.resolve();
    });
    req.on('error', error => resolve(error.code));
    req.end(JSON.stringify({ runId }));
  });
  return {
    admitted: Promise.race([admitted.promise, result.then(code => {
      throw new Error('Expected 102 before final result; got ' + code);
    })]),
    result,
  };
}

async function shutdown(image) {
  const { id, origin } = await start(image);
  const runId = randomUUID();
  const tree = await docker('exec', id, 'node', '-e', `
    const fs = require('node:fs');
    for (const pid of ['1', ...fs.readFileSync('/proc/1/task/1/children', 'utf8').trim().split(' ').filter(Boolean)])
      console.log(require('node:path').basename(fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8').split(String.fromCharCode(0))[0]));
  `);
  const order = slowOrder(origin, runId);
  await order.admitted; // HTTP 102 sent by the controller just before its 2 s delay.
  const begin = performance.now();
  const stopped = docker('stop', '-t', '8', id).then(() => Math.round(performance.now() - begin));
  let readyDuringDrain, newOrder;
  if (image === optimized) {
    try {
      await until(async () => {
        readyDuringDrain = (await fetch(origin + '/health/ready')).status;
        return readyDuringDrain === 503;
      }, 1800);
      newOrder = (await fetch(origin + '/orders', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ runId }),
      })).status;
    } catch (error) {
      readyDuringDrain = error.message;
    }
  }
  const stopMs = await stopped;
  const logs = await docker('logs', id);
  const state = (await inspect(id)).State;
  return {
    tree: tree.split('\n'), http: await order.result, readyDuringDrain, newOrder, stopMs,
    graceMs: grace, exit: state.ExitCode, oom: state.OOMKilled,
    signalReceived: logs.includes('SIGTERM: draining 1'), poolClosed: logs.includes('Pool closed'),
    saved: Number(await sql("SELECT count(*) FROM orders WHERE run_id = '" + runId + "'")),
  };
}

module.exports = { shutdown };
