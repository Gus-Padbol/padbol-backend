import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {buildCrearTorneoPayload} from './crearTorneoPayload.js';
const source=fs.readFileSync(new URL('../../server.js',import.meta.url),'utf8');
const route=source.slice(source.indexOf("app.post('/api/torneos',"),source.indexOf("app.get('/api/torneos',"));
const body={nombre:'QA',sede_id:4,deporte:'padbol',continente_sede:'america',fecha_inicio:'2027-03-12',fecha_fin:'2027-03-12'};
function setup({allowed=true,testVenue=true}={}){let handler,written;const db={from(table){if(table==='sedes')return{select(){return this},eq(){return this},maybeSingle:async()=>({data:{id:4,es_prueba:testVenue}})};return{insert(rows){written=rows[0];return this},select:async()=>({data:[written]})}}};vm.runInNewContext(route,{app:{post(path,fn){handler=fn}},requireTorneoAdminForSede:async()=>allowed?{user:{id:'actor'}}:null,buildCrearTorneoPayload,supabaseAdmin:db,sendHttpError(res,e){res.status(e.status||500).json({error:e.message})}});const res={statusCode:200,status(n){this.statusCode=n;return this},json(data){this.body=data;return this}};return{handler,res,written:()=>written};}
test('venue test status is inherited, never forged by caller',async()=>{for(const testVenue of [true,false]){const f=setup({testVenue});await f.handler({body:{...body,es_prueba:!testVenue}},f.res);assert.equal(f.res.statusCode,200);assert.equal(f.written().es_prueba,testVenue);assert.equal(f.written().continente_sede,'america');}});
test('missing continent returns actionable validation before insert',async()=>{const f=setup();await f.handler({body:{...body,continente_sede:''}},f.res);assert.equal(f.res.statusCode,400);assert.equal(f.res.body.code,'TOURNAMENT_CONTINENT_REQUIRED');assert.equal(f.written(),undefined);});
test('invalid continent and unauthorized venue never insert',async()=>{const f=setup();await f.handler({body:{...body,continente_sede:'unknown'}},f.res);assert.equal(f.res.statusCode,400);assert.equal(f.written(),undefined);const denied=setup({allowed:false});await denied.handler({body},denied.res);assert.equal(denied.written(),undefined);});
