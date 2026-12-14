const { execFileSync } = require('node:child_process');
const { mkdirSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const { DockerComposeEnvironment, Wait } = require('testcontainers');

// Keep ES behind the internal Compose network, including in CI. Nothing maps
// a host port. The Jest runner uses the caller's Linux Node 24 build and lock.
async function run() {
  const project = 'se-' + randomUUID().slice(0, 8);
  const files = ['compose.yaml', 'compose.test.yaml'];
  const compose = ['compose', '-p', project, ...files.flatMap(file => ['-f', file])];
  const exporting = process.argv.includes('--export');
  const repeat = process.argv.includes('--repeat');
  const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
  mkdirSync('trace-fixtures', { recursive: true });
  const environment = await new DockerComposeEnvironment(process.cwd(), files)
    .withProjectName(project)
    .withDefaultWaitStrategy(Wait.forHealthCheck())
    .withStartupTimeout(420000)
    .up(['postgres', 'es', 'kafka']);
  try {
    const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
    const inspect = id => JSON.parse(docker('inspect', id))[0];
    for (const service of ['postgres', 'es', 'kafka']) {
      const container = inspect(docker(...compose, 'ps', '-q', service));
      const networks = Object.values(container.NetworkSettings.Networks);
      if (Object.keys(container.HostConfig.PortBindings ?? {}).length ||
          !networks.length || networks.some(n => !inspect(n.NetworkID).Internal)) {
        throw new Error(service + ' must stay on internal network with no published ports');
      }
    }
    const args = process.argv.slice(2).filter(a => !['--export','--repeat'].includes(a));
    const env = {
      ...process.env, PRIVATE_ES: 'verified',
      GIT_SHA: exporting ? execFileSync('git', ['rev-parse','HEAD'], { encoding:'utf8' }).trim() : '',
      CI_RUN_URL: GITHUB_RUN_ID ? GITHUB_SERVER_URL + '/' + GITHUB_REPOSITORY + '/actions/runs/' + GITHUB_RUN_ID : '',
      TRACE_EXPORT_DIR: exporting ? '/fixtures' : '',
    };
    if (repeat) args.push('-t', '^T[45678] ');
    for (let i = 1; i <= (repeat ? 10 : 1); i++) {
      console.log('Pass', i);
      execFileSync('docker', [...compose, 'run', '--rm', '-T', '--no-deps',
      '--user', process.getuid() + ':' + process.getgid(),
      'runner', 'node', 'node_modules/jest/bin/jest.js', '--runInBand', '--verbose', ...args],
        { env, stdio: 'inherit' });
    }
  } catch (error) {
    execFileSync('docker', [...compose, 'ps'], { stdio: 'inherit' });
    throw error;
  } finally {
    await environment.down({ removeVolumes: true });
  }
}

run().catch(e => { console.error(e.message); process.exitCode = 1; });
