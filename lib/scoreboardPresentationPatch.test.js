import test from 'node:test';
import assert from 'node:assert/strict';
import {pickScoreboardPresentationPatch} from '../src/scoreboard/scoreboardPresentationPatch.js';
test('display patch accepts real boolean and bounded reason without unrelated fields',()=>{
 assert.deepEqual(pickScoreboardPresentationPatch({tv_plate_off:true,tv_pause_reason:' Descanso ',score_a:40,cancha:99,user_id:'other'}),{tv_plate_off:true,tv_pause_reason:'Descanso'});
 assert.deepEqual(pickScoreboardPresentationPatch({tv_plate_off:false}),{tv_plate_off:false});
});
test('display patch rejects ambiguous booleans and nontext reasons',()=>{
 for(const value of ['true',1,null,{}]) assert.throws(()=>pickScoreboardPresentationPatch({tv_plate_off:value}),{status:400});
 for(const value of [null,{},'x'.repeat(81),'bad\nreason']) assert.throws(()=>pickScoreboardPresentationPatch({tv_pause_reason:value}),{status:400});
});
