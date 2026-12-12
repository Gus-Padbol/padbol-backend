import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {writeCanchaCatalogAtomic as write} from './canchaCatalogWrite.js';
const B=new URL('../',import.meta.url).pathname.replace(/\/$/,'');
const C=new URL('../',import.meta.url);
function fixture({fail='',rows=[{id:7,sede_id:4,nombre:'Court1',deporte:'padbol',estado:'activa',orden:1}],venue=true}={}){
 let state={rows:structuredClone(rows),count:rows.length},backup;const log=[];let released=false;
 const client={async query(sql,p=[]){log.push({sql,p});if(sql==='BEGIN'){backup=structuredClone(state);return {rows:[]};}if(sql==='ROLLBACK'){state=backup;return {rows:[]};}if(sql==='COMMIT')return {rows:[]};
 if(fail&&sql.includes(fail))throw Object.assign(new Error('synthetic write failure'),{code:'23514'});
 if(sql.startsWith('SELECT clock_timestamp()'))return {rows:[{now:new Date()}]};
 if(sql.includes('FROM public.sedes')&&sql.startsWith('SELECT'))return {rows:venue?[{id:p[0]}]:[]};
 if(sql.startsWith('SELECT * FROM public.canchas'))return {rows:structuredClone(state.rows.filter(r=>r.sede_id===p[0]))};
 if(sql.startsWith('INSERT INTO public.canchas')){const cols=sql.match(/\(([^)]+)\)/)[1].split(',');const r={id:Math.max(0,...state.rows.map(r=>r.id))+1,...Object.fromEntries(cols.map((c,i)=>[c,p[i]]))};state.rows.push(r);return {rows:[structuredClone(r)]};}
 if(sql.startsWith('UPDATE public.sedes')){state.count=state.rows.filter(r=>r.sede_id===p[0]).length;return {rows:[]};}
 if(sql.startsWith('UPDATE public.canchas')){const columns=sql.match(/SET (.*?) WHERE/)[1].split(',').map(s=>s.split('=')[0]);const r=state.rows.find(r=>r.id===p.at(-2)&&r.sede_id===p.at(-1));if(r)columns.forEach((c,i)=>r[c]=p[i]);return {rows:r?[structuredClone(r)]:[]};}
 throw Error('Unexpected SQL '+sql);
 },release(){released=true;}};
 return {pool:{connect:async()=>client},log,get state(){return state},get released(){return released}};
}
const create=(f,patch={nombre:'New',estado:'activa',deporte:'padbol'})=>write({pgPool:f.pool,sedeId:4,patch});
test('POST creates court and synchronizes physical count in one transaction',async()=>{const f=fixture();const r=await create(f);assert.equal(f.state.count,2);assert.equal(r.row.orden,2);assert.equal(r.all.length,2);assert.equal(f.log.at(-1).sql,'COMMIT');assert(f.released);});
test('inventory includes inactive courts and ordinals are never reused',async()=>{const f=fixture({rows:[{id:7,sede_id:4,orden:3,estado:'inactiva'}]});const r=await create(f);assert.equal(r.row.orden,4);assert.equal(f.state.count,2);});
test('sede lock precedes catalog lock, allocation and count write',async()=>{const f=fixture();await create(f);assert(f.log[1].sql.endsWith('FOR UPDATE'));assert(f.log[1].sql.includes('public.sedes'));assert(f.log[3].sql.endsWith('FOR UPDATE'));});
test('count failure rolls back inserted court and returns original error',async()=>{const f=fixture({fail:'UPDATE public.sedes'});await assert.rejects(create(f),{message:'synthetic write failure'});assert.equal(f.state.rows.length,1);assert.equal(f.state.count,1);assert.equal(f.log.at(-1).sql,'ROLLBACK');assert(f.released);});
test('result read failure before commit rolls back whole write',async()=>{const f=fixture();const query=f.pool.connect;const client=await query();const original=client.query;client.query=async(sql,p)=>{if(sql==='SELECT * FROM public.canchas WHERE sede_id=$1 ORDER BY id')throw Error('read failure');return original(sql,p);};await assert.rejects(create(f),/read failure/);assert.equal(f.state.rows.length,1);assert(!f.log.some(q=>q.sql==='COMMIT'));});
test('PATCH inactive preserves inventory and does not UPDATE unavailable venue',async()=>{const f=fixture();const r=await write({pgPool:f.pool,sedeId:4,canchaId:7,patch:{estado:'inactiva'}});assert.equal(r.row.estado,'inactiva');assert.equal(f.state.count,1);assert(!f.log.some(q=>q.sql.startsWith('UPDATE public.sedes')));});
test('changed persisted venue between preflight and lock fails without writes',async()=>{const f=fixture({rows:[{id:7,sede_id:9,orden:1}]});await assert.rejects(write({pgPool:f.pool,sedeId:4,canchaId:7,patch:{nombre:'Spoof'}}),e=>e.status===409);assert.equal(f.state.rows[0].nombre,undefined);assert.equal(f.log.at(-1).sql,'ROLLBACK');});
test('patch does not authorize caller-supplied venue or SQL column',async()=>{const f=fixture();await assert.rejects(create(f,{sede_id:9,nombre:'X'}),e=>e.status===400);assert.equal(f.log.length,0);});
test('missing existing pgPool fails explicitly without unsafe Supabase fallback',async()=>{await assert.rejects(write({sedeId:4,patch:{nombre:'X'}}),e=>e.status===503);});
let routeSource=readFileSync(new URL('./routes/canchas.js',C),'utf8');
routeSource=routeSource.replace(/from '([^']+)'/g,(_,spec)=>'from '+JSON.stringify(spec==='../lib/canchaCatalogWrite.js'?new URL('./lib/canchaCatalogWrite.js',C).href:pathToFileURL(B+'/routes/'+spec).href));
const {mountCanchasRoutes}=await import('data:text/javascript;base64,'+Buffer.from(routeSource).toString('base64'));
function mount(f,{role='admin_club',sede=4,authenticated=true,baseline=false}={}){
 const handlers=new Map();const app={get(){},post(path,h){handlers.set('POST'+path,h)},patch(path,h){handlers.set('PATCH'+path,h)}};
 const supabaseAdmin={from(table){const chain={select(){return chain},eq(){return chain},maybeSingle:async()=>({data:table==='sedes'?{id:4,alta_estado:null}:f.state.rows[0],error:null}),order:async()=>({data:f.state.rows,error:null})};return chain;}};
 mountCanchasRoutes(app,{atomicWritesEnabled:true,pgPool:f.pool,supabaseAdmin,getAuthenticatedUser:async()=>authenticated?{user:{id:'fixture-only'}}:{status:401},fetchUserRoleRowForAuthUser:async()=>({role,sede_id:sede})});
 return async(method,path,body,params)=>{let status=200,result;const res={status(n){status=n;return res},json(v){result=v;return res}};await handlers.get(method+path)({method,body,params},res);return {status,result};};
}
test('route rejects unauthenticated and cross-sede admin before pg mutation',async()=>{for(const opts of [{authenticated:false},{sede:9}]){const f=fixture();const call=mount(f,opts);const r=await call('POST','/api/sedes/:id/canchas',{nombre:'New',deporte:'padbol'},{id:'4'});assert.equal(r.status,opts.authenticated===false?401:403);assert.equal(f.log.length,0);}});
test('route POST returns original 201 contract from committed result',async()=>{const f=fixture();const r=await mount(f)('POST','/api/sedes/:id/canchas',{nombre:'New',deporte:'padbol'},{id:'4'});assert.equal(r.status,201);assert.equal(r.result.cancha.sede_id,4);assert.equal(f.state.count,2);assert.equal(f.log.at(-1).sql,'COMMIT');});
test('route PATCH ignores body sede spoof; persisted scope controls mutation',async()=>{const f=fixture();const r=await mount(f)('PATCH','/api/canchas/:id',{nombre:'Updated',sede_id:9},{id:'7'});assert.equal(r.status,200);assert.equal(f.state.rows[0].sede_id,4);assert.equal(f.state.rows[0].nombre,'Updated');});
test('insert constraint or lifecycle trigger failure does not sync or commit',async()=>{const f=fixture({fail:'INSERT INTO public.canchas'});await assert.rejects(create(f));assert.equal(f.state.rows.length,1);assert(!f.log.some(q=>q.sql.startsWith('UPDATE public.sedes')));assert.equal(f.log.at(-1).sql,'ROLLBACK');});
test('missing venue is 404 and transaction rolls back/releases',async()=>{const f=fixture({venue:false});await assert.rejects(create(f),e=>e.status===404);assert.equal(f.log.at(-1).sql,'ROLLBACK');assert(f.released);});
test('route non-admin player cannot write catalog',async()=>{const f=fixture();const r=await mount(f,{role:'jugador'})('POST','/api/sedes/:id/canchas',{nombre:'New',deporte:'padbol'},{id:'4'});assert.equal(r.status,403);assert.equal(f.log.length,0);});
test('actual baseline POST leaves stored venue quantity stale',async()=>{
 let source=readFileSync(B+'/routes/canchas.js','utf8');
 source=source.replace(/from '([^']+)'/g,(_,spec)=>'from '+JSON.stringify(pathToFileURL(B+'/routes/'+spec).href));
 const {mountCanchasRoutes:mountOld}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
 const venue={id:4,cantidad_canchas:1,alta_estado:null};const rows=[{id:7,sede_id:4,orden:1,nombre:'Old',deporte:'padbol',estado:'activa'}];let post;
 const admin={from(table){let value;const chain={select(){return chain},eq(){return chain},order:async()=>({data:rows,error:null}),insert(p){value={id:8,...p};rows.push(value);return chain},single:async()=>({data:value,error:null}),maybeSingle:async()=>({data:venue,error:null})};return chain;}};
 mountOld({get(){},patch(){},post(path,h){post=h}},{supabaseAdmin:admin,getAuthenticatedUser:async()=>({user:{id:'synthetic'}}),fetchUserRoleRowForAuthUser:async()=>({role:'admin_club',sede_id:4})});
 let status=200;const res={status(s){status=s;return res},json(){return res}};
 await post({method:'POST',params:{id:'4'},body:{nombre:'New',deporte:'padbol'}},res);
 assert.equal(status,201);assert.equal(rows.length,2);assert.equal(venue.cantidad_canchas,1,'baseline diagnostic: stale inventory reproduced');
});
test('default OFF retains explicit legacy path without requiring pgPool',async()=>{
 const rows=[{id:7,sede_id:4,orden:1,nombre:'Old',deporte:'padbol',estado:'activa'}];let post;let inserted=false;
 const admin={from(){let v;const chain={select(){return chain},eq(){return chain},order:async()=>({data:rows,error:null}),insert(p){inserted=true;v={id:8,...p};rows.push(v);return chain},single:async()=>({data:v,error:null}),maybeSingle:async()=>({data:{id:4,alta_estado:null},error:null})};return chain;}};
 mountCanchasRoutes({get(){},patch(){},post(_,h){post=h}},{supabaseAdmin:admin,getAuthenticatedUser:async()=>({user:{id:'synthetic'}}),fetchUserRoleRowForAuthUser:async()=>({role:'admin_club',sede_id:4})});
 let status=200;const res={status(n){status=n;return res},json(){return res}};await post({method:'POST',params:{id:'4'},body:{nombre:'New',deporte:'padbol'}},res);assert.equal(status,201);assert(inserted);
});
test('integrated server wiring enables only authoritative staging runtime and explicit flag',()=>{
 const source=readFileSync(new URL('../server.js',import.meta.url),'utf8');
 const expr=source.match(/atomicWritesEnabled: (.*),/)[1];
 const enabled=new Function('runtime','process','return '+expr);
 assert.equal(enabled({staging:true},{env:{CANCHAS_ATOMIC_WRITE_ENABLED:'true'}}),true);
 assert.equal(enabled({staging:false},{env:{CANCHAS_ATOMIC_WRITE_ENABLED:'true'}}),false);
 assert.equal(enabled({staging:true},{env:{}}),false);
});
