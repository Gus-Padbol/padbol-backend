import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {mountScoreboardRoutes} from './scoreboard.js';
const id='f8000258-268a-4979-9927-70be99bb5162';
async function fixture(run,{estado='terminado',roleSede=4,authenticated=true,race=false}={}){
 const original={id,sede_id:4,cancha:'3',estado,updated_at:'2026-12-19T18:00:00.000Z',equipo_a_nombre:'QA Azul',equipo_b_nombre:'QA Rojo',sets_a:2,sets_b:0,historial_sets:[{a:6,b:3},{a:6,b:4}],historial_puntos:[{score_a_antes:40}],cronometro_segundos:1800,cronometro_inicio:null,cronometro_pausado:true};
 const marker=structuredClone(original),writes=[];
 const db={from(table){let filters=[],values=null,one=false;const q={select(){return q},eq(k,v){filters.push([k,v]);return q},is(k,v){filters.push([k,v]);return q},limit(){return q},order(){return q},single(){one=true;return q},maybeSingle(){one=true;return q},in(){return q},update(v){assert.equal(table,'scoreboard_partidos');values=v;return q},then(resolve,reject){try{let rows=table==='scoreboard_partidos'?[marker]:table==='sedes'?[{id:4,nombre:'QA venue'}]:[];if(values&&race)marker.updated_at='2026-12-19T18:00:01.000Z';rows=rows.filter(r=>filters.every(([k,v])=>r[k]===v));if(values&&rows.length){writes.push(structuredClone(values));rows.forEach(r=>Object.assign(r,values));}return Promise.resolve({data:one?structuredClone(rows[0]??null):structuredClone(rows),error:null}).then(resolve,reject);}catch(e){return Promise.reject(e).then(resolve,reject);}}};return q;}};
 const app=express();app.use(express.json());mountScoreboardRoutes(app,{supabaseAdmin:db,getAuthenticatedUser:async()=>authenticated?{user:{id:'synthetic'}}:{user:null,status:401,error:'No autorizado'},fetchUserRoleRowForAuthUser:async()=>({role:'admin_club',sede_id:roleSede})});
 const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
 const url=`http://127.0.0.1:${server.address().port}/api/scoreboard/partidos/${id}`;
 const patch=body=>fetch(url,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 try{await run({patch,url,marker,original,writes});}finally{await new Promise(resolve=>server.close(resolve));}
}
test('QA734 close persists existing finalizado lifecycle, preserves every result/clock/history field, GET survives reload and retry is idempotent',()=>fixture(async({patch,url,marker,original,writes})=>{
 const body={close_result:true,expected_updated_at:original.updated_at};const response=await patch(body);assert.equal(response.status,200);assert.equal((await response.json()).estado,'finalizado');
 for(const key of Object.keys(original).filter(k=>!['estado','updated_at'].includes(k)))assert.deepEqual(marker[key],original[key],key);
 assert.deepEqual(Object.keys(writes[0]).sort(),['estado','updated_at']);const reread=await fetch(url);assert.equal(reread.status,200);assert.equal((await reread.json()).estado,'finalizado');
 assert.equal((await patch(body)).status,200);assert.equal(writes.length,1);
}));
for(const [label,options,status]of [['unauthenticated',{authenticated:false},401],['foreign venue',{roleSede:5},403],['live',{estado:'en_curso'},409],['pending',{estado:'pendiente'},409],['suspended',{estado:'suspendido'},409],['CAS race',{race:true},409]])test(`QA734 close ${label} performs no write`,()=>fixture(async({patch,original,writes})=>{assert.equal((await patch({close_result:true,expected_updated_at:original.updated_at})).status,status);assert.equal(writes.length,0);},options));
for(const [label,body,status]of [['stale',{close_result:true,expected_updated_at:'old'},409],['no version',{close_result:true},400],['extra score',{close_result:true,expected_updated_at:'2026-12-19T18:00:00.000Z',score_a:40},400],['false',{close_result:false,expected_updated_at:null},400]])test(`QA734 close rejects ${label}`,()=>fixture(async({patch,writes})=>{assert.equal((await patch(body)).status,status);assert.equal(writes.length,0);}));
