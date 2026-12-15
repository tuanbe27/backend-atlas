import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';

const ids = (root, ext) => globSync('*/*.' + ext, { cwd: root })
  .map(file => file.replaceAll('\\', '/').slice(0, -ext.length - 1))
  .sort();
const examples = ids('src', 'ts');
assert.equal(examples.length, 23, '21 examples plus two separate controls');
assert.deepEqual(ids('expected', 'txt'), examples, 'expected files must match sources');
assert.deepEqual(ids('dist', 'js'), examples, 'compiled files must match sources');

const linuxOnly = new Set(['lifecycle-shutdown/sigterm-drain', 'lifecycle-shutdown/without-hooks']);
const normalize = bytes => bytes.toString('latin1').replaceAll('\r\n', '\n');
let passed = 0;
for (const id of examples) {
  if (linuxOnly.has(id) && process.platform !== 'linux') {
    console.log('SKIP', id, 'Linux SIGTERM only (Windows terminates without invoking handlers)');
    continue;
  }
  const run = spawnSync(process.execPath, ['dist/' + id + '.js'], {
    timeout: 30_000, killSignal: 'SIGKILL',
  });
  if (run.error) throw run.error;
  assert.equal(run.status, 0, id + ': ' + (run.signal ?? run.stderr.toString()));
  const expected = readFileSync('expected/' + id + '.txt');
  assert.equal(normalize(run.stdout), normalize(expected), id);
  console.log('PASS', id);
  passed++;
}
console.log(passed + ' passed, ' + (examples.length - passed) + ' skipped');
