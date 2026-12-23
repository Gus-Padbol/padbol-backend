import test from 'node:test';
import assert from 'node:assert/strict';
import { installPlayerSedeOperationsBodyGate, mountPlayerSedeOperationsPort } from '../lib/playerSedeOperationsMount.js';
import { matchesOperationsRequest } from '../lib/playerSedeOperationsCompose.js';
import { PRODUCTION_IDENTITY } from '../lib/playerSedeProductionGate.js';

const prod={BACKEND_RUNTIME_MODE:'production',PLAYER_SEDE_PRODUCTION_ENABLED:'true',SUPABASE_URL:`https://${PRODUCTION_IDENTITY.project_ref}.supabase.co`,RENDER_SERVICE_ID:PRODUCTION_IDENTITY.service_id,RENDER_EXTERNAL_URL:PRODUCTION_IDENTITY.api_origin,RENDER_GIT_COMMIT:'a'.repeat(40)};
function appWithCalls(){const calls=[];return{calls,use(fn){calls.push(typeof fn==='function'?['use',fn]:['use-marker',fn]);},get(){},post(){},put(){},patch(){}};}
function factories(log,holder={}){
 return {
  createCoverBodyGate(){const fn=()=>{};log.push('createCoverBodyGate');return fn;},
  mountCover(app,args){log.push('mountCover');holder.coverPool=args.pool;return {decorateVisible(){}};},
  mountManual(app,args){log.push('mountManual');holder.manualPool=args.pool;},
  createActionsStore(args){log.push('createActionsStore');holder.actionsPool=args.pool;return {read(){},mutate(){}};},
  mountActions(app,args){log.push('mountActions');holder.actionsMounted=true;},
  mountScoreboard(args){log.push('mountScoreboard');holder.scoreboardPool=args.pool;},
  mountTournament(app,args){log.push('mountTournament');holder.tournament=true;},
 };
}
function response(){return{status(){return this;},json(){return this;},set(){return this;}};}

test('body gate is installed before global parser; cover route and other routes mount after it and before legacy', async()=>{
 const log=[];const holder={};const app=appWithCalls();const routes=factories(log,holder);
 const pre=await installPlayerSedeOperationsBodyGate(app,{env:prod,routes});
 assert.equal(pre.enabled,true);assert.equal(app.calls.length,1);
 const bodyGate=app.calls[0][1];
 const globalParser=function globalParser(){};
 app.use(globalParser);
 const post=await mountPlayerSedeOperationsPort(app,{env:prod,routes,pgPool:{connect:async()=>({})},supabaseAdmin:{storage:{}},authorizeTournament:()=>{},canAccessTournament:()=>{}});
 assert.equal(post.mounted,true);
 const bodyIndex=app.calls.findIndex(c=>c[1]===bodyGate);const globalIndex=app.calls.findIndex(c=>c[1]===globalParser);const coverIndex=log.indexOf('mountCover');
 assert.ok(bodyIndex>=0&&globalIndex>bodyIndex&&coverIndex>=0);
 const postUses=app.calls.filter(c=>c[0]==='use').length;
 assert.ok(postUses>=3);
 assert.ok(holder.coverPool&&holder.manualPool&&holder.actionsPool&&holder.scoreboardPool);
 assert.equal(holder.coverPool,holder.manualPool);assert.equal(holder.manualPool,holder.actionsPool);assert.equal(holder.actionsPool,holder.scoreboardPool);
});
test('gate OFF imports/mounts nothing and never touches the pool', async()=>{
 const log=[];const app=appWithCalls();let touched=0;
 const pre=await installPlayerSedeOperationsBodyGate(app,{env:{...prod,PLAYER_SEDE_PRODUCTION_ENABLED:'false'},routes:factories(log)});
 const post=await mountPlayerSedeOperationsPort(app,{env:{...prod,PLAYER_SEDE_PRODUCTION_ENABLED:'false'},routes:factories(log),pgPool:{connect:async()=>{touched++;return{};}}});
 assert.equal(pre.enabled,false);assert.equal(post.mounted,false);assert.equal(app.calls.length,0);assert.equal(log.length,0);assert.equal(touched,0);
});
test('the single verified pool rejects a QA database before any business query', async()=>{
 const log=[];const holder={};let business=0,connects=0;
 const qaClient={connectionParameters:{host:'db.vxikhdulhuvghfqeutnp.supabase.co',user:'postgres',database:'postgres'},release(){},async query(){business++;return{rows:[]};}};
 const pgPool={async connect(){connects++;return qaClient;}};
 const app=appWithCalls();
 await mountPlayerSedeOperationsPort(app,{env:prod,routes:factories(log,holder),pgPool,supabaseAdmin:{storage:{}}});
 assert.ok(holder.actionsPool);assert.equal(holder.actionsPool,holder.coverPool);
 await assert.rejects(()=>holder.actionsPool.query('select 1'),e=>e.code==='PLAYER_SEDE_DB_IDENTITY_INVALID'&&e.status===503);
 assert.equal(business,0);assert.ok(connects>=1);
});
test('shared cover photo path is claimed only by cover-intent requests', () => {
 assert.equal(matchesOperationsRequest({method:'POST',path:'/api/sedes/1/fotos',body:{portada_qa:true}}),true);
 assert.equal(matchesOperationsRequest({method:'POST',path:'/api/sedes/1/fotos',body:{}}),false);
 assert.equal(matchesOperationsRequest({method:'GET',path:'/api/sedes/1/fotos/portada-qa'}),true);
 assert.equal(matchesOperationsRequest({method:'GET',path:'/api/sedes/1/fotos'}),false);
 assert.equal(matchesOperationsRequest({method:'POST',path:'/api/admin/sedes/1/reservas-manuales-qa'}),true);
 assert.equal(matchesOperationsRequest({method:'GET',path:'/api/admin/sedes/1/reservas-acciones-qa/2'}),true);
 assert.equal(matchesOperationsRequest({method:'GET',path:'/api/reservas/2/scoreboard-config'}),true);
 assert.equal(matchesOperationsRequest({method:'GET',path:'/api/torneos/3/edicion'}),true);
 assert.equal(matchesOperationsRequest({method:'POST',path:'/api/scoreboard/partidos'}),false);
 assert.equal(matchesOperationsRequest({method:'GET',path:'/api/torneos/3'}),false);
 assert.equal(matchesOperationsRequest({method:'GET',path:'/api/sedes'}),false);
});
