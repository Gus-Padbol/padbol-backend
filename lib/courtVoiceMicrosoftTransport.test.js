import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMicrosoftSsml,
  createCourtVoiceMicrosoftTransport,
  MICROSOFT_TRANSPORT_CONTRACT,
} from './courtVoiceMicrosoftTransport.js';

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

const PROFILE = Object.freeze({ engine: 'microsoft', voiceId: 'es-AR-TomasNeural', locale: 'es-AR', ratePercent: -4, pitchHz: 0, adapterVersion: '2026-12-01' });
const INPUT = Object.freeze({ profile: PROFILE, text: 'Tie-break' });
const SSML = buildMicrosoftSsml(PROFILE, INPUT.text);

function response(body = WAV, { status = 200, headers = { 'content-type': 'audio/wav', 'content-length': String(WAV.length) } } = {}) {
  return new Response(body, { status, headers });
}
function fixture(fetchImpl, options = {}) {
  return createCourtVoiceMicrosoftTransport({ fetchImpl, key: 'server-key-fixture', region: 'eastus', ...options });
}

test('posts exact regional endpoint, output format and validated SSML; returns WAV bytes', async () => {
  const calls = [];
  const transport = fixture(async (url, options) => { calls.push({ url, options }); return response(); });
  const result = await transport({ ...INPUT, ssml: SSML });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://eastus.tts.speech.microsoft.com/cognitiveservices/v1');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.redirect, 'error');
  assert.equal(calls[0].options.headers['Ocp-Apim-Subscription-Key'], 'server-key-fixture');
  assert.equal(calls[0].options.headers['Content-Type'], 'application/ssml+xml');
  assert.equal(calls[0].options.headers['X-Microsoft-OutputFormat'], 'riff-24khz-16bit-mono-pcm');
  assert.equal(calls[0].options.body, SSML);
  assert.equal(result.contentType, 'audio/wav');
  assert.deepEqual(result.bytes, WAV);
});

test('missing credentials or fetch fail closed without any request', async () => {
  for (const options of [
    { key: '', region: 'eastus' },
    { key: 'server-key-fixture', region: '' },
    { key: 'server-key-fixture', region: 'evil.example.com' },
    { key: 'server-key-fixture', region: 'eastus', fetchImpl: null },
  ]) {
    let called = 0;
    const transport = createCourtVoiceMicrosoftTransport({ fetchImpl: async () => { called += 1; return response(); }, ...options });
    await assert.rejects(transport({ ...INPUT, ssml: SSML }), e => e.code === 'MICROSOFT_TRANSPORT_CONFIG');
    assert.equal(called, 0);
  }
});

test('rejects non-Microsoft profile, wrong rate/locale, arbitrary SSML and oversized text before fetch', async () => {
  let called = 0;
  const transport = fixture(async () => { called += 1; return response(); });
  const invalidProfiles = [
    { ...PROFILE, engine: 'kokoro' },
    { ...PROFILE, voiceId: 'af_heart', locale: 'en-US' },
    { ...PROFILE, ratePercent: 0 },
    { ...PROFILE, pitchHz: 10 },
    { ...PROFILE, locale: 'en-US' },
  ];
  for (const profile of invalidProfiles) {
    await assert.rejects(transport({ ...INPUT, profile, ssml: SSML }), e => e.code === 'MICROSOFT_TRANSPORT_PROFILE');
  }
  await assert.rejects(transport({ ...INPUT, ssml: `${SSML}extra` }), e => e.code === 'MICROSOFT_TRANSPORT_SSML');
  await assert.rejects(transport({ ...INPUT, text: 'x'.repeat(501), ssml: SSML }), e => e.code === 'MICROSOFT_TRANSPORT_TEXT');
  assert.equal(called, 0);
});

test('missing engineVersions.microsoft adapterVersion fails closed without fetch', async () => {
  let called = 0;
  const transport = fixture(async () => { called += 1; return response(); });
  for (const profile of [
    { ...PROFILE, adapterVersion: '' },
    { ...PROFILE, adapterVersion: null },
    { ...PROFILE, adapterVersion: undefined },
  ]) {
    await assert.rejects(transport({ ...INPUT, profile, ssml: buildMicrosoftSsml(PROFILE, INPUT.text) }), e => e.code === 'MICROSOFT_TRANSPORT_UNAVAILABLE');
  }
  assert.equal(called, 0);
});

test('HTTP failure, bad content-type and retries are not hidden', async () => {
  let calls = 0;
  const bad = fixture(async () => { calls += 1; return response('provider body server-key-fixture', { status: 500, headers: { 'content-type': 'text/plain' } }); });
  await assert.rejects(bad({ ...INPUT, ssml: SSML }), e => e.code === 'MICROSOFT_TRANSPORT_UNAVAILABLE');
  assert.equal(calls, 1);
  assert.doesNotMatch(String(await bad({ ...INPUT, ssml: SSML }).catch(e => e.message)), /server-key-fixture|eastus/);

  const wrongType = fixture(async () => response(WAV, { headers: { 'content-type': 'audio/mpeg' } }));
  await assert.rejects(wrongType({ ...INPUT, ssml: SSML }), e => e.code === 'MICROSOFT_TRANSPORT_CONTENT_TYPE');
});

test('caps streamed body even without content-length and rejects declared oversize', async () => {
  const streamed = new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(30)); controller.enqueue(new Uint8Array(30)); controller.close(); } }), { status: 200, headers: { 'content-type': 'audio/wav' } });
  const transport = fixture(async () => streamed, { maxAudioBytes: 50 });
  await assert.rejects(transport({ ...INPUT, ssml: SSML }), e => e.code === 'MICROSOFT_TRANSPORT_AUDIO_TOO_LARGE');

  const declared = fixture(async () => response(WAV, { headers: { 'content-type': 'audio/wav', 'content-length': '99' } }), { maxAudioBytes: 50 });
  await assert.rejects(declared({ ...INPUT, ssml: SSML }), e => e.code === 'MICROSOFT_TRANSPORT_AUDIO_TOO_LARGE');
});

test('timeout and external abort stop before a delayed fetch response', async () => {
  const timed = fixture(() => new Promise(() => {}), { timeoutMs: 20 });
  await assert.rejects(timed({ ...INPUT, ssml: SSML }), e => e.code === 'MICROSOFT_TRANSPORT_ABORTED' || e.code === 'MICROSOFT_TRANSPORT_UNAVAILABLE');

  const controller = new AbortController();
  const aborted = fixture(() => new Promise(() => {}));
  const pending = aborted({ ...INPUT, ssml: SSML, signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, e => e.code === 'MICROSOFT_TRANSPORT_ABORTED' || e.code === 'MICROSOFT_TRANSPORT_UNAVAILABLE');
});

function pendingResponse({ read } = {}) {
  const state = { cancelCalls: 0, releaseCalls: 0 };
  const reader = {
    read: read || (() => new Promise(() => {})),
    cancel: () => { state.cancelCalls += 1; return Promise.reject(new Error('cancel pending/rejected')); },
    releaseLock: () => { state.releaseCalls += 1; },
  };
  return {
    state,
    response: {
      status: 200,
      ok: true,
      headers: { get: name => String(name).toLowerCase() === 'content-type' ? 'audio/wav' : null },
      body: { getReader: () => reader },
    },
  };
}

test('pending read + pending/rejected cancel is bounded for timeout, external abort and oversize, with no unhandled rejection', async () => {
  let unhandled = 0;
  const onUnhandled = () => { unhandled += 1; };
  process.on('unhandledRejection', onUnhandled);
  try {
    for (const scenario of ['timeout', 'abort', 'oversize']) {
      const { state, response: pending } = pendingResponse({
        read: scenario === 'oversize'
          ? () => Promise.resolve({ done: false, value: new Uint8Array(60) })
          : () => new Promise(() => {}),
      });
      const transport = fixture(async () => pending, {
        timeoutMs: 10,
        ...(scenario === 'oversize' ? { maxAudioBytes: 50 } : {}),
      });
      const controller = new AbortController();
      const started = Date.now();
      const pendingCall = transport({ ...INPUT, ssml: SSML, signal: controller.signal });
      if (scenario === 'abort') setTimeout(() => controller.abort(), 5);
      const error = await pendingCall.catch(error => error);
      const elapsed = Date.now() - started;
      assert.ok(elapsed < 80, `${scenario} settled in ${elapsed}ms`);
      assert.ok(error.code === 'MICROSOFT_TRANSPORT_ABORTED' || error.code === 'MICROSOFT_TRANSPORT_AUDIO_TOO_LARGE' || error.code === 'MICROSOFT_TRANSPORT_UNAVAILABLE');
      assert.ok(state.cancelCalls >= 1, `${scenario} cancel called`);
      assert.equal(state.releaseCalls, 1, `${scenario} releaseLock safe`);
    }
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(unhandled, 0);
  } finally {
    process.removeListener('unhandledRejection', onUnhandled);
  }
});

test('contract exposes exact output/profile names without credentials', () => {
  assert.equal(MICROSOFT_TRANSPORT_CONTRACT.outputFormat, 'riff-24khz-16bit-mono-pcm');
  assert.equal(MICROSOFT_TRANSPORT_CONTRACT.endpoint.includes('{region}'), true);
  assert.equal(Object.hasOwn(MICROSOFT_TRANSPORT_CONTRACT, 'key'), false);
  assert.deepEqual(MICROSOFT_TRANSPORT_CONTRACT.profiles, {
    'es-AR-TomasNeural': 'es-AR', 'es-AR-ElenaNeural': 'es-AR', 'en-US-GuyNeural': 'en-US',
  });
});
