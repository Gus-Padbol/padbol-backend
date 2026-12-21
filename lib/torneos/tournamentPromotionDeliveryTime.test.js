import test from 'node:test';
import assert from 'node:assert/strict';
import {DateTime} from 'luxon';
import {tournamentPromotionDeliveryTime as plan} from './tournamentPromotionDeliveryTime.js';
const at=(iso,timeZone)=>plan({timeZone,now:new Date(iso)});

test('player quiet interval includes22:00 and ends exactly09:00 without rounding daytime seconds',()=>{
 assert.deepEqual(at('2026-12-21T00:59:59.999Z','America/Argentina/Buenos_Aires'),{quiet:false,timeZone:'America/Argentina/Buenos_Aires',localDate:'2026-12-20',notBefore:'2026-12-21T00:59:59.999Z'});
 assert.equal(at('2026-12-21T01:00:00Z','America/Argentina/Buenos_Aires').notBefore,'2026-12-21T12:00:00.000Z');
 assert.equal(at('2026-12-21T11:59:59Z','America/Argentina/Buenos_Aires').notBefore,'2026-12-21T12:00:00.000Z');
 assert.equal(at('2026-12-21T12:00:00Z','America/Argentina/Buenos_Aires').quiet,false);
});
test('next local09:00 respects spring and autumn daylight changes instead of adding a fixed number of hours',()=>{
 assert.equal(at('2026-03-08T06:30:00Z','America/New_York').notBefore,'2026-03-08T13:00:00.000Z');
 assert.equal(at('2026-11-01T05:30:00Z','America/New_York').notBefore,'2026-11-01T14:00:00.000Z');
 assert.equal(at('2026-11-01T06:30:00Z','America/New_York').notBefore,'2026-11-01T14:00:00.000Z');
});
test('fractional offsets, date line and year rollover preserve the player civil date',()=>{
 assert.equal(at('2026-12-20T22:15:00Z','Asia/Kathmandu').notBefore,'2026-12-21T03:15:00.000Z');
 assert.equal(at('2026-12-31T23:00:00Z','UTC').notBefore,'2027-01-01T09:00:00.000Z');
 for(const [instant,zone] of [['2026-10-03T14:30:00Z','Australia/Lord_Howe'],['2011-12-30T08:00:00Z','Pacific/Apia'],['2026-12-31T10:30:00Z','Pacific/Kiritimati']]){
  const result=at(instant,zone),local=DateTime.fromISO(result.notBefore,{zone});assert.equal(result.quiet,true);assert.equal(local.hour,9);assert.equal(local.minute,0);assert.ok(Date.parse(result.notBefore)>=Date.parse(instant));
 }
});
test('unknown player zone or invalid server instant never falls back to a venue or process timezone',()=>{
 for(const timeZone of [null,'','Fake/Zone','UTC+3',123])assert.throws(()=>plan({timeZone,now:new Date()}),{code:'PROMOTION_PLAYER_CLOCK_UNKNOWN'});
 for(const now of [null,'2026-12-21T12:00:00Z',new Date(NaN),NaN,Infinity])assert.throws(()=>plan({timeZone:'UTC',now}),{code:'PROMOTION_PLAYER_CLOCK_UNKNOWN'});
});
test('a delivery at nine remains daytime across representative real player zones',()=>{
 for(const zone of ['UTC','America/Argentina/Buenos_Aires','America/New_York','Europe/Madrid','Europe/Bucharest','Asia/Kathmandu','Australia/Lord_Howe','Pacific/Apia']){
  const result=at('2026-12-31T23:37:29.123Z',zone),delivery=DateTime.fromISO(result.notBefore,{zone});
  assert.ok(delivery.hour>=9&&delivery.hour<22);if(result.quiet)assert.equal(delivery.hour,9);
 }
});
