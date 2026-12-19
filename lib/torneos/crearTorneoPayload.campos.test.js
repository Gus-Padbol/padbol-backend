import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCrearTorneoPayload } from './crearTorneoPayload.js';

const base = {
  nombre: 'Torneo QA',
  sede_id: 7,
  deporte: 'padbol',
  formato_equipo: 'dobles',
  modalidad_plantel: 'dobles',
  fecha_inicio: '2027-03-12',
  fecha_fin: '2027-03-14',
  cantidad_equipos: 16,
};

const legacyKeys = [
  'cantidad_equipos', 'created_by', 'cupos_maximos', 'deporte', 'es_multisede',
  'estado', 'fecha_apertura_inscripcion', 'fecha_fin', 'fecha_inicio',
  'formato_equipo', 'inscripcion_monto', 'modalidad_plantel', 'nombre',
  'nivel_torneo', 'premios_descripcion', 'sede_id', 'tipo_torneo',
];

// Payload shape emitted by the real TorneoCrear caller for grupos_knockout.
const callerGroupBody = {
  ...base,
  nivel_torneo: 'club_no_oficial',
  categoria: 'Libre',
  tipo_competencia: 'masculino',
  categoria_edad: 'open',
  tipo_torneo: 'grupos_knockout',
  estado: 'proximo',
  es_multisede: false,
  inscripcion_monto: '',
  inscripcion_moneda: 'ARS',
  premios_descripcion: '',
  cupos_maximos: '',
  horas_revelar_equipos: '48',
  equipos_por_grupo: '4',
  clasificados_por_grupo: '2',
  mejores_terceros_clasificados: '0',
  fecha_apertura_inscripcion: '',
};

const callerGroupPayload = (extra = {}) => buildCrearTorneoPayload({ ...callerGroupBody, ...extra }, 'actor');

const payload = (extra = {}) => buildCrearTorneoPayload({ ...base, ...extra }, 'actor');

test('omitted design fields keep the exact legacy payload and let DB defaults apply', () => {
  const p = payload();
  assert.deepEqual(Object.keys(p).sort(), [...legacyKeys].sort());
  assert.equal(Object.hasOwn(p, 'categoria'), false);
  assert.equal(Object.hasOwn(p, 'categoria_edad'), false);
  assert.equal(Object.hasOwn(p, 'equipos_por_grupo'), false);
  assert.equal(Object.hasOwn(p, 'clasificados_por_grupo'), false);
  assert.equal(Object.hasOwn(p, 'mejores_terceros_clasificados'), false);
});

test('persists category and age category when the client sends valid values', () => {
  const p = payload({ categoria: '1ra', categoria_edad: 'u15' });
  assert.equal(p.categoria, '1ra');
  assert.equal(p.categoria_edad, 'u15');
  assert.equal(payload({categoria:'Elite'}).categoria,'Elite');
});

test('QA741 division preserves the canonical field and rejects invalid types without changing omitted callers',()=>{
 for(const division of ['masculino','femenino','mixto'])assert.equal(payload({tipo_competencia:division}).tipo_competencia,division);
 for(const omitted of [undefined,null,'','  '])assert.equal(Object.hasOwn(payload({tipo_competencia:omitted}),'tipo_competencia'),false);
 for(const value of ['otro','Femenino',true,1,[],{}])assert.throws(()=>payload({tipo_competencia:value}),{status:400,code:'TOURNAMENT_DIVISION_INVALID'});
 assert.equal(callerGroupPayload().tipo_competencia,'masculino');
});

test('empty category/age are omitted, not defaulted or backfilled', () => {
  const p = payload({ categoria: '  ', categoria_edad: '' });
  assert.equal(Object.hasOwn(p, 'categoria'), false);
  assert.equal(Object.hasOwn(p, 'categoria_edad'), false);
});

test('rejects unknown category and age enums before persistence', () => {
  assert.throws(() => payload({ categoria: 'Otra' }), (e) => e.status === 400 && e.code === 'TOURNAMENT_CATEGORY_INVALID');
  assert.throws(() => payload({ categoria_edad: 'u19' }), (e) => e.status === 400 && e.code === 'TOURNAMENT_AGE_CATEGORY_INVALID');
});

test('real caller payload for grupos_knockout persists the three fields as integers', () => {
  const p = callerGroupPayload();
  assert.equal(p.categoria, 'Libre');
  assert.equal(p.categoria_edad, 'open');
  assert.equal(p.equipos_por_grupo, 4);
  assert.equal(p.clasificados_por_grupo, 2);
  assert.equal(p.mejores_terceros_clasificados, 0);
});

test('rejects boolean, array and object values for category/age enums', () => {
  for (const value of [true, false, ['Libre'], { value: 'Libre' }, 1]) {
    assert.throws(() => callerGroupPayload({ categoria: value }), (e) => e.status === 400 && e.code === 'TOURNAMENT_CATEGORY_INVALID');
  }
  for (const value of [true, false, ['open'], { value: 'open' }, 1]) {
    assert.throws(() => callerGroupPayload({ categoria_edad: value }), (e) => e.status === 400 && e.code === 'TOURNAMENT_AGE_CATEGORY_INVALID');
  }
});

test('rejects boolean, array, object and fractional values for group integers', () => {
  const invalid = [true, false, ['4'], { value: 4 }, 4.5];
  for (const value of invalid) {
    assert.throws(() => callerGroupPayload({ equipos_por_grupo: value }), (e) => e.status === 400 && e.code === 'TOURNAMENT_GROUP_FIELDS_INVALID');
  }
  for (const value of [true, [], {}, 1.5]) {
    assert.throws(() => callerGroupPayload({ clasificados_por_grupo: value }), (e) => e.status === 400 && e.code === 'TOURNAMENT_GROUP_FIELDS_INVALID');
  }
  for (const value of [true, [0], { value: 0 }, -1]) {
    assert.throws(() => callerGroupPayload({ mejores_terceros_clasificados: value }), (e) => e.status === 400 && e.code === 'TOURNAMENT_GROUP_FIELDS_INVALID');
  }
});

test('omitted/null/empty values remain omitted without invented defaults', () => {
  const nulls = callerGroupPayload({ categoria: null, categoria_edad: null, equipos_por_grupo: null, clasificados_por_grupo: null, mejores_terceros_clasificados: null });
  for (const key of ['categoria', 'categoria_edad', 'equipos_por_grupo', 'clasificados_por_grupo', 'mejores_terceros_clasificados']) {
    assert.equal(Object.hasOwn(nulls, key), false);
  }
  const empties = callerGroupPayload({ categoria: '', categoria_edad: ' ', equipos_por_grupo: '', clasificados_por_grupo: ' ', mejores_terceros_clasificados: '' });
  for (const key of ['categoria', 'categoria_edad', 'equipos_por_grupo', 'clasificados_por_grupo', 'mejores_terceros_clasificados']) {
    assert.equal(Object.hasOwn(empties, key), false);
  }
});

test('rejects group fields outside grupos_knockout or incomplete/invalid relations', () => {
  assert.throws(
    () => payload({ tipo_torneo: 'round_robin', equipos_por_grupo: 4, clasificados_por_grupo: 2, mejores_terceros_clasificados: 0 }),
    (e) => e.status === 400 && e.code === 'TOURNAMENT_GROUP_FORMAT_INVALID',
  );
  assert.throws(
    () => payload({ tipo_torneo: 'grupos_knockout', equipos_por_grupo: 4, clasificados_por_grupo: 2 }),
    (e) => e.status === 400 && e.code === 'TOURNAMENT_GROUP_FIELDS_INVALID',
  );
  assert.throws(
    () => payload({ tipo_torneo: 'grupos_knockout', equipos_por_grupo: 3, clasificados_por_grupo: 4, mejores_terceros_clasificados: 0 }),
    (e) => e.status === 400 && e.code === 'TOURNAMENT_GROUP_FIELDS_INVALID',
  );
  assert.throws(
    () => payload({ tipo_torneo: 'grupos_knockout', equipos_por_grupo: 4, clasificados_por_grupo: 2, mejores_terceros_clasificados: -1 }),
    (e) => e.status === 400 && e.code === 'TOURNAMENT_GROUP_FIELDS_INVALID',
  );
});

test('unknown keys and client state do not enter the payload', () => {
  const p = payload({ categoria: 'Mixto', es_prueba: true, estado: 'abierto', campo_inventado: 'x' });
  assert.equal(p.categoria, 'Mixto');
  assert.equal(p.estado, 'planificacion');
  assert.equal(Object.hasOwn(p, 'es_prueba'), false);
  assert.equal(Object.hasOwn(p, 'campo_inventado'), false);
});
