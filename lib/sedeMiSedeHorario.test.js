import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMiSedeSchedule, normalizeMiSedeSpecialDays, storedHorarioShape } from '../routes/sedeMiSedeHorario.js';

test('MiSede schedule normalizes current UI shape and rejects malformed intervals/days', () => {
  const schedule=[{id:'g1',dias:[1,2,3],franjas:[{desde:'08:00',hasta:'12:00'},{desde:'18:00',hasta:'22:00'}]}];
  assert.deepEqual(normalizeMiSedeSchedule(schedule),schedule);
  for(const invalid of [[{dias:[1,1],franjas:[{desde:'08:00',hasta:'12:00'}]}],[{dias:[1],franjas:[]}],[{dias:[1],franjas:[{desde:'08:00',hasta:'08:00'}]}],[{dias:[7],franjas:[{desde:'08:00',hasta:'12:00'}]}]]) assert.equal(normalizeMiSedeSchedule(invalid),null);
});
test('MiSede special days require valid unique civil dates and closed days carry no intervals', () => {
  assert.equal(normalizeMiSedeSpecialDays([{fecha:'2026-12-24',cerrado:true}])[0].cerrado,true);
  assert.equal(normalizeMiSedeSpecialDays([{fecha:'2026-02-30',cerrado:true}]),null);
  assert.equal(normalizeMiSedeSpecialDays([{fecha:'2026-12-24',cerrado:true},{fecha:'2026-12-24',cerrado:true}]),null);
  assert.equal(normalizeMiSedeSpecialDays([{fecha:'2026-12-24',cerrado:false,franjas:[]}]),null);
});
test('legacy venue schedule is read without rewriting or inventing intervals', () => {
  assert.deepEqual(storedHorarioShape({version:1,schedule:[],specialDays:[]}),{version:1,schedule:[],specialDays:[]});
  const legacy={lunes:'08:00-22:00'};
  assert.deepEqual(storedHorarioShape(legacy),{version:1,schedule:[],specialDays:[],legacy});
});
