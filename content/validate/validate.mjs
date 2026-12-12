import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const contentDir = path.resolve(scriptDir, '..');
const schemaPath = path.join(contentDir, '_schema', 'scenario.schema.json');

const schema = JSON.parse(await readFile(schemaPath, 'utf8'));
const ajv = new Ajv({ allErrors: true, allowUnionTypes: true });
const validate = ajv.compile(schema);

async function findScenarioFiles(dir) {
  const results = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'validate') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await findScenarioFiles(full)));
    } else if (entry.name.endsWith('.scenario.json')) {
      results.push(full);
    }
  }
  return results;
}

const files = await findScenarioFiles(contentDir);
if (files.length === 0) {
  console.error('No *.scenario.json files found.');
  process.exit(1);
}

let failed = false;
for (const file of files) {
  const rel = path.relative(contentDir, file);
  const data = JSON.parse(await readFile(file, 'utf8'));
  if (validate(data)) {
    console.log(`✓ ${rel}`);
  } else {
    failed = true;
    console.error(`✗ ${rel}`);
    console.error(ajv.errorsText(validate.errors, { separator: '\n' }));
  }
}

if (failed) {
  process.exit(1);
}
