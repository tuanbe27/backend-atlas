const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { setTimeout: wait } = require('node:timers/promises');

const project = 'lab9-' + randomUUID();
const context = fs.mkdtempSync(path.join(os.tmpdir(), project));
const optimized = project + ':optimized';
const naive = project + ':naive';
const canary = 'lab9-fake-' + randomUUID();
const limits = ['--memory=128m', '--cpus=1', '--pids-limit=64', '--log-opt', 'max-size=5m'];
const grace = 6000;
const environment = {
  ...process.env, DOCKER_BUILDKIT: '1', LAB_MODE: 'true', LAB9_PORT: '0',
  SHUTDOWN_GRACE_MS: String(grace), LAB9_DB_PASSWORD: randomUUID(),
  RUN_TTL_MINUTES: '30',
};

async function command(args, input) {
  const child = promisify(execFile)('docker', args, {
    env: environment, cwd: context, timeout: 240_000, maxBuffer: 8 * 1024 * 1024,
  });
  if (input) child.child.stdin.end(input);
  return child;
}

async function docker(...args) {
  return (await command(args)).stdout.trim();
}

const compose = (...args) => docker('compose', '-p', project, '-f', 'compose.yaml', '-f', 'override.json', ...args);
const inspect = async id => JSON.parse(await docker('inspect', id))[0];
const sql = query => compose('exec', '-T', 'postgres', 'psql', '-XAt', '-U', 'lab', '-d', 'orders', '-c', query);
const run = (image, ...args) => docker('run', '--rm', ...limits, image, ...args);

async function until(check, timeout = 45_000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await check()) return;
    await wait(100);
  }
  throw new Error('Timed out: ' + check);
}

function prepare() {
  // Never copy a developer's .env, .git or node_modules into a test build.
  for (const file of ['Dockerfile', 'Dockerfile.naive', 'package.json', 'package-lock.json',
    'tsconfig.json', 'compose.yaml', 'migrations', 'app/src', '.dockerignore']) {
    if (file === '.dockerignore' && !fs.existsSync(file)) continue;
    fs.cpSync(file, path.join(context, file), { recursive: true });
  }
  fs.writeFileSync(path.join(context, '.env'), 'LAB9_FAKE=' + canary);
  fs.writeFileSync(path.join(context, canary), canary);
  for (const dir of ['.git', 'test']) {
    fs.mkdirSync(path.join(context, dir));
    fs.writeFileSync(path.join(context, dir, canary), canary);
  }
  fs.mkdirSync('measurements', { recursive: true });
}

async function build(image, extra = []) {
  const started = performance.now();
  const { stdout, stderr } = await command(['build', '--progress=plain', ...extra, '-t', image, '.']);
  return { ms: Math.round(performance.now() - started), log: stdout + stderr };
}

async function start(image = optimized) {
  const api = image === naive ? { image, init: false, read_only: false } : { image };
  fs.writeFileSync(path.join(context, 'override.json'), JSON.stringify({ services: { api } }));
  await compose('up', '-d', '--no-build');
  const id = await compose('ps', '-q', 'api');
  const origin = 'http://' + await compose('port', 'api', '3009');
  await until(async () => {
    try {
      return (await fetch(origin + '/health/ready', { signal: AbortSignal.timeout(1600) })).ok;
    } catch { return false; }
  });
  return { id, origin };
}

async function cleanup() {
  if (fs.existsSync(path.join(context, 'override.json'))) await compose('down', '-v');
  for (const image of [optimized, naive]) {
    if (await docker('image', 'ls', '-q', image)) await docker('image', 'rm', image);
  }
  fs.rmSync(context, { recursive: true, force: true });
}

function record(test, measurements) {
  fs.writeFileSync('measurements/' + test + '.json', JSON.stringify(measurements, null, 2) + '\n');
  console.log(test, JSON.stringify(Array.isArray(measurements) ? measurements.at(-1) : measurements));
}

module.exports = {
  optimized, naive, canary, context, command, docker, compose, inspect, sql, run, grace,
  until, prepare, build, start, cleanup, record,
};
