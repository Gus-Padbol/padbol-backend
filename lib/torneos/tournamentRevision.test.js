import test from 'node:test';
import assert from 'node:assert/strict';
import { assertTournamentRevision } from './tournamentRevision.js';
test('legacy requests preserve their existing writer behavior',()=>{assert.doesNotThrow(()=>assertTournamentRevision({updated_at:'new'},{}));});
test('current expected revision is accepted without mutating the event or input',()=>{const row=Object.freeze({updated_at:'2026-12-17T15:00:00Z'}),body=Object.freeze({expected_updated_at:row.updated_at});assert.doesNotThrow(()=>assertTournamentRevision(row,body));});
test('a concurrent change between client GET and server read is rejected',()=>{assert.throws(()=>assertTournamentRevision({updated_at:'new'},{expected_updated_at:'old'}),{status:409,code:'TORNEO_CHANGED_RETRY'});});
test('null initial revision matches only a still-null revision',()=>{assert.doesNotThrow(()=>assertTournamentRevision({updated_at:null},{expected_updated_at:null}));assert.throws(()=>assertTournamentRevision({updated_at:'new'},{expected_updated_at:null}),{status:409});});
test('invalid revisions cannot fall back to an unconditional edit',()=>{for(const value of [undefined,'',12,{},[]])assert.throws(()=>assertTournamentRevision({updated_at:'new'},{expected_updated_at:value}),{status:400});});
