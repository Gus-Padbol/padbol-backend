import test from 'node:test';
import assert from 'node:assert/strict';
import {mountSedesProfileRoutes} from './sedesProfile.js';

test('venue profile starts court catalog and cover enrichment together after authorization', async () => {
  const sede = {id: 7, nombre: 'Sede QA', es_prueba: false, cantidad_canchas: 1, deportes_disponibles: ['padbol'], foto_portada: 'https://legacy.example/cover',latitud:-34.92,longitud:-57.95};
  let releaseCanchas;
  const canchasGate = new Promise((resolve) => { releaseCanchas = resolve; });
  let coverStarted = false;

  const supabase = {
    from(table) {
      assert.equal(table, 'sedes');
      return {select(){return this;}, eq(){return this;}, maybeSingle:async()=>({data:sede,error:null})};
    },
  };
  const supabaseAdmin = {
    from(table) {
      if (table === 'canchas') return {select(){return this;}, in(){return this;}, order:()=>canchasGate};
      if (table === 'hub_deporte_config') return {select(){return this;}, eq(){return this;}, limit(){return this;}, maybeSingle:async()=>({data:null,error:null})};
      throw new Error('unexpected table ' + table);
    },
  };
  let handler;
  mountSedesProfileRoutes({get(path, fn){if (path === '/api/sedes/:id/perfil') handler = fn;}, patch(){}, put(){}, post(){}, delete(){}}, {
    supabase, supabaseAdmin, qaCatalogAudience:async()=>null,
    getAuthenticatedUser:async()=>({user:null}), fetchUserRoleRowForAuthUser:async()=>null,
    decorateVisibleSedeCovers:async(rows)=>{coverStarted=true;return rows.map(row=>({...row,foto_portada:'https://signed.example/cover',cover_qa_expires_in:300}));},
    readManualVenueLocation:async id=>{assert.equal(id,7);return{latitud:-34.92,longitud:-57.95,indicaciones:'Entrada QA'};},
  });
  const res = {code:200, set(){}, status(code){this.code=code;return this;}, json(body){this.body=body;return this;}};
  const pending = handler({params:{id:'7'}}, res);
  await new Promise((resolve) => setImmediate(resolve));
  // If cover waited for the court query, this gate would never let it start.
  assert.equal(coverStarted, true);
  releaseCanchas({data:[{id:1,sede_id:7,nombre:'Court QA',deporte:'tenis',estado:'activa',numero:1}], error:null});
  await pending;
  assert.equal(res.code, 200);
  assert.equal(res.body.foto_portada, 'https://signed.example/cover');
  assert.equal(res.body.sede.canchas_activas.length, 1);
  assert.deepEqual(res.body.sede.deportes_disponibles, ['tenis']);
  assert.deepEqual(res.body.ubicacion_manual,{latitud:-34.92,longitud:-57.95,indicaciones:'Entrada QA'});
});
