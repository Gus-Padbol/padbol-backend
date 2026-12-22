import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveStoredMiSedePeakPrice } from './miSedeSettingsPricing.js';
import { PRODUCTION_IDENTITY } from './playerSedeProductionGate.js';

const prod={BACKEND_RUNTIME_MODE:'production',PLAYER_SEDE_PRODUCTION_ENABLED:'true',SUPABASE_URL:`https://${PRODUCTION_IDENTITY.project_ref}.supabase.co`,RENDER_SERVICE_ID:PRODUCTION_IDENTITY.service_id,RENDER_EXTERNAL_URL:PRODUCTION_IDENTITY.api_origin,RENDER_GIT_COMMIT:'a'.repeat(40)};
const baseOptions={sedeId:4,slotInicio:'2026-12-15T18:00',timezone:'America/Argentina/Buenos_Aires',deporte:'padbol',duracion:30};
function dbWith(config){
 let reads=0;
 const db={from(table){reads++;const q={select(){return q;},eq(){return q;},maybeSingle:async()=>({data:config,error:null})};return q;}};
 return {db,reads:()=>reads};
}
test('production MiSede peak price uses stored revision only with the explicit fixed-identity gate', async()=>{
 const {db,reads}=dbWith({revision:3,settings:{pico:{activo:true,desde:'18:00',hasta:'22:00',precios:{padbol:{30:12345}}}}});
 const result=await resolveStoredMiSedePeakPrice(db,{...baseOptions,env:prod});
 assert.deepEqual(result,{precio:12345,settings_revision:3});assert.equal(reads(),1);
});
test('production gate off never reads or invents a peak price', async()=>{
 const {db,reads}=dbWith({revision:3,settings:{pico:{activo:true,desde:'18:00',hasta:'22:00',precios:{padbol:{30:12345}}}}});
 assert.equal(await resolveStoredMiSedePeakPrice(db,{...baseOptions,env:{...prod,PLAYER_SEDE_PRODUCTION_ENABLED:'false'}}),null);
 assert.equal(reads(),0);
});
test('checkout base-price modules carry the production peak hook without replacing legacy fallback', async()=>{
 const {readFile}=await import('node:fs/promises');
 for (const file of ['../src/pricing/resolveReservaBasePrice.js','../src/pricing/resolveReservaBasePriceV2.js']) {
  const source=await readFile(new URL(file,import.meta.url),'utf8');
  assert.match(source,/resolveStoredMiSedePeakPrice/);
  assert.match(source,/mi_sede_peak/);
  assert.match(source,/franjas_precio|resolveFranjaPrecio/);
 }
});
