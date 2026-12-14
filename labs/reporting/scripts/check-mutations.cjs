// Run in a disposable copy. Change only the compiled worker started by fork(),
// never a source file, assertion, database or Kafka fixture.
const { mkdtempSync,cpSync,symlinkSync,readFileSync,writeFileSync,rmSync }=require('node:fs');
const { join,resolve }=require('node:path');
const { tmpdir }=require('node:os');
const { spawnSync }=require('node:child_process');

const jobs = [
 ['dedup',1,'consumer/ingest','if (!key.rowCount)','if (false)'],
 ['delta',2,'consumer/ingest','const delta = (cancelled ? 0 : e.data.totalCents) - (prev && !prev.cancelled ? Number(prev.total_cents) : 0);','const delta = cancelled ? -Number(prev.total_cents) : e.data.totalCents;'],
 ['processing',2,'consumer/ingest','hour(e.occurredAt)','hour(new Date().toISOString())'],
 ['late',4,'consumer/ingest',"const cancelled = e.type","if (late) return; const cancelled = e.type"],
 ['batch',5,'exporter/main','if (!claimed.rowCount)','if (false)'],
 ['offset',1,'consumer/main','await (0, ingest_1.ingest)(run, m);','c.commitSync({topic,partition:m.partition,offset:m.offset+1}); await (0, ingest_1.ingest)(run, m);'],
 ['reconcile',6,'consumer/main','await (0, reconcile_1.reconcile)(run, admin);',';'],
 ['version',8,'consumer/ingest','if (version > expected)','if (false)']
];

const root=mkdtempSync(join(tmpdir(),'reporting-check-'));
try {
  for(const item of ['dist','src','migrations','tsconfig.json','jest.config.js','package.json'])
    cpSync(item,join(root,item),{recursive:true});
  symlinkSync(resolve('node_modules'),join(root,'node_modules'),'junction');
  for(const [key,n,role,original,mutation] of jobs) {
    const file=join(root,'dist',role+'.js');
    const code=readFileSync(file,'utf8');
    if(code.split(original).length!==2) throw Error('Review mutation site: '+key);
    const result=join(root,key+'.json');
    try {
      writeFileSync(file,code.replace(original,mutation));
      const child=spawnSync(process.execPath,[require.resolve('jest/bin/jest'),'--runInBand',
        '--runTestsByPath','src/reporting.integration.test.ts','-t','^T'+n+':','--json','--outputFile='+result],
        {cwd:root,env:{...process.env,TRACE_EXPORT_DIR:''},encoding:'utf8',timeout:225000});
      if(child.error || child.status!==1) throw Error(key+' did not fail as expected: '+child.stderr.slice(-800));
      const report=JSON.parse(readFileSync(result,'utf8'));
      const failed=report.testResults.flatMap(t=>t.assertionResults.filter(a=>a.status==='failed'));
      const message=failed[0]?.failureMessages.join('\n') ?? '';
      const expected=key==='reconcile'?'Timeout: gap_detected':'expect(';
      if(failed.length!==1 || !failed[0].title.startsWith('T'+n+':') || !message.includes(expected))
        throw Error('Unexpected failure for '+key+': '+message.slice(-1200));
      console.log(key+' → T'+n+' failed as expected\n'+message.slice(0,900));
    } finally { writeFileSync(file,code); }
  }
} finally { rmSync(root,{recursive:true,force:true}); }
