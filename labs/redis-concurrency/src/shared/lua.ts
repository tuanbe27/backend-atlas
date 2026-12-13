import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const scripts = new Map<string, string>();

export function lua(filename: string): string {
  if (!/^[a-z-]+\.lua$/.test(filename)) throw new Error('Invalid Lua filename');
  let script = scripts.get(filename);
  if (script === undefined) {
    script = readFileSync(resolve(__dirname, '../../src/shared/lua', filename), 'utf8');
    scripts.set(filename, script);
  }
  return script;
}
