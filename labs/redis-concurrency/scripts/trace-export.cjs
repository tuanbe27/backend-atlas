const { spawnSync } = require('node:child_process');
const { resolve } = require('node:path');
const child = spawnSync(process.execPath, [require.resolve('jest/bin/jest'), '--runInBand'], {
  stdio: 'inherit',
  env: { ...process.env, TRACE_EXPORT_DIR: resolve(process.env.TRACE_EXPORT_DIR || 'trace-fixtures') },
});
if (child.error) throw child.error;
process.exitCode = child.status ?? 1;
