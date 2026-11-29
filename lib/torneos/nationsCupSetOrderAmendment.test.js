import test from 'node:test';
import assert from 'node:assert/strict';
import {validateDraw,buildNationsClassification,buildNationsBracket,buildNationsPlacements,nationsScore,sourceSnapshot} from './nationsCupService.js';

// Same 15-team/3-zone fixture used by nationsCupService.test.js, reused here to prove
// that a pure set-order amendment neither changes the published classification nor
// weakens the approved-source guard for a real content change.
const teams=Array.from({length:15},(_,i)=>({id:i+1,nombre:`${'ABC'[Math.floor(i/5)]}${i%5+1}`,inscripcion_estado:'confirmado',jugadores:Array.from({length:4},(_,j)=>({user_id:`00000000-0000-4000-8000-${String(i*4+j).padStart(12,'0')}`,estado:'confirmado'}))}));
const groups=[[1,2,3,4,5],[6,7,8,9,10],[11,12,13,14,15]];
const config={format:'nations_3x5',timezone:'Europe/Rome',rules:{placement_policy:'group_seed',third_place_match:true},country_by_team:Object.fromEntries(teams.map((t,i)=>[t.id,['IT','AR','UY','ES','FR','GB','US','BR','DE','PT','BE','NL','CH','AT','AU'][i]]))};
function fixture(){
 const draw=validateDraw(groups,teams,1,7);
 const matches=draw.matches.map((m,i)=>{const offset=m.grupo==='B'&&m.equipo_b_id===8?4:m.grupo==='C'&&m.equipo_b_id===13?1:0;return {...m,id:i+1,estado:'finalizado',ganador_equipo_id:m.equipo_a_id,resultado:{goles_a:2,goles_b:0,historial_sets:[{set:1,a:6,b:offset},{set:2,a:6,b:offset}]}};});
 return {...draw,matches};
}
function resolved(f){
 let r=buildNationsClassification({groups:f.groups,teams,matches:f.matches}),resolutions=[];
 for(let loops=0;r.ties.length&&loops<5;loops++){resolutions.push(...r.ties.map(t=>({...t,ordered_team_ids:t.team_ids,reason:'QA operator-approved sporting decision'})));r=buildNationsClassification({groups:f.groups,teams,matches:f.matches,resolutions});}
 return {...r,resolutions};
}
function completedEvent(){
 const f=fixture(),r=resolved(f),b=buildNationsBracket(r.qualified,1,7,{third_place_match:true}).map((m,i)=>({...m,id:31+i}));
 for(let i=0;i<6;i++){const next=b[i<4?4+Math.floor(i/2):6];b[i].partido_siguiente_id=next.id;b[i].partido_siguiente_slot=i%2?'B':'A';next[i%2?'equipo_b_id':'equipo_a_id']=b[i].equipo_a_id;}
 b[7].equipo_a_id=b[4].equipo_b_id;b[7].equipo_b_id=b[5].equipo_b_id;
 b.forEach((m,i)=>Object.assign(m,{estado:'finalizado',ganador_equipo_id:i===7?m.equipo_b_id:m.equipo_a_id,resultado:i===7?{goles_a:0,goles_b:2,historial_sets:[{set:1,a:0,b:6},{set:2,a:0,b:6}]}:{goles_a:2,goles_b:0,historial_sets:[{set:1,a:6,b:0},{set:2,a:6,b:0}]}}));
 const plan={...r,config:{rules:{third_place_match:true}},tie_resolutions:r.resolutions,classification_source:sourceSnapshot(f.matches)};
 const all=[...f.matches,...b];
 let placements;
 try{placements=buildNationsPlacements(plan,all);}catch(e){
  assert.equal(e.code,'NATIONS_TIE_APPROVAL_REQUIRED');
  plan.tie_resolutions.push(...e.ties.map(t=>({...t,ordered_team_ids:t.team_ids,reason:'QA explicit placement approval'})));
  placements=buildNationsPlacements(plan,all);
 }
 return {f,r,plan,all,placements};
}
// Mirror of the SQL amendment output: same set objects, new sequence and canonical index.
function amendOrder(match){
 const sets=[...match.resultado.historial_sets].reverse().map((s,i)=>({...s,set:i+1}));
 return {...match,resultado:{...match.resultado,historial_sets:sets}};
}

test('a real event with a set swapped in one group match keeps 38 matches/8 bracket/15 placements and the same top4',()=>{
 const {f,plan,all}=completedEvent();
 const target=all.find(m=>m.id===3);
 target.resultado={goles_a:2,goles_b:0,historial_sets:[{set:1,a:6,b:3},{set:2,a:6,b:1}]};
 // Approved source as closed before the amendment (still order-sensitive JSON).
 plan.classification_source=sourceSnapshot(all.filter(m=>m.grupo&&m.bracket_round==null));
 const before=buildNationsPlacements(plan,all);
 const amended=all.map(m=>m.id===3?amendOrder(target):m);
 const after=buildNationsPlacements(plan,amended);
 assert.equal(amended.length,38);
 assert.equal(amended.filter(m=>m.bracket_round!=null).length,8);
 assert.deepEqual(after,before);
 assert.equal(after.length,15);
 assert.deepEqual(after.slice(0,4),before.slice(0,4));
 assert.deepEqual(buildNationsClassification({groups:f.groups,teams,matches:amended.filter(m=>m.grupo&&m.bracket_round==null)}).standings,
  buildNationsClassification({groups:f.groups,teams,matches:all.filter(m=>m.grupo&&m.bracket_round==null)}).standings);
 // The amended match still validates as the same sporting result.
 assert.deepEqual(nationsScore(amended.find(m=>m.id===3)),nationsScore(target));
});

test('the approved-source guard still rejects a real set/game content change',()=>{
 const {plan,all}=completedEvent();
 const target=all.find(m=>m.id===3);
 target.resultado={goles_a:2,goles_b:0,historial_sets:[{set:1,a:6,b:3},{set:2,a:6,b:1}]};
 plan.classification_source=sourceSnapshot(all.filter(m=>m.grupo&&m.bracket_round==null));
 const tampered=all.map(m=>m.id===3?{...m,resultado:{...m.resultado,historial_sets:[{set:1,a:6,b:4},{set:2,a:6,b:1}]}}:m);
 assert.throws(()=>buildNationsPlacements(plan,tampered),e=>e.code==='NATIONS_APPROVED_SOURCE_CHANGED');
});

test('three-set permutation stays valid and a post-2-0 third set is still rejected',()=>{
 const base={equipo_a_id:1,equipo_b_id:2,ganador_equipo_id:1,resultado:{goles_a:2,goles_b:1,historial_sets:[{set:1,a:6,b:3},{set:2,a:2,b:6},{set:3,a:1,b:0,type:'super_tiebreak',points_a:10,points_b:9,target:10,win_by:1}]}};
 const swapped={...base,resultado:{...base.resultado,historial_sets:[{set:1,a:2,b:6},{set:2,a:6,b:3},{set:3,a:1,b:0,type:'super_tiebreak',points_a:10,points_b:9,target:10,win_by:1}]}};
 assert.deepEqual(nationsScore(swapped),nationsScore(base));
 assert.throws(()=>nationsScore({...base,resultado:{...base.resultado,historial_sets:[{set:1,a:6,b:3},{set:2,a:6,b:1},{set:3,a:1,b:0,type:'super_tiebreak',points_a:10,points_b:9,target:10,win_by:1}]}}),e=>/posteriores al cierre/.test(e.message));
});
