import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
test('operations venue selects include nullable alta_estado/provisoria_hasta for new revoked/expired rows', async()=>{
 for(const file of ['sedeCoverQa.js','clubReservaManualQa.js','clubReservaActionsQa.js']){
  const src=await readFile(new URL(`../lib/${file}`,import.meta.url),'utf8');
  assert.match(src,/select id,alta_estado,provisoria_hasta/,file);
  assert.doesNotMatch(src,/production\?[^\n]*:','alta_estado|lifecycle/,file);
 }
});
