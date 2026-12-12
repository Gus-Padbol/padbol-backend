import test from 'node:test';
import assert from 'node:assert/strict';
import {casualRules,casualMode,validateCasualPartialState} from './casualScoringPolicy.js';
import {registrarPunto,deshacerPunto,resetPartidoCompleto,iniciarTiebreak} from '../../utils/scoreboardLogic.js';
const policy=rules=>({id:'casual_reserva_v1',rules:{sets:3,games:6,dif2:true,tb:true,third:'stb',...rules}});
const row=(rules={},extra={})=>({reserva_id:1,casual_scoring_policy:policy(rules),estado:'en_curso',saque_actual:'A',score_a:40,score_b:0,games_a:5,games_b:0,sets_a:0,sets_b:0,historial_sets:[],historial_puntos:[],es_tiebreak:false,...extra});
const point=(r,k='A')=>{const old=console.log;console.log=()=>{};try{return registrarPunto(r,k)}finally{console.log=old}};
test('one set completes match at6-0; undo restores exact prefinal score',()=>{const r=row({sets:1});point(r);assert.equal(r.estado,'terminado');assert.deepEqual(r.historial_sets,[{set:1,a:6,b:0}]);deshacerPunto(r);assert.equal(r.estado,'en_curso');assert.equal(r.games_a,5);assert.equal(r.score_a,40);assert.equal(r.sets_a,0)});
test('firstto6 wins6-5',()=>{const r=row({sets:1,dif2:false,tb:false},{games_b:5});point(r);assert.deepEqual(r.historial_sets,[{set:1,a:6,b:5}]);assert.equal(r.estado,'terminado')});
test('noTB continues6-6 then8-6',()=>{const r=row({sets:1,tb:false},{games_a:6,games_b:5,score_a:0,score_b:40});point(r,'B');assert.equal(r.es_tiebreak,false);r.games_a=7;r.games_b=6;r.score_a=40;r.score_b=0;point(r);assert.deepEqual(r.historial_sets,[{set:1,a:8,b:6}]);assert.equal(r.estado,'terminado')});
test('6-6 entersTB; extended9-7 stores7-6 and nextserver correct',()=>{const r=row({sets:1},{games_a:6,games_b:5,score_a:0,score_b:40});point(r,'B');assert.equal(r.es_tiebreak,true);r.score_a=8;r.score_b=7;point(r);assert.equal(r.estado,'terminado');assert.deepEqual(r.historial_sets,[{set:1,a:7,b:6}])});
test('oneall startsSTB and10-8 storesactualscore; undo derivesSTB again',()=>{const r=row({}, {sets_b:1,historial_sets:[{set:1,a:3,b:6}]});point(r);assert.equal(casualMode(r),'stb');assert.equal(r.es_tiebreak,true);r.score_a=9;r.score_b=8;point(r);assert.equal(r.estado,'terminado');assert.deepEqual(r.historial_sets.at(-1),{set:3,a:10,b:8});deshacerPunto(r);assert.equal(casualMode(r),'stb');assert.equal(r.score_a,9)});
test('STB extended12-10 andservealternation',()=>{const r=row({}, {sets_a:1,sets_b:1,historial_sets:[{set:1,a:6,b:3},{set:2,a:3,b:6}],score_a:10,score_b:10,games_a:0,games_b:0,es_tiebreak:true});point(r);assert.equal(r.saque_actual,'B');point(r);assert.deepEqual(r.historial_sets.at(-1),{set:3,a:12,b:10})});
test('thirdfullset staysnormal anddefaultlegacyremainsbestof3',()=>{const r=row({third:'set'},{sets_b:1,historial_sets:[{set:1,a:3,b:6}]});point(r);assert.equal(casualMode(r),'game');const old=row({sets:1});delete old.casual_scoring_policy;point(old);assert.equal(old.estado,'en_curso');assert.equal(old.sets_a,1)});
test('tournament rows neverselectcasualpolicy eveniftagged',()=>{for(const extra of [{torneo_id:7},{partido_torneo_id:9},{reserva_id:null}]){const r=row({sets:1},extra);assert.equal(casualRules(r),null);point(r);assert.equal(r.estado,'en_curso')}});
test('invalidpolicy rejectedbeforemutation andmanualTBblockedwhenforbidden',()=>{const r=row({sets:2});assert.throws(()=>point(r),{status:400});assert.equal(r.historial_puntos.length,0);assert.throws(()=>iniciarTiebreak(row({tb:false})),{status:400});assert.throws(()=>iniciarTiebreak(row()),{status:400})});
test('resetretainsimmutablepolicy andreturnsnormalmode',()=>{const r=row();const p=r.casual_scoring_policy;resetPartidoCompleto(r);assert.equal(r.casual_scoring_policy,p);assert.equal(casualMode(r),'game');assert.equal(r.estado,'pendiente')});
test('policy-aware correction accepts8-6history+STBongoing, rejectsfinal andbadTB',()=>{let r=row({tb:false});let s={historial_sets:[{set:1,a:8,b:6}],sets_a:1,sets_b:0,games_a:7,games_b:7,score_a:40,score_b:40,es_tiebreak:false,saque_actual:'A'};assert.equal(validateCasualPartialState(r,s),s);assert.throws(()=>validateCasualPartialState(row({sets:1}),s),{status:400});r=row();s={...s,historial_sets:[{set:1,a:6,b:3},{set:2,a:3,b:6}],sets_a:1,sets_b:1,games_a:0,games_b:0,score_a:10,score_b:9,es_tiebreak:true};assert.equal(validateCasualPartialState(r,s),s);assert.throws(()=>validateCasualPartialState(r,{...s,score_a:11}),{status:400})});

// Baseline comparison uses a verbatim artifact copy; not part of the source patch.
if (process.env.SCOREBOARD_LEGACY_ENGINE_URL) {
 const legacy = await import(process.env.SCOREBOARD_LEGACY_ENGINE_URL);
 test('legacy and tournament pointtransitions remain exact against base engine',()=>{
  const old=console.log;console.log=()=>{};
  try { for(const tournament of [false,true]) {
    const a=row({},tournament?{torneo_id:1}:{});if(!tournament)delete a.casual_scoring_policy;const b=structuredClone(a);
    let seed=97;for(let i=0;i<500&&a.estado!=='terminado';i++){seed=(seed*16807)%2147483647;const side=seed%3===0?'B':'A';registrarPunto(a,side);legacy.registrarPunto(b,side);const strip=x=>({...x,updated_at:null});assert.deepEqual(strip(a),strip(b));}
  }} finally {console.log=old}
 });
}
