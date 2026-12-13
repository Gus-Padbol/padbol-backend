import test from 'node:test';
import assert from 'node:assert/strict';
import {registrarPunto, deshacerPunto, getCronometroSegundos} from '../utils/scoreboardLogic.js';
const base=()=>({estado:'en_curso',saque_actual:'A',score_a:40,score_b:0,games_a:5,games_b:0,sets_a:1,sets_b:0,historial_sets:[{set:1,a:6,b:0}],historial_puntos:[],es_tiebreak:false,cronometro_inicio:new Date(Date.now()-10000).toISOString(),cronometro_pausado:false,cronometro_segundos:20});
const policy=(sets,third='set')=>({id:'casual_reserva_v1',rules:{sets,games:6,dif2:true,tb:true,third}});
for(const mode of ['legacy','one-set','third-set','tiebreak','super-tiebreak']) {
 test(`winning ${mode} point stops clock and undo restores its previous state`,()=>{
  const row=base();
  if(mode!=='legacy'){row.reserva_id=20;row.casual_scoring_policy=policy(mode==='one-set'?1:3,mode==='super-tiebreak'?'stb':'set');}
  if(mode==='one-set'){row.sets_a=0;row.historial_sets=[];}
  if(mode==='tiebreak'){Object.assign(row,{games_a:6,games_b:6,score_a:6,score_b:5,es_tiebreak:true});}
  if(mode==='super-tiebreak'){Object.assign(row,{sets_b:1,games_a:0,games_b:0,score_a:9,score_b:8,es_tiebreak:true,historial_sets:[{set:1,a:6,b:0},{set:2,a:0,b:6}]});}
  const before=structuredClone(row);registrarPunto(row,'A');
  assert.equal(row.estado,'terminado');assert.equal(row.cronometro_pausado,true);assert.equal(row.cronometro_inicio,null);assert.ok(row.cronometro_segundos>=30&&row.cronometro_segundos<=31);
  assert.equal(getCronometroSegundos(row),row.cronometro_segundos);
  deshacerPunto(row);for(const key of ['estado','score_a','games_a','sets_a','cronometro_inicio','cronometro_pausado','cronometro_segundos'])assert.deepEqual(row[key],before[key],key);
 });
}
test('non-final point does not pause running clock',()=>{const row=base();row.score_a=0;const start=row.cronometro_inicio;registrarPunto(row,'A');assert.equal(row.estado,'en_curso');assert.equal(row.cronometro_inicio,start);assert.equal(row.cronometro_pausado,false)});
