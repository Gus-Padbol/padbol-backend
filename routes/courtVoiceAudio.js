import catalog from '../lib/courtVoiceCatalog.json' with { type: 'json' };

export const COURT_VOICE_AUDIO_CATALOG_SHA256 = '604924eb676c8e07e5ac98e9641ad356ce3b6a2095daabf155e9ffbf4e07deff';
export const COURT_VOICE_AUDIO_CONTRACT = Object.freeze({
  routes: Object.freeze({
    preview: 'POST /api/scoreboard/voz/:sedeId/:cancha/speaker/preview',
    audio: 'POST /api/scoreboard/voz/:sedeId/:cancha/speaker/audio',
  }),
  auth: 'Existing paired-TV authenticate middleware; principal role tv_speaker only. No admin/panel preview.',
  config: 'getConfig must return the real persistence row {config:{activo,idioma,voz,tanteo,avisos}, revision}; route consumes row.config.',
  request: Object.freeze({
    body: Object.freeze({ phraseId: 'exact fixed catalog id', variant: 'integer only for array phrases; absent/0 for string phrases' }),
    leaseHeaders: Object.freeze({ token: 'x-court-voice-lease-token (UUID)', fence: 'x-court-voice-lease-fence (positive safe integer)' }),
    forbidden: Object.freeze(['text', 'voice', 'locale', 'url', 'model', 'ssml', 'provider', 'scope']),
  }),
  response: 'audio/wav bytes, Cache-Control: no-store, Content-Length; JSON only for errors.',
  limits: Object.freeze({ timeoutMs: 8000, maxAudioBytes: 1048576, minAudioBytes: 44, maxDurationSeconds: 30 }),
  order: Object.freeze(['authenticate (host TV middleware)', 'validate court/lease headers', 'assert current court speaker lease', 'read court voice config', 'resolve exact fixed phrase', 'synthesis (cache/transport)', 'send WAV']),
  callerWiring: 'createCourtVoiceAudioRoutes({ authenticate: host.authenticate, getConfig: host.controlService.getConfig, assertSpeakerLease: createCourtVoiceSpeakerLease({pool}).assertSpeakerLease, synthesis: createCourtVoiceSynthesis({transports,...}), catalogSource }).register(app)',
  providerAbsent: '503 COURT_VOICE_PROVIDER_UNAVAILABLE; no fake provider fallback',
  cache: 'No HTTP cache; synthesis internal cache only after lease. Cache-Control: no-store on every response.',
});

const FIXED_PHRASE_IDS = new Set([
  'puntos', 'tanteo_par', 'numeros_0_a_10', 'iguales_15', 'iguales_40', 'tie_break',
  'super_tie_break', 'turno_15', 'turno_5', 'turno_1', 'fin_del_turno', 'balon_prestado',
]);
const VOICE_LOCALES = Object.freeze({
  tomas: 'es-AR', tomasa: 'es-AR', guy: 'en-US', heart: 'en-US',
});
const CATALOG_LOCALE = Object.freeze({ 'es-AR': 'es-AR', 'en-US': 'en' });
const DEFAULTS = Object.freeze({ timeoutMs: 8000, maxAudioBytes: 1048576, maxDurationSeconds: 30 });
const fail = (status, code) => Object.assign(new Error(code), { status, code });
const noStore = res => {
  res.set('Cache-Control', 'no-store');
  res.set('Pragma', 'no-cache');
};
const error = (res, status, code) => {
  noStore(res);
  return res.status(status).json({ error: code, code });
};
const integerHeader = value => {
  const text = String(value ?? '').trim();
  if (!/^[1-9]\d*$/.test(text)) return null;
  const number = Number(text);
  return Number.isSafeInteger(number) ? number : null;
};
const audioBytes = (value, limits) => {
  const bytes = value instanceof Uint8Array ? Buffer.from(value) : null;
  if (!bytes || bytes.length < limits.minAudioBytes || bytes.length > limits.maxAudioBytes) throw fail(503, 'COURT_VOICE_AUDIO_UNAVAILABLE');
  if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') throw fail(503, 'COURT_VOICE_AUDIO_UNAVAILABLE');
  let fmt = false;
  let data = false;
  let dataLength = 0;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const kind = bytes.toString('ascii', offset, offset + 4);
    const length = bytes.readUInt32LE(offset + 4);
    const start = offset + 8;
    const end = start + length;
    if (end > bytes.length) break;
    if (kind === 'fmt ') {
      if (fmt || length < 16 || bytes.readUInt16LE(start) !== 1 || bytes.readUInt16LE(start + 2) !== 1 ||
          bytes.readUInt32LE(start + 4) !== 24000 || bytes.readUInt32LE(start + 8) !== 48000 ||
          bytes.readUInt16LE(start + 12) !== 2 || bytes.readUInt16LE(start + 14) !== 16) {
        throw fail(503, 'COURT_VOICE_AUDIO_UNAVAILABLE');
      }
      fmt = true;
    } else if (kind === 'data') {
      if (data || length < 2 || length % 2) throw fail(503, 'COURT_VOICE_AUDIO_UNAVAILABLE');
      data = true;
      dataLength = length;
    }
    offset = end + (length % 2);
  }
  if (!fmt || !data || dataLength / 48000 > limits.maxDurationSeconds || offset !== bytes.length) throw fail(503, 'COURT_VOICE_AUDIO_UNAVAILABLE');
  return bytes;
};
const timeout = (milliseconds, fn) => new Promise((resolve, reject) => {
  const controller = new AbortController();
  let settled = false;
  const timer = setTimeout(() => {
    if (settled) return;
    settled = true;
    controller.abort();
    reject(fail(503, 'COURT_VOICE_AUDIO_TIMEOUT'));
  }, milliseconds);
  Promise.resolve()
    .then(() => fn(controller.signal))
    .then(value => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    }, error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
});

/**
 * Factory only. It registers no route until the caller passes an Express app.
 * It never constructs a provider and never falls back to a fake operational
 * synthesizer: missing/injected-away synthesis is an honest 503.
 */
export function createCourtVoiceAudioRoutes({
  authenticate,
  getConfig,
  assertSpeakerLease,
  synthesis = null,
  catalogSource = catalog,
  limits = {},
} = {}) {
  if (typeof authenticate !== 'function' || typeof getConfig !== 'function' || typeof assertSpeakerLease !== 'function') {
    throw new TypeError('authenticate, getConfig and assertSpeakerLease are required');
  }
  if (!catalogSource || typeof catalogSource !== 'object' || !catalogSource.voces) throw new TypeError('Exact court voice catalog required');
  const config = { ...DEFAULTS, ...limits };
  if (!Number.isSafeInteger(config.timeoutMs) || config.timeoutMs < 1 || config.timeoutMs > 8000) throw new TypeError('Invalid audio timeout');
  if (!Number.isSafeInteger(config.maxAudioBytes) || config.maxAudioBytes < 44 || config.maxAudioBytes > 1048576) throw new TypeError('Invalid audio byte limit');
  if (!Number.isSafeInteger(config.maxDurationSeconds) || config.maxDurationSeconds < 1 || config.maxDurationSeconds > 30) throw new TypeError('Invalid audio duration limit');

  function resolvePhrase(locale, body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail(400, 'COURT_VOICE_AUDIO_REQUEST_INVALID');
    for (const key of Object.keys(body)) if (!['phraseId', 'variant'].includes(key)) throw fail(400, 'COURT_VOICE_AUDIO_REQUEST_INVALID');
    const phraseId = String(body.phraseId ?? '');
    if (!FIXED_PHRASE_IDS.has(phraseId)) throw fail(400, 'COURT_VOICE_AUDIO_PHRASE_INVALID');
    const entry = catalogSource[locale]?.[phraseId];
    if (entry == null) throw fail(400, 'COURT_VOICE_AUDIO_PHRASE_INVALID');
    if (Array.isArray(entry)) {
      const variant = body.variant;
      if (!Number.isSafeInteger(variant) || variant < 0 || variant >= entry.length) throw fail(400, 'COURT_VOICE_AUDIO_VARIANT_INVALID');
      return entry[variant];
    }
    if (typeof entry !== 'string' || (body.variant != null && body.variant !== 0)) throw fail(400, 'COURT_VOICE_AUDIO_REQUEST_INVALID');
    return entry;
  }

  async function handle(req, res) {
    noStore(res);
    const sedeId = Number(req.params?.sedeId);
    const cancha = Number(req.params?.cancha);
    if (!Number.isSafeInteger(sedeId) || sedeId < 1 || !Number.isSafeInteger(cancha) || cancha < 1) {
      return error(res, 400, 'COURT_VOICE_COURT_INVALID');
    }
    if (req.user?.role !== 'tv_speaker') return error(res, 403, 'COURT_VOICE_SPEAKER_REQUIRED');

    const leaseToken = String(req.get?.('x-court-voice-lease-token') ?? req.headers?.['x-court-voice-lease-token'] ?? '').trim();
    const leaseFence = integerHeader(req.get?.('x-court-voice-lease-fence') ?? req.headers?.['x-court-voice-lease-fence']);
    if (!leaseToken || leaseFence == null) return error(res, 403, 'COURT_VOICE_LEASE_REQUIRED');

    try {
      await assertSpeakerLease({ principal: req.user, sedeId, cancha, token: leaseToken, fence: leaseFence });
    } catch (leaseError) {
      return error(res, [403, 409, 503].includes(leaseError?.status) ? leaseError.status : 503, leaseError?.code || 'COURT_VOICE_LEASE_REQUIRED');
    }

    let configRow;
    try {
      configRow = await getConfig(req.user, sedeId, cancha);
    } catch (configError) {
      return error(res, [403, 503].includes(configError?.status) ? configError.status : 503, 'COURT_VOICE_CONFIG_UNAVAILABLE');
    }
    const courtConfig = configRow?.config;
    if (!courtConfig || typeof courtConfig !== 'object' || courtConfig.activo !== true) {
      return error(res, 409, 'COURT_VOICE_NOT_CONFIGURED');
    }
    const voice = String(courtConfig.voz || '');
    const locale = courtConfig.idioma === 'en' ? 'en-US' : courtConfig.idioma;
    if (!VOICE_LOCALES[voice] || VOICE_LOCALES[voice] !== locale) return error(res, 409, 'COURT_VOICE_CONFIG_INVALID');
    if (String(req.body?.phraseId ?? '') === 'tanteo_par' && courtConfig.tanteo !== true) {
      return error(res, 409, 'COURT_VOICE_TANTEO_DISABLED');
    }

    let spokenText;
    try {
      spokenText = resolvePhrase(CATALOG_LOCALE[locale], req.body);
    } catch (requestError) {
      return error(res, requestError?.status || 400, requestError?.code || 'COURT_VOICE_AUDIO_REQUEST_INVALID');
    }

    if (!synthesis || typeof synthesis.synthesize !== 'function') return error(res, 503, 'COURT_VOICE_PROVIDER_UNAVAILABLE');

    let result;
    try {
      result = await timeout(config.timeoutMs, signal => synthesis.synthesize({ voice, locale, text: spokenText, signal }));
    } catch {
      return error(res, 503, 'COURT_VOICE_AUDIO_UNAVAILABLE');
    }
    if (!result || result.ok !== true || !result.audio) return error(res, 503, 'COURT_VOICE_AUDIO_UNAVAILABLE');

    let bytes;
    try {
      bytes = audioBytes(result.audio.bytes, config);
    } catch (audioError) {
      return error(res, 503, audioError?.code || 'COURT_VOICE_AUDIO_UNAVAILABLE');
    }

    // The first assertion protected cache/transport entry. Re-assert the same
    // fenced lease after the up-to-8s synthesis/cache wait, immediately before
    // any bytes leave the process. A hit in the synthesis cache takes this path too.
    try {
      await assertSpeakerLease({ principal: req.user, sedeId, cancha, token: leaseToken, fence: leaseFence });
    } catch (leaseError) {
      return error(res, [403, 409, 503].includes(leaseError?.status) ? leaseError.status : 503, leaseError?.code || 'COURT_VOICE_LEASE_REQUIRED');
    }

    res.status(200);
    res.set('Content-Type', 'audio/wav');
    res.set('Content-Length', String(bytes.length));
    res.set('X-Content-Type-Options', 'nosniff');
    return res.send(bytes);
  }

  function register(app) {
    if (!app || typeof app.post !== 'function') throw new TypeError('Express app required');
    app.post('/api/scoreboard/voz/:sedeId/:cancha/speaker/preview', authenticate, handle);
    app.post('/api/scoreboard/voz/:sedeId/:cancha/speaker/audio', authenticate, handle);
    return { routes: 2, contract: COURT_VOICE_AUDIO_CONTRACT };
  }

  return Object.freeze({ register, handle, contract: COURT_VOICE_AUDIO_CONTRACT });
}

