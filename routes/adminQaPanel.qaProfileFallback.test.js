import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGlobalAdminAnalytics } from './adminQaPanel.js';

function query(rows, failProfileColumn = false) {
  let selected = '';
  const response = { data: rows, error: null };
  return {
    select(columns) {
      selected = columns;
      if (failProfileColumn && /(^|,)es_prueba(,|$)/.test(columns)) {
        return { then: (resolve, reject) => Promise.resolve({ data: null, error: { message: 'column jugadores_perfil.es_prueba does not exist' } }).then(resolve, reject) };
      }
      return this;
    },
    order() { return this; }, in() { return this; }, eq() { return this; },
    then(resolve, reject) { return Promise.resolve(response).then(resolve, reject); },
  };
}

test('analytics legado tolera QA sin jugadores_perfil.es_prueba sin fabricar 0', async () => {
  const profiles = [
    { id: 1, created_at: '2026-10-02T10:00:00Z' },
    { id: 2, created_at: '2026-09-02T10:00:00Z' },
  ];
  const db = { from(table) { return query(table === 'jugadores_perfil' ? profiles : [], table === 'jugadores_perfil'); } };
  const result = await buildGlobalAdminAnalytics(db, new Date('2026-10-07T12:00:00Z'));
  assert.equal(result.jugadores_registrados_total, 2);
  assert.equal(result.jugadores_nuevos_este_mes, 1);
});

test('analytics legado conserva exclusión es_prueba cuando la columna existe', async () => {
  const profiles = [
    { id: 1, es_prueba: true, created_at: '2026-10-02T10:00:00Z' },
    { id: 2, es_prueba: false, created_at: '2026-10-03T10:00:00Z' },
  ];
  const db = { from(table) { return query(table === 'jugadores_perfil' ? profiles : []); } };
  const result = await buildGlobalAdminAnalytics(db, new Date('2026-10-15T12:00:00Z'));
  assert.equal(result.jugadores_registrados_total, 1);
});
