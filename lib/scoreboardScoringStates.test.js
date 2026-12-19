import test from 'node:test';
import assert from 'node:assert/strict';
import {assertScoreboardScoringActive,assertScoreboardUndoAllowed} from '../src/scoreboard/scoreboardControlAuth.js';
test('puntuación y deshacer solo con partido iniciado y reloj activo', () => {
 for (const partido of [
  {estado:'pendiente',cronometro_inicio:null},
  {estado:'en_curso',cronometro_inicio:null},
  {estado:'en_curso',cronometro_inicio:'2026-10-22T10:00:00Z',cronometro_pausado:true},
  {estado:'suspendido',cronometro_inicio:'2026-10-22T10:00:00Z'},
  {estado:'terminado',cronometro_inicio:'2026-10-22T10:00:00Z'},
 ]) assert.throws(()=>assertScoreboardScoringActive(partido));
 assert.doesNotThrow(()=>assertScoreboardScoringActive({estado:'en_curso',cronometro_inicio:'2026-10-22T10:00:00Z',cronometro_pausado:false}));
});

test('final undo is allowed only for a finished venue/free marker without tournament sync state', () => {
 const finished={estado:'terminado',cronometro_inicio:null,cronometro_pausado:true,cronometro_segundos:31,score_a:0,score_b:0,games_a:6,games_b:0,sets_a:1,sets_b:0,historial_puntos:[{score_a_antes:40}]};
 assert.doesNotThrow(()=>assertScoreboardUndoAllowed(finished));
 assert.doesNotThrow(()=>assertScoreboardUndoAllowed({...finished,estado:'finalizado'}));
 for (const unsafe of [
  {...finished,partido_abierto_id:30},
  {...finished,reserva_id:40},
  {...finished,partido_torneo_id:20},
  {...finished,torneo_id:10},
  {...finished,sync_torneo_status:'synced'},
  {...finished,synced_to_torneo_at:'2026-10-22T10:00:00.000Z'},
  {...finished,partido_torneo_id:20,sync_torneo_status:'pending'},
 ]) assert.throws(()=>assertScoreboardUndoAllowed(unsafe), error => error.status === 409 && /no se puede deshacer/i.test(error.message));
 // Existing non-final guard remains strict: no undo while paused/not started.
 for (const active of [
  {estado:'en_curso',cronometro_inicio:null},
  {estado:'en_curso',cronometro_inicio:'2026-10-22T10:00:00Z',cronometro_pausado:true},
  {estado:'suspendido',cronometro_inicio:'2026-10-22T10:00:00Z'},
 ]) assert.throws(()=>assertScoreboardUndoAllowed(active));
 assert.doesNotThrow(()=>assertScoreboardUndoAllowed({estado:'en_curso',cronometro_inicio:'2026-10-22T10:00:00Z',cronometro_pausado:false}));
});
