import test from 'node:test';
import assert from 'node:assert/strict';
import { hasConfiguredReservationPrice } from './sedeReservablePricing.js';

test('one configured generic or duration-specific price is sufficient, including free zero', () => {
  for (const field of ['precio_por_reserva','precio_60min','precio_90min','precio_120min']) {
    for (const value of [0,100,0.5,'0','100.50',' 0 ']) assert.equal(hasConfiguredReservationPrice({[field]:value}),true,`${field}=${value}`);
  }
});
test('empty or invalid prices never coerce into free reservations', () => {
  for (const value of [null,undefined,'',' ',false,true,{},[],[0],NaN,Infinity,-Infinity,-1,'-1','NaN','Infinity','0x10','1e3','1,50']) {
    assert.equal(hasConfiguredReservationPrice({precio_por_reserva:value,precio_60min:value,precio_90min:value,precio_120min:value}),false);
  }
});
test('no row and legacy precio_turno alone do not fabricate a configured duration', () => {
  for (const row of [null,undefined,[],false,{}, {precio_turno:100}]) assert.equal(hasConfiguredReservationPrice(row),false);
});
test('a valid duration price remains sufficient alongside missing/invalid other fields without mutation', () => {
  const row=Object.freeze({precio_por_reserva:null,precio_60min:-1,precio_90min:{value:100},precio_120min:0});
  assert.equal(hasConfiguredReservationPrice(row),true);
  assert.equal(row.precio_por_reserva,null);
});
