import test from 'node:test';
import assert from 'node:assert/strict';
import { createCourtVoiceAudioRoutes, COURT_VOICE_AUDIO_CONTRACT, COURT_VOICE_AUDIO_CATALOG_SHA256 } from '../routes/courtVoiceAudio.js';
import { COURT_VOICE_CATALOG_SHA256 } from './courtVoiceSynthesis.js';

const WAV = Buffer.alloc(46);
WAV.write('RIFF', 0, 'ascii');
WAV.writeUInt32LE(38, 4);
WAV.write('WAVE', 8, 'ascii');
WAV.write('fmt ', 12, 'ascii');
WAV.writeUInt32LE(16, 16);
WAV.writeUInt16LE(1, 20);
WAV.writeUInt16LE(1, 22);
WAV.writeUInt32LE(24000, 24);
WAV.writeUInt32LE(48000, 28);
WAV.writeUInt16LE(2, 32);
WAV.writeUInt16LE(16, 34);
WAV.write('data', 36, 'ascii');
WAV.writeUInt32LE(2, 40);

const TV = { id: 'tv:session-1', role: 'tv_speaker', sedeId: 7, cancha: 2, sessionExpiresAt: '2099-01-01T00:00:00.000Z' };

function response() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    status(code) { this.statusCode = code; return this; },
    set(key, value) { this.headers[String(key).toLowerCase()] = String(value); return this; },
    json(value) { this.body = value; this.onFinish?.(); return this; },
    send(value) { this.body = value; this.onFinish?.(); return this; },
  };
}
function request({ user = TV, body = { phraseId: 'tie_break' }, headers = { 'x-court-voice-lease-token': '11111111-1111-4111-8111-111111111111', 'x-court-voice-lease-fence': '3' } } = {}) {
  return {
    user,
    params: { sedeId: '7', cancha: '2' },
    body,
    headers,
    get(name) { return this.headers[String(name).toLowerCase()]; },
  };
}
function setup(overrides = {}) {
  const routes = new Map();
  const calls = { auth: 0, lease: 0, config: 0, synth: 0 };
  const order = [];
  const app = { post(path, auth, handler) { routes.set(path, { auth, handler }); } };
  const authenticate = (req, res, next) => { calls.auth += 1; order.push('auth'); if (!req.user) return res.status(401).json({ error: 'auth' }); return next(); };
  const getConfig = async (...args) => { calls.config += 1; order.push('config'); return { config: { activo: true, voz: 'tomasa', idioma: 'es-AR' }, revision: 1 }; };
  const assertSpeakerLease = async () => { calls.lease += 1; order.push('lease'); return true; };
  const synthesis = { async synthesize(input) { calls.synth += 1; order.push('synth'); assert.equal(input.voice, 'tomasa'); assert.equal(input.locale, 'es-AR'); return { ok: true, audio: { bytes: WAV, contentType: 'audio/wav' } }; } };
  const factory = createCourtVoiceAudioRoutes({ authenticate, getConfig, assertSpeakerLease, synthesis, ...overrides });
  factory.register(app);
  return { app, routes, calls, order, factory };
}
async function call(route, req = request()) {
  const res = response();
  await new Promise((resolve, reject) => {
    res.onFinish = () => resolve();
    route.auth(req, res, () => {
      Promise.resolve(route.handler(req, res)).then(() => res.onFinish?.(), reject);
    });
  });
  return res;
}

test('factory registers only two authenticated TV routes and does not mount a server', () => {
  const { routes } = setup();
  assert.deepEqual([...routes.keys()], [
    '/api/scoreboard/voz/:sedeId/:cancha/speaker/preview',
    '/api/scoreboard/voz/:sedeId/:cancha/speaker/audio',
  ]);
  assert.equal(COURT_VOICE_AUDIO_CONTRACT.response.includes('audio/wav'), true);
  assert.deepEqual(COURT_VOICE_AUDIO_CONTRACT.request.forbidden.includes('text'), true);
  assert.equal(COURT_VOICE_AUDIO_CATALOG_SHA256, '604924eb676c8e07e5ac98e9641ad356ce3b6a2095daabf155e9ffbf4e07deff');
  assert.equal(COURT_VOICE_CATALOG_SHA256, COURT_VOICE_AUDIO_CATALOG_SHA256);
});

test('auth rejects before lease/config/synthesis', async () => {
  const { routes, calls } = setup();
  const res = await call(routes.get('/api/scoreboard/voz/:sedeId/:cancha/speaker/audio'), request({ user: null }));
  assert.equal(res.statusCode, 401);
  assert.deepEqual(calls, { auth: 1, lease: 0, config: 0, synth: 0 });
});

test('speaker lease is required before config, cache and transport', async () => {
  const { routes, calls } = setup();
  const noLease = request({ headers: {} });
  const res = await call(routes.get('/api/scoreboard/voz/:sedeId/:cancha/speaker/audio'), noLease);
  assert.equal(res.statusCode, 403);
  assert.deepEqual(calls, { auth: 1, lease: 0, config: 0, synth: 0 });

  let deniedLeaseCalls = 0;
  const denied = setup({ assertSpeakerLease: async () => { deniedLeaseCalls += 1; throw Object.assign(new Error('expired'), { status: 409, code: 'COURT_VOICE_LEASE_EXPIRED' }); } });
  const deniedRes = await call(denied.routes.get('/api/scoreboard/voz/:sedeId/:cancha/speaker/audio'));
  assert.equal(deniedRes.statusCode, 409);
  assert.equal(deniedLeaseCalls, 1);
  assert.deepEqual({ config: denied.calls.config, synth: denied.calls.synth }, { config: 0, synth: 0 });
});

test('valid TV WAV returns direct audio bytes with no-store and authoritative config profile', async () => {
  const { routes, calls, order: setupOrder } = setup();
  const res = await call(routes.get('/api/scoreboard/voz/:sedeId/:cancha/speaker/audio'));
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-type'], 'audio/wav');
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers['content-length'], '46');
  assert.ok(Buffer.isBuffer(res.body));
  assert.deepEqual(res.body, WAV);
  assert.deepEqual(calls, { auth: 1, lease: 2, config: 1, synth: 1 });
  assert.deepEqual(setupOrder, ['auth', 'lease', 'config', 'synth', 'lease']);
});

test('request cannot supply text, voice, locale, URL or an unknown phrase', async () => {
  for (const body of [
    { phraseId: 'tie_break', text: 'texto arbitrario' },
    { phraseId: 'tie_break', voice: 'heart' },
    { phraseId: 'tie_break', locale: 'en' },
    { phraseId: 'tie_break', url: 'https://example.invalid' },
    { phraseId: 'ventaja' },
    { phraseId: 'unknown' },
  ]) {
    const { routes, calls } = setup();
    const res = await call(routes.get('/api/scoreboard/voz/:sedeId/:cancha/speaker/audio'), request({ body }));
    assert.equal(res.statusCode, 400, JSON.stringify(body));
    assert.equal(calls.synth, 0);
  }
});

test('array phrase requires a bounded integer variant and resolves exact catalog text', async () => {
  const seen = [];
  const synthesis = { async synthesize(input) { seen.push(input.text); return { ok: true, audio: { bytes: WAV } }; } };
  const { routes } = setup({ synthesis });
  const route = routes.get('/api/scoreboard/voz/:sedeId/:cancha/speaker/preview');
  const ok = await call(route, request({ body: { phraseId: 'puntos', variant: 2 } }));
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(seen, ['treinta']);
  for (const body of [{ phraseId: 'puntos' }, { phraseId: 'puntos', variant: 4 }, { phraseId: 'puntos', variant: 1.5 }]) {
    const bad = await call(route, request({ body }));
    assert.equal(bad.statusCode, 400);
  }
});

test('config voice/locale mismatch fails closed before synthesis', async () => {
  const { routes, calls } = setup({ getConfig: async () => ({ config: { activo: true, voz: 'heart', idioma: 'es-AR' }, revision: 1 }) });
  const res = await call(routes.get('/api/scoreboard/voz/:sedeId/:cancha/speaker/audio'));
  assert.equal(res.statusCode, 409);
  assert.equal(calls.synth, 0);
});


test('consumes the real controlService getConfig row shape {config,revision}', async () => {
  const { createCourtVoiceControlService } = await import('./courtVoicePersistence.js');
  const repository = {
    async getConfig() { return { config: { activo: true, voz: 'tomasa', idioma: 'es-AR' }, revision: 4 }; },
  };
  const control = createCourtVoiceControlService({ repository, authorize: async () => true });
  const { routes } = setup({ getConfig: control.getConfig });
  const res = await call(routes.get('/api/scoreboard/voz/:sedeId/:cancha/speaker/audio'));
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-type'], 'audio/wav');
});

test('deferred synthesis followed by a lease replacement never sends WAV', async () => {
  let leaseCalls = 0;
  const { routes } = setup({
    assertSpeakerLease: async () => {
      leaseCalls += 1;
      if (leaseCalls === 2) throw Object.assign(new Error('replaced'), { status: 409, code: 'COURT_VOICE_LEASE_EXPIRED' });
      return true;
    },
    synthesis: {
      synthesize: () => new Promise(resolve => setTimeout(() => resolve({ ok: true, audio: { bytes: WAV } }), 10)),
    },
  });
  const res = await call(routes.get('/api/scoreboard/voz/:sedeId/:cancha/speaker/audio'));
  assert.equal(leaseCalls, 2);
  assert.equal(res.statusCode, 409);
  assert.ok(!Buffer.isBuffer(res.body));
});

test('post-synthesis lease expiry/revocation blocks bytes, including a cache hit', async () => {
  for (const source of ['synthesis', 'cache']) {
    let leaseCalls = 0;
    let synthCalls = 0;
    const { routes } = setup({
      assertSpeakerLease: async () => {
        leaseCalls += 1;
        if (leaseCalls === 2) throw Object.assign(new Error('replaced'), { status: 409, code: 'COURT_VOICE_LEASE_EXPIRED' });
        return true;
      },
      synthesis: { async synthesize() { synthCalls += 1; return { ok: true, source, audio: { bytes: WAV } }; } },
    });
    const res = await call(routes.get('/api/scoreboard/voz/:sedeId/:cancha/speaker/audio'));
    assert.equal(leaseCalls, 2);
    assert.equal(synthCalls, 1);
    assert.equal(res.statusCode, 409);
    assert.ok(!Buffer.isBuffer(res.body));
  }
});

test('missing provider and invalid/oversized WAV are honest 503', async () => {
  const noProvider = setup({ synthesis: null });
  const unavailable = await call(noProvider.routes.get('/api/scoreboard/voz/:sedeId/:cancha/speaker/audio'));
  assert.equal(unavailable.statusCode, 503);
  assert.equal(noProvider.calls.lease, 1);

  const invalid = setup({ synthesis: { async synthesize() { return { ok: true, audio: { bytes: Buffer.alloc(43) } }; } } });
  const invalidRes = await call(invalid.routes.get('/api/scoreboard/voz/:sedeId/:cancha/speaker/audio'));
  assert.equal(invalidRes.statusCode, 503);

  const oversized = setup({ synthesis: { async synthesize() { return { ok: true, audio: { bytes: Buffer.concat([WAV, Buffer.alloc(20)]) } }; } }, limits: { maxAudioBytes: 50 } });
  const oversizedRes = await call(oversized.routes.get('/api/scoreboard/voz/:sedeId/:cancha/speaker/audio'));
  assert.equal(oversizedRes.statusCode, 503);

  const wrongRate = Buffer.from(WAV);
  wrongRate.writeUInt32LE(44100, 24);
  wrongRate.writeUInt32LE(88200, 28);
  const badFormat = setup({ synthesis: { async synthesize() { return { ok: true, audio: { bytes: wrongRate } }; } } });
  const badFormatRes = await call(badFormat.routes.get('/api/scoreboard/voz/:sedeId/:cancha/speaker/audio'));
  assert.equal(badFormatRes.statusCode, 503);
});

test('route timeout aborts and does not wait for a transport that ignores it', async () => {
  const { routes } = setup({ synthesis: { synthesize: () => new Promise(() => {}) }, limits: { timeoutMs: 20 } });
  const res = await call(routes.get('/api/scoreboard/voz/:sedeId/:cancha/speaker/audio'));
  assert.equal(res.statusCode, 503);
});

test('tanteo_par: 16 bounded exact pairs, one WAV, locale/body/provider fail closed', async () => {
  const WORDS = {
    'es-AR': ['cero', 'quince', 'treinta', 'cuarenta'],
    en: ['love', 'fifteen', 'thirty', 'forty'],
  };
  for (const [catalogLocale, configLanguage, voz] of [
    ['es-AR', 'es-AR', 'tomasa'],
    ['en', 'en', 'guy'],
  ]) {
    const seen = [];
    const synthesis = { async synthesize(input) { seen.push({ locale: input.locale, text: input.text }); return { ok: true, audio: { bytes: WAV } }; } };
    const { routes, calls } = setup({
      synthesis,
      getConfig: async () => ({ config: { activo: true, voz, idioma: configLanguage, tanteo: true }, revision: 1 }),
    });
    const route = routes.get('/api/scoreboard/voz/:sedeId/:cancha/speaker/audio');
    const expected = WORDS[catalogLocale].flatMap(a => WORDS[catalogLocale].map(b => `${a}, ${b}`));
    assert.equal(expected.length, 16);
    for (let variant = 0; variant < 16; variant += 1) {
      const res = await call(route, request({ body: { phraseId: 'tanteo_par', variant } }));
      assert.equal(res.statusCode, 200, `${catalogLocale}/${variant}`);
      assert.equal(res.headers['content-type'], 'audio/wav');
      assert.equal(res.body.length, WAV.length);
      assert.equal(seen.at(-1).locale, catalogLocale === 'en' ? 'en-US' : 'es-AR');
      assert.equal(seen.at(-1).text, expected[variant]);
    }
    assert.equal(seen.length, 16);
    for (const body of [
      { phraseId: 'tanteo_par' },
      { phraseId: 'tanteo_par', variant: -1 },
      { phraseId: 'tanteo_par', variant: 16 },
      { phraseId: 'tanteo_par', variant: 1.5 },
      { phraseId: 'tanteo_par', variant: '1' },
      { phraseId: 'tanteo_par', variant: 0, text: 'quince, treinta' },
      { phraseId: 'tanteo_par', variant: 0, voice: 'tomasa' },
      { phraseId: 'ventaja' },
    ]) {
      const before = seen.length;
      const res = await call(route, request({ body }));
      assert.equal(res.statusCode, 400, JSON.stringify(body));
      assert.equal(seen.length, before);
    }
  }

  const noProvider = setup({ synthesis: null, getConfig: async () => ({ config: { activo: true, voz: 'tomasa', idioma: 'es-AR', tanteo: true }, revision: 1 }) });
  const unavailable = await call(noProvider.routes.get('/api/scoreboard/voz/:sedeId/:cancha/speaker/audio'), request({ body: { phraseId: 'tanteo_par', variant: 5 } }));
  assert.equal(unavailable.statusCode, 503);
  assert.equal(unavailable.body.code, 'COURT_VOICE_PROVIDER_UNAVAILABLE');
  assert.equal(noProvider.calls.lease, 1);
  assert.equal(noProvider.calls.synth, 0);
});

test('tanteo_par fails closed without config.tanteo, before synthesis', async () => {
  for (const tanteo of [false, undefined]) {
    const seen = [];
    const synthesis = { async synthesize(input) { seen.push(input.text); return { ok: true, audio: { bytes: WAV } }; } };
    const config = { activo: true, voz: 'tomasa', idioma: 'es-AR', ...(tanteo === undefined ? {} : { tanteo }) };
    const { routes, calls } = setup({
      synthesis,
      getConfig: async () => ({ config, revision: 1 }),
    });
    const res = await call(routes.get('/api/scoreboard/voz/:sedeId/:cancha/speaker/audio'), request({ body: { phraseId: 'tanteo_par', variant: 0 } }));
    assert.equal(res.statusCode, 409, String(tanteo));
    assert.equal(res.body.code, 'COURT_VOICE_TANTEO_DISABLED');
    assert.equal(seen.length, 0);
    assert.equal(calls.synth, 0);
  }
});
