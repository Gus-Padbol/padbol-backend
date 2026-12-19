import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeTorneoPlantillaConfig as normalize,torneoPlantillaConfigFromRow as fromRow,hashTorneoPlantillaPayload as hash} from './torneoPlantillaConfig.js';
test('templates reject dates, identity, participants, payments and results',()=>{for(const key of ['nombre','fecha_inicio','fecha_fin','participants','pagos','resultados','created_by','sede_id','FIPA'])assert.throws(()=>normalize({deporte:'padbol',[key]:'unexpected'}),e=>e.code==='TEMPLATE_CONFIG_FIELD_UNKNOWN');});
test('repeat excludes identity and dates and ignores stale group fields for round robin',()=>{assert.deepEqual(fromRow({id:7,nombre:'Do not copy',fecha_inicio:'2020-01-01',sede_id:4,deporte:'padbol',tipo_torneo:'round_robin',equipos_por_grupo:4,clasificados_por_grupo:2,mejores_terceros_clasificados:0,inscripcion_monto:0}),{deporte:'padbol',tipo_torneo:'round_robin',inscripcion_monto:0});});
test('group configuration preserves zero and rejects incomplete or impossible advancement',()=>{const cfg={tipo_torneo:'grupos_knockout',equipos_por_grupo:4,clasificados_por_grupo:2,mejores_terceros_clasificados:0,inscripcion_monto:0};assert.deepEqual(normalize(cfg),cfg);assert.throws(()=>normalize({...cfg,clasificados_por_grupo:5}));assert.throws(()=>normalize({tipo_torneo:'grupos_knockout',equipos_por_grupo:4}));});
test('payload hash ignores object ordering but separates changed content',()=>{assert.equal(hash('Cup',{deporte:'padbol',inscripcion_monto:0}),hash('Cup',{inscripcion_monto:0,deporte:'padbol'}));assert.notEqual(hash('Cup',{deporte:'padbol'}),hash('Other',{deporte:'padbol'}));});
test('QA741 repeat retains canonical division without identity, dates or human data',()=>{
 assert.deepEqual(fromRow({id:741,nombre:'Do not copy',fecha_inicio:'2027-01-01',tipo_competencia:'femenino',categoria:'Elite',categoria_edad:'open'}),{categoria:'Elite',tipo_competencia:'femenino',categoria_edad:'open'});
 assert.throws(()=>normalize({tipo_competencia:'invalid'}),{code:'TEMPLATE_CONFIG_INVALID'});
});
