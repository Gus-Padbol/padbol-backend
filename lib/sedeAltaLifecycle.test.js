import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateSedeAltaLifecycle, canAdministerSedeAlta, isSedeAltaPubliclyVisible, canBookSedeAlta, projectPublicSede } from './sedeAltaLifecycle.js';

const now = new Date('2026-12-11T15:00:00Z');
const options = { now };
const provisional = { id: 12, alta_estado: 'provisoria', provisoria_hasta: '2026-12-11T15:00:01Z' };

test('historical absent/null alta state retains legacy behavior without license assumption', () => {
  for (const row of [{ id: 1 }, { id: 2, alta_estado: null, licencia_activa: false, tipo_sede: 'torneo' }]) {
    assert.deepEqual(evaluateSedeAltaLifecycle(row, options), { allowed: true, reason: 'SEDE_HISTORICA', state: null, historical: true });
  }
});

test('unexpired provisional allows lifecycle gates; exact expiry and past deadlines deny every gate', () => {
  for (const gate of [canAdministerSedeAlta, isSedeAltaPubliclyVisible, canBookSedeAlta]) {
    assert.equal(gate(provisional, options), true);
    assert.equal(gate({ ...provisional, provisoria_hasta: now.toISOString() }, options), false);
    assert.equal(gate({ ...provisional, provisoria_hasta: '2026-12-11T14:59:59Z' }, options), false);
  }
});

test('missing/invalid deadline and clock fail closed, including coercible primitive values', () => {
  for (const value of [undefined, null, '', 'invalid', true, 9999999999999]) {
    assert.equal(canAdministerSedeAlta({ ...provisional, provisoria_hasta: value }, options), false);
  }
  assert.equal(evaluateSedeAltaLifecycle(provisional, { now: 'invalid' }).reason, 'RELOJ_INVALIDO');
});

test('revocation/suspension/unknown state deny access regardless of surviving admin role or old estado', () => {
  for (const alta_estado of ['revocada', 'suspendida', '', 'inventada']) {
    assert.equal(canAdministerSedeAlta({ ...provisional, alta_estado, estado: 'activo', licencia_activa: true }, options), false);
  }
  assert.equal(canAdministerSedeAlta(null, options), false);
});

test('approved row must be reservable and explicitly licensed', () => {
  const approved = { alta_estado: 'habilitada', tipo_sede: 'reservable', licencia_activa: true };
  assert.equal(canBookSedeAlta(approved, options), true);
  for (const patch of [{ licencia_activa: false }, { licencia_activa: 'true' }, { tipo_sede: 'provisoria' }, { tipo_sede: 'torneo' }]) {
    assert.equal(canBookSedeAlta({ ...approved, ...patch }, options), false);
  }
});

test('public projection preserves consumed venue fields, pricing and enriched courts without private data', () => {
  const row = {
    id: 12, nombre: 'Club', email_contacto: 'club@example.com', precio_90min: 100,
    foto_portada: '/club.jpg', numero_licencia: 'PB-42', licencia_activa: true,
    titular_nombre: 'Private', titular_email: 'private@example.com', titular_telefono: '123',
    titular_user_id: 'private-user', principal_user_id: 'private-user', idempotency_key: 'hash',
    idempotency_payload_hash: 'hash', motivo_revocacion: 'private reason', stripe_account_id: 'acct_private',
    futuro_privado: 'private', alta_estado: 'provisoria',
    canchas_activas: [{ numero: 1, nombre: 'Cancha 1', deporte: 'padbol', tipo: 'cubierta', titular_email: 'hidden' }],
    deportes_disponibles: ['padbol', { deporte: 'tenis', canchas_count: 2, private: true }],
    duraciones_oferta: [{ duracion_minutos: 90, precio: 100, private: 'hidden' }],
    fotos_urls: ['/one.jpg', { private: 'hidden' }], amenities: ['vestuario'],
    redes_sociales: { instagram: 'club', token: 'hidden' },
    estadisticas_publicas: { promedio_resenas: 4.5, jugadores_reservaron_total: 20, emails: ['hidden'] },
  };
  const before = structuredClone(row);
  assert.deepEqual(projectPublicSede(row), {
    stripe_habilitado: true,
    id: 12, nombre: 'Club', email_contacto: 'club@example.com', precio_90min: 100,
    foto_portada: '/club.jpg', numero_licencia: 'PB-42', licencia_activa: true,
    canchas_activas: [{ numero: 1, nombre: 'Cancha 1', deporte: 'padbol', tipo: 'cubierta' }],
    deportes_disponibles: ['padbol', { deporte: 'tenis', canchas_count: 2 }],
    duraciones_oferta: [{ duracion_minutos: 90, precio: 100 }],
    fotos_urls: ['/one.jpg'], amenities: ['vestuario'], redes_sociales: { instagram: 'club' },
    estadisticas_publicas: { promedio_resenas: 4.5, jugadores_reservaron_total: 20 },
  });
  assert.deepEqual(row, before);
});

test('projection rejects object injection in scalar public columns and handles null rows', () => {
  assert.equal(projectPublicSede(null), null);
  assert.deepEqual(projectPublicSede({ id: 12, nombre: { private: 'hidden' }, estadisticas_publicas: null }), { id: 12, estadisticas_publicas: null, stripe_habilitado: false });
});

test('legacy numeric court/duration shapes and timezone survive projection', () => {
  assert.deepEqual(projectPublicSede({ canchas_activas: 3, timezone: 'America/Argentina/Buenos_Aires', duraciones_oferta: [60, 90, { duracion_minutos: 120, precio: 30 }] }), {
    stripe_habilitado: false, canchas_activas: 3, timezone: 'America/Argentina/Buenos_Aires', duraciones_oferta: [60, 90, { duracion_minutos: 120, precio: 30 }],
  });
  assert.deepEqual(projectPublicSede({ canchas_activas: [1, 2] }).canchas_activas, [1, 2]);
});

test('Stripe readiness exposes only a boolean derived from a valid connected account id', () => {
  for (const stripe_account_id of [null, '', 'unconfigured', 'acct_', {}, 'acct_X123/private']) {
    const projected = projectPublicSede({ stripe_account_id, stripe_habilitado: true });
    assert.equal(projected.stripe_habilitado, false);
    assert.equal(Object.hasOwn(projected, 'stripe_account_id'), false);
  }
  assert.equal(projectPublicSede({ stripe_account_id: 'acct_X123' }).stripe_habilitado, true);
});
