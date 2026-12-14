// Check local inline/image links and reference definitions in the public entry points.
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { posix as path } from 'node:path';

const tracked = new Set(execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0'));
const documents = [
  'README.md',
  'labs/queue-retry/docs/benchmark.md',
  'labs/webhook/docs/benchmark.md',
  ...[...tracked].filter(file => /^docs\/designs\/.*\.md$/.test(file)),
];
const link = /(?:\]\(|^ {0,3}\[[^\]]+\]:[ \t]*)(?:<([^>]+)>|([^\s)]+))/gm;
let checked = 0;

for (const file of documents) {
  const markdown = readFileSync(file, 'utf8').replace(/```[\s\S]*?```/g, '');
  for (const [, angle, plain] of markdown.matchAll(link)) {
    const href = angle ?? plain;
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(href)) continue;
    const [local] = href.split(/[?#]/);
    const target = path.join(path.dirname(file), decodeURIComponent(local));
    if (!tracked.has(target) || !statSync(target, { throwIfNoEntry: false })?.isFile()) {
      console.error(file + ': missing local file: ' + href);
      process.exitCode = 1;
    }
    checked++;
  }
}
console.log('Checked ' + checked + ' relative links in ' + documents.length + ' documents.');
