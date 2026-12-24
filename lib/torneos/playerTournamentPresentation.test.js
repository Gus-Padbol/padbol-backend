import test from 'node:test';import assert from 'node:assert/strict';
import {decoratePlayerTournamentPresentation as decorate}from './playerTournamentPresentation.js';
test('existing authorized IDs only, public metadata projection and real calendar time',async()=>{let params;const rows=[{id:35,nombre:'A'}];const pool={query:async(sql,p)=>{params=p;assert.match(sql,/where t.id=any/);return{rows:[{id:35,hora_inicio:'10:00:00',foto_url:null,sede_foto_url:'https://example.invalid/photo.jpg',matches_completed:2},{id:999,hora_inicio:'11:00:00'}]};}};assert.deepEqual(await decorate(rows,{pool,runtime:{staging:true}}),[{id:35,nombre:'A',hora_inicio:'10:00',foto_url:null,sede_foto_url:'https://example.invalid/photo.jpg',matches_completed:2}]);assert.deepEqual(params,[[35]]);});
test('production and optional metadata failure preserve existing authorized response',async()=>{const rows=[{id:35}];let calls=0;const pool={query:async()=>{calls++;throw Error('offline')}};assert.equal(await decorate(rows,{pool,runtime:{staging:false}}),rows);assert.equal(calls,0);assert.equal(await decorate(rows,{pool,runtime:{staging:true}}),rows);});


test('already-visible tournament carries only its actual linked venue display name/city even when no reservable public venue exists',async()=>{
 const rows=[{id:43,sede_id:4,nombre:'Torneo propio visible'}],pool={query:async(_sql,params)=>{assert.deepEqual(params,[[43]]);return{rows:[{id:43,sede_id:4,sede_nombre:'Club real existente',sede_ciudad:'Ciudad real',email:'NEVER_DISPLAY',telefono:'NEVER_DISPLAY'},{id:999,sede_id:9,sede_nombre:'Other hidden club'}]};}};
 const result=await decorate(rows,{pool,runtime:{staging:true}});assert.equal(result.length,1);assert.equal(result[0].sede_nombre,'Club real existente');assert.equal(result[0].sede_ciudad,'Ciudad real');assert.ok(!JSON.stringify(result).includes('NEVER_DISPLAY'));assert.ok(!JSON.stringify(result).includes('Other hidden club'));assert.equal(rows[0].sede_nombre,undefined);
});
test('missing or changed venue identity never supplies a guessed or mismatched venue label',async()=>{
 const rows=[{id:43,sede_id:4},{id:21,sede_id:null},{id:35,sede_id:4,sede_nombre:'Already supplied label'}],pool={query:async()=>({rows:[{id:43,sede_id:9,sede_nombre:'MISMATCHED'},{id:21,sede_id:4,sede_nombre:'NO_LINK'},{id:35,sede_id:9,sede_nombre:'MISMATCHED'}]})};
 const result=await decorate(rows,{pool,runtime:{staging:true}});assert.ok(!JSON.stringify(result).includes('MISMATCHED'));assert.ok(!JSON.stringify(result).includes('NO_LINK'));assert.equal(result[2].sede_nombre,'Already supplied label');
});
