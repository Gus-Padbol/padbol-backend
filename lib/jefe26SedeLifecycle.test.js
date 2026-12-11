import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {selectWithAltaLifecycle,canEditSedeAlta} from './jefe26SedeLifecycle.js';
import {canReadQaCatalogRow} from './qaCatalogVisibility.js';
import {resolveSedesPermitidasPorScope} from './adminTerritorialScope.js';
const env={BACKEND_RUNTIME_MODE:'staging',ALTA_SEDE_ENABLED:'true'};
const now=new Date('2026-12-11T12:00:00Z');
const rows=[{id:1,pais:'Argentina',alta_estado:null},{id:2,pais:'Argentina',alta_estado:'revocada'},
  {id:3,pais:'Argentina',alta_estado:'provisoria',provisoria_hasta:'2026-12-10T00:00:00Z'},
  {id:4,pais:'Argentina',alta_estado:'provisoria',provisoria_hasta:'2026-12-12T00:00:00Z'}];
function db(organization='activa') {return {from(table){let data=table==='sedes'?[...rows]:table==='organizaciones'?[{id:'org',estado:organization}]:[{organizacion_id:'org',sede_id:2}];const q={select(){return q;},eq(k,v){data=data.filter(r=>r[k]===v);return q;},in(k,v){data=data.filter(r=>v.includes(r[k]));return q;},maybeSingle:async()=>({data:data[0]||null,error:null}),then(a,b){return Promise.resolve({data,error:null}).then(a,b);}};return q;}};}
test('disabled/unset/nonQA mode select stays byte-for-byte unchanged; enabled includes raw lifecycle before DTO',()=>{
  const base='id, nombre, precio_60min';
  for(const settings of [{},{ALTA_SEDE_ENABLED:'false'},{ALTA_SEDE_ENABLED:'true',BACKEND_RUNTIME_MODE:'production'}])assert.equal(selectWithAltaLifecycle(base,settings),base);
  const select=selectWithAltaLifecycle(base,env);for(const column of ['alta_estado','provisoria_hasta','tipo_sede','licencia_activa'])assert.ok(select.includes(column));
  assert.equal(selectWithAltaLifecycle(select,env),select);
});
test('request-time select observes flags loaded AFTER module import and safe DTO strips raw guard data',()=>{
  const url=new URL('../utils/sedePublicSelect.js',import.meta.url).href;
  const helperUrl=new URL('./jefe26SedeLifecycle.js',import.meta.url).href;
  for(const enabled of [false,true]) {
    const program=`import {SEDE_APP_SELECT,SEDE_PUBLIC_COLUMNS,pickPublicSedeRow} from ${JSON.stringify(url)};import {selectWithAltaLifecycle} from ${JSON.stringify(helperUrl)};process.env.BACKEND_RUNTIME_MODE='staging';process.env.ALTA_SEDE_ENABLED=${JSON.stringify(String(enabled))};console.log(JSON.stringify({select:selectWithAltaLifecycle(SEDE_APP_SELECT),base:SEDE_PUBLIC_COLUMNS.filter(column=>column!=='tipo_sede').join(', '),dto:pickPublicSedeRow({id:1,nombre:'Club',tipo_sede:'reservable',alta_estado:'provisoria',titular_email:'private@example.test',idempotency_key:'private'})}));`;
    const data=JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',program],{encoding:'utf8',env:{...process.env,ALTA_SEDE_ENABLED:'false'}}));
    assert.equal(data.select.includes('alta_estado'),enabled);
    if(!enabled)assert.equal(data.select,data.base);
    assert.deepEqual(data.dto,{id:1,nombre:'Club',tipo_sede:'reservable'});
  }
});
test('enabled public catalog excludes expired/revoked raw rows before projection, disabled retains legacy path',()=>{
  assert.deepEqual(rows.filter(row=>canReadQaCatalogRow(row,null,{env,now})).map(r=>r.id),[1,4]);
  assert.deepEqual(rows.filter(row=>canReadQaCatalogRow(row,null,{env:{},now})).map(r=>r.id),[1,2,3,4]);
});
test('scoped admin lifecycle filter preserves exact activeorganization policy and global review',async()=>{
  assert.deepEqual((await resolveSedesPermitidasPorScope(db(),{alcance:'sede',sedeId:2},{env,now})).sedes,[]);
  assert.deepEqual((await resolveSedesPermitidasPorScope(db(),{rol:'admin_nacional',alcance:'pais',pais:'Argentina'},{env,now})).sedes.map(r=>r.id),[1,4]);
  assert.deepEqual((await resolveSedesPermitidasPorScope(db(),{alcance:'organizacion',organizacionId:'org'},{env,now})).sedes,[]);
  assert.deepEqual((await resolveSedesPermitidasPorScope(db('inactiva'),{alcance:'organizacion',organizacionId:'org'},{env:{},now})).sedes,[]);
  assert.equal((await resolveSedesPermitidasPorScope(db(),{superA:true},{env,now})).sedes.length,4);
  assert.equal((await resolveSedesPermitidasPorScope(db(),{alcance:'sede',sedeId:2},{env:{},now})).sedes.length,1);
});
test('profile edit helper denies blocked venues and does not query unmigrated schema when disabled',async()=>{
  assert.equal(await canEditSedeAlta({supabaseAdmin:db(),sedeId:2,env,now}),false);
  assert.equal(await canEditSedeAlta({supabaseAdmin:db(),sedeId:4,env,now}),true);
  assert.equal(await canEditSedeAlta({supabaseAdmin:{from(){throw Error('must not query');}},sedeId:2,env:{},now}),true);
});
