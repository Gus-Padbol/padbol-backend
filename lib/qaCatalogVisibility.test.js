import test from 'node:test';
import assert from 'node:assert/strict';
import {canReadQaCatalogRow,pickPlayerSedeSummary} from './qaCatalogVisibility.js';
test('public and players cannot browse QA while authorized scoped operator keeps test access',()=>{
 const event={id:39,sede_id:8,es_prueba:true};
 for(const audience of [null,{role:{rol:'jugador'}},{role:{rol:'admin_club',sede_id:7}}])assert.equal(canReadQaCatalogRow(event,audience),false);
 assert.equal(canReadQaCatalogRow(event,{role:{rol:'super_admin'}}),true);
 assert.equal(canReadQaCatalogRow(event,{role:{rol:'admin_club',sede_id:8}}),true);
 assert.equal(canReadQaCatalogRow({id:8,es_prueba:true},{role:{rol:'admin_club',sede_id:8}}),true);
 assert.equal(canReadQaCatalogRow({id:1},null),true);
 assert.equal(canReadQaCatalogRow({id:8,sede_id:null,es_prueba:true},{role:{rol:'admin_club',sede_id:8}}),false);
});
test('player catalog omits operational configuration without losing booking prices/court catalog',()=>{
 assert.deepEqual(pickPlayerSedeSummary({id:7,precio_60min:0,deportes_disponibles:['padbol'],mercadopago_configurado:true,stripe_configurado:true,pago_manual_instrucciones:'private',surge_precio_minimo:12,surge_precio_maximo:50,es_prueba:false}),{id:7,precio_60min:0,deportes_disponibles:['padbol']});
});

test('assigned fixture viewer has public venue read only on the exact QA host',()=>{
 const env={BACKEND_RUNTIME_MODE:'staging',STAGING_SUPABASE_PROJECT_REF:'vxikhdulhuvghfqeutnp',SUPABASE_URL:'https://vxikhdulhuvghfqeutnp.supabase.co',RENDER_SERVICE_ID:'srv-dahbs0dbedkc73a0kf4g',QA_PLAYER_CATALOG_SCOPES:JSON.stringify({fixture:[4]})};
 const audience={user:{id:'fixture'},role:{rol:'jugador'}};const row={id:4,es_prueba:true};
 assert.equal(canReadQaCatalogRow(row,audience,{env}),true);
 for(const other of [null,{user:{id:'other'},role:{rol:'jugador'}}])assert.equal(canReadQaCatalogRow(row,other,{env}),false);
 assert.equal(canReadQaCatalogRow({...row,id:5},audience,{env}),false);
 assert.equal(canReadQaCatalogRow({id:32,sede_id:4,es_prueba:true},audience,{env}),true);
 assert.equal(canReadQaCatalogRow({id:32,sede_id:5,es_prueba:true},audience,{env}),false);
 assert.equal(canReadQaCatalogRow({id:32,sede_id:4,es_prueba:true},{user:{id:'other'},role:{rol:'jugador'}},{env}),false);
 for(const key of ['BACKEND_RUNTIME_MODE','STAGING_SUPABASE_PROJECT_REF','SUPABASE_URL','RENDER_SERVICE_ID'])assert.equal(canReadQaCatalogRow(row,audience,{env:{...env,[key]:'other'}}),false);
 assert.equal(canReadQaCatalogRow(row,audience,{env:{...env,QA_PLAYER_CATALOG_SCOPES:'invalid'}}),false);
});
