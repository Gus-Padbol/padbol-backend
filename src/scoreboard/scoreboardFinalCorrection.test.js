import test from 'node:test';
import assert from 'node:assert/strict';
import {validateFinalCorrection,canCorrectFinalScore} from './scoreboardFinalCorrection.js';
const marker = extra => ({id:'match',estado:'en_curso',...extra});
const body = extra => ({updated_at:'2026-12-19T18:00:00Z',confirm:true,finish:true,reason:' Resultado corregido ',completed_sets:[{a:6,b:2},{a:6,b:4}],games_a:0,games_b:0,score_a:0,score_b:0,saque_actual:'A',es_tiebreak:false,...extra});
const casual = rules => marker({casual_scoring_policy:{id:'casual_free_v1',partido_id:'match',rules:{sets:3,games:6,dif2:true,tb:true,third:'set',...rules}}});
test('final correction accepts both winners and a deciding third set without mutating inputs',()=>{
  const b=body();const before=structuredClone(b);const out=validateFinalCorrection(marker(),b);
  assert.equal(out.winner,'A');assert.equal(out.state.sets_a,2);assert.equal(out.reason,'Resultado corregido');assert.deepEqual(b,before);
  assert.equal(validateFinalCorrection(marker(),body({completed_sets:[{a:2,b:6},{a:7,b:6},{a:5,b:7}]})).winner,'B');
});
test('incomplete, invalid, extra and post-winner sets cannot close a match',()=>{
  for(const sets of [[],[{a:6,b:2}],[{a:6,b:2},{a:2,b:6}],[{a:6,b:5},{a:6,b:0}],[{a:6,b:0},{a:6,b:0},{a:0,b:6}],[{a:99,b:0},{a:6,b:0}],[{a:'6',b:0},{a:6,b:0}],[{a:6,b:0,owner:'x'},{a:6,b:0}]]) assert.throws(()=>validateFinalCorrection(marker(),body({completed_sets:sets})),{status:400});
});
test('final state has no ongoing points, client identity, clock or status fields',()=>{
  for(const extra of [{finish:false},{confirm:false},{reason:' '},{updated_at:'bad'},{games_a:1},{score_a:15},{es_tiebreak:true},{saque_actual:'C'},{estado:'terminado'},{actor:'other'},{cronometro_segundos:999}]) assert.throws(()=>validateFinalCorrection(marker(),body(extra)),{status:400});
});
test('linked and synchronized matches and non-editable states are rejected',()=>{
  for(const extra of [{reserva_id:7},{partido_abierto_id:'a'},{torneo_id:1},{partido_torneo_id:2},{sync_torneo_status:' SYNCED '},{synced_to_torneo_at:'date'}]) {assert.equal(canCorrectFinalScore(marker(extra)),false);assert.throws(()=>validateFinalCorrection(marker(extra),body()),{status:409});}
  for(const estado of ['suspendido','cancelado','terminado','finalizado']) assert.throws(()=>validateFinalCorrection(marker({estado}),body()),{status:409});
});
test('immutable casual rules govern one set, first-to-six, extended sets and deciding STB',()=>{
  assert.equal(validateFinalCorrection(casual({sets:1}),body({completed_sets:[{a:6,b:0}]})).state.sets_a,1);
  assert.equal(validateFinalCorrection(casual({dif2:false,tb:false}),body({completed_sets:[{a:6,b:5},{a:6,b:0}]})).winner,'A');
  assert.equal(validateFinalCorrection(casual({tb:false}),body({completed_sets:[{a:8,b:6},{a:9,b:7}]})).winner,'A');
  const b=body({completed_sets:[{a:6,b:0},{a:0,b:6},{a:12,b:10}]});
  assert.equal(validateFinalCorrection(casual({third:'stb'}),b).winner,'A');
  assert.throws(()=>validateFinalCorrection(casual({third:'stb'}),body({completed_sets:[{a:6,b:0},{a:0,b:6},{a:12,b:9}]})),{status:400});
  assert.throws(()=>validateFinalCorrection(casual({sets:1}),body()),{status:400});
});
