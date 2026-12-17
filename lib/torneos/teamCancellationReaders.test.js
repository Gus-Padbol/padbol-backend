import test from 'node:test';
import assert from 'node:assert/strict';
import {mapTournamentTeamReadRow} from '../dto/tournamentScopedTeams.js';
import {decidirPayloadEquipos} from '../torneoEquiposRead.js';
import {buildClasificacion} from './clasificacionService.js';
import {startPlannedTournament} from '../../routes/tournamentPlanning.js';

const active = {id: 21, nombre: 'Activo', creador_id: 'b', jugadores: [{nombre: 'Uno', participante_id: 'p1'},{nombre: 'Dos', participante_id: 'p2'}], inscripcion_estado: 'confirmado'};
const cancelled = {id: 20, nombre: 'Cancelado', creador_id: 'a', jugadores: [], inscripcion_estado: 'confirmado', cancelado_at: '2026-12-17T00:00:00Z'};

test('public team readback drops only the cancelled marker and its decision queue', () => {
  assert.equal(mapTournamentTeamReadRow(cancelled), null);
  assert.equal(mapTournamentTeamReadRow(active).id, 21);
  const rows = [mapTournamentTeamReadRow(cancelled), mapTournamentTeamReadRow(active)];
  assert.deepEqual(decidirPayloadEquipos({result: rows, audience: null, enrollmentAdmin: false, gate: {reason: 'normal', allowed: true}, capitanIds: []}).map(e => e.id), [21]);
  assert.deepEqual(decidirPayloadEquipos({result: [cancelled, active], audience: null, enrollmentAdmin: true, gate: {reason: 'admin', allowed: true}, capitanIds: []}).map(e => e.id), [21]);
});

test('classification and fixture start use only active teams', async () => {
  const clubs = [cancelled, active, {...active, id: 22, nombre: 'Activo 2'}];
  const classification = buildClasificacion({equipos: clubs, partidos: [], tipoTorneo: 'round_robin'});
  assert.deepEqual(classification.general.map(row => row.equipo_id).sort((a,b) => a-b), [21, 22]);
  let sent;
  const db = {rpc: async (name, body) => {sent = {name, body}; return {data: {ok: true, estado: 'en_curso', torneo_id: 10}, error: null};}};
  await startPlannedTournament(db, {torneo: {id: 10, modalidad_plantel: 'dobles', formato_equipo: 'dobles'}, equipos: clubs, actorId: 'a'});
  assert.equal(sent.name, 'iniciar_torneo_planificado');
  assert.deepEqual(sent.body.p_roster.map(row => row.id), [21, 22]);
});
