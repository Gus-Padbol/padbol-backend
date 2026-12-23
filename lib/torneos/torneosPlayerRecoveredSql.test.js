import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname, resolve} from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const dir = resolve(here, '../../sql/migrations');
const files = readdirSync(dir).filter((name) => /^20261222000[1-8]00_.*\.sql$/.test(name)).sort();
const read = (name) => readFileSync(resolve(dir, name), 'utf8');
const stripComments = (sql) => sql.replace(/--[^\n]*/g, '');
const all = files.map(read).join('\n');
const executable = stripComments(all);

test('recovered SQL originals are materialized with real objects and functions, not stubs', () => {
  assert.equal(files.length, 8);
  for (const table of [
    'torneo_plantillas', 'torneo_calendar_qa', 'torneo_court_holds_qa',
    'torneo_calendar_operations_qa', 'torneo_registration_window_qa',
    'torneo_promotion_config_qa', 'qa_fipa_manual_preparation_tx',
    'torneo_opening_subscription_qa',
  ]) assert.match(all, new RegExp(`create table (?:if not exists )?public\\.${table}`, 'i'), table);
  for (const fn of [
    'proteger_reserva_torneo_calendario_qa', 'proteger_fechas_torneo_calendario_qa',
    'proteger_fixture_torneo_calendario_qa', 'qa_fipa_roster_adds', 'qa_fipa_enrollment_guard',
    'qa_refresh_registration_window', 'qa_registration_open_guard',
  ]) assert.match(all, new RegExp(`create (?:or replace )?function public\\.${fn}`, 'i'), fn);
});

test('qa_refresh_registration_window is the real registration-window function, not a NULL stub', () => {
  const sql = read('20261222000500_torneo_registration_window_qa.sql');
  const start = sql.indexOf('CREATE FUNCTION public.qa_refresh_registration_window');
  assert.ok(start >= 0);
  const body = sql.slice(start);
  assert.match(body, /jsonb_build_object\(/);
  assert.match(body, /permite_inscripcion/);
  assert.match(body, /clock_timestamp\(\)/);
  assert.match(body, /FROM public\.crm_competition_requests_qa/);
  assert.ok(body.length > 1500, 'real function body expected');
  assert.doesNotMatch(body.slice(0, 500), /RETURNS jsonb[^$]*\$\$\s*SELECT NULL/i);
});

test('production adaptations keep real SQL but remove QA-only pretend flags', () => {
  assert.doesNotMatch(executable, /\bqa_only\b/i);
  assert.doesNotMatch(executable, /qa_only\s+boolean/i);
  assert.doesNotMatch(all, /RETURNS trigger[\s\S]*?BEGIN\s+RETURN NULL;\s+END/);
  assert.equal(files.some((name) => name.includes('qa697_fipa_request_withdrawal')), true);
  assert.equal(files.some((name) => name.includes('qa697_tournament_opening_notice')), true);
  assert.equal(files.some((name) => name.includes('tournament_promotion_queue_metadata')), false, 'future delivery module stays excluded');
  assert.equal(files.some((name) => name.includes('qa_fipa_manual_preparation')), true);
});
