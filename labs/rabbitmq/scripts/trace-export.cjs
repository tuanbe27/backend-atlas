const { resolve } = require('node:path');
const { spawnSync } = require('node:child_process');
const { readFileSync, readdirSync } = require('node:fs');
const { createHash } = require('node:crypto');

const dir=resolve(process.env.TRACE_EXPORT_DIR || 'trace-fixtures');
const result=spawnSync(process.execPath,[require.resolve('jest/bin/jest'),'--runInBand',
  '-t','^T(?:1 |2 |4 |6 |7 )'],{env:{...process.env,TRACE_EXPORT_DIR:dir},stdio:'inherit'});
if(result.error)throw result.error;
if(result.signal)throw Error('Jest export ended with '+result.signal);
if(result.status!==0)process.exit(result.status || 1);
const ids=['ordering','redelivery','retry-parking','routing','unroutable'].map(x=>'rq-'+x+'.json');
const actual=readdirSync(dir).filter(f=>f.endsWith('.json')).sort();
if(JSON.stringify(actual)!==JSON.stringify(ids))throw Error('Expected exactly five RabbitMQ fixtures');
for(const id of ids){
  const bytes=readFileSync(resolve(dir,id)), json=JSON.parse(bytes);
  if(bytes.length>2_000_000||json.fixtureId+'.json'!==id||!json.steps.length||
    !json.steps.every(s=>s.rabbit.length&&s.db&&s.metrics)) throw Error('Malformed fixture: '+id);
  console.log(createHash('sha256').update(bytes).digest('hex')+'  '+id);
}
