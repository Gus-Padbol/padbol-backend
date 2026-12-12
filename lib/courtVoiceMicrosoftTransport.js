const DEFAULTS = Object.freeze({ timeoutMs: 8000, maxAudioBytes: 1048576 });
const MAX_TEXT_CHARS = 500;
const OUTPUT_FORMAT = 'riff-24khz-16bit-mono-pcm';
const HOST_SUFFIX = '.tts.speech.microsoft.com';
const PATH = '/cognitiveservices/v1';
const REGION_PATTERN = /^[a-z0-9][a-z0-9-]{1,39}$/;
const PROFILES = Object.freeze({
  'es-AR-TomasNeural': 'es-AR',
  'es-AR-ElenaNeural': 'es-AR',
  'en-US-GuyNeural': 'en-US',
});
const fail = (code) => Object.assign(new Error(code), { code });
const escapeXml = value => String(value).replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
}[c]));

function endpointFor(region) {
  if (typeof region !== 'string' || !REGION_PATTERN.test(region)) throw fail('MICROSOFT_TRANSPORT_CONFIG');
  const endpoint = `https://${region}${HOST_SUFFIX}${PATH}`;
  let parsed;
  try { parsed = new URL(endpoint); } catch { throw fail('MICROSOFT_TRANSPORT_CONFIG'); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash ||
      parsed.pathname !== PATH || !parsed.hostname.endsWith(HOST_SUFFIX) ||
      parsed.hostname !== `${region}${HOST_SUFFIX}`) {
    throw fail('MICROSOFT_TRANSPORT_CONFIG');
  }
  return parsed.href;
}

export function buildMicrosoftSsml(profile, text) {
  if (!profile || !Object.hasOwn(PROFILES, profile.voiceId) || profile.engine !== 'microsoft' ||
      PROFILES[profile.voiceId] !== profile.locale || profile.ratePercent !== -4 || profile.pitchHz !== 0) {
    throw fail('MICROSOFT_TRANSPORT_PROFILE');
  }
  if (typeof text !== 'string' || !text.trim() || text.length > MAX_TEXT_CHARS) throw fail('MICROSOFT_TRANSPORT_TEXT');
  return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${profile.locale}"><voice name="${profile.voiceId}"><prosody rate="-4%" pitch="+0Hz">${escapeXml(text)}</prosody></voice></speak>`;
}

function abortable(promise, signal) {
  if (signal?.aborted) return Promise.reject(fail('MICROSOFT_TRANSPORT_ABORTED'));
  return new Promise((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      reject(fail('MICROSOFT_TRANSPORT_ABORTED'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(promise).then(
      value => { if (settled) return; settled = true; signal?.removeEventListener('abort', onAbort); resolve(value); },
      error => { if (settled) return; settled = true; signal?.removeEventListener('abort', onAbort); reject(error); },
    );
  });
}

async function readCapped(response, maxAudioBytes, signal) {
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > maxAudioBytes) throw fail('MICROSOFT_TRANSPORT_AUDIO_TOO_LARGE');
  const reader = response.body?.getReader?.();
  if (!reader) throw fail('MICROSOFT_TRANSPORT_BODY');
  const chunks = [];
  let total = 0;
  let completed = false;
  const safeCancel = () => {
    try {
      const pending = reader.cancel?.();
      if (pending && typeof pending.catch === 'function') pending.catch(() => {});
    } catch {
      /* best-effort cancellation; the read timeout owns the result */
    }
  };
  const onAbort = () => { safeCancel(); };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    while (true) {
      const { done, value } = await abortable(reader.read(), signal);
      if (done) break;
      if (!(value instanceof Uint8Array)) throw fail('MICROSOFT_TRANSPORT_BODY');
      total += value.byteLength;
      if (total > maxAudioBytes) throw fail('MICROSOFT_TRANSPORT_AUDIO_TOO_LARGE');
      chunks.push(Buffer.from(value));
    }
    completed = true;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    // Best-effort only: never await a cancellation that a stalled reader can
    // hold open. The transport deadline/abort already bounds the caller.
    if (!completed) safeCancel();
    try { reader.releaseLock?.(); } catch { /* lock already released by reader */ }
  }
  return Buffer.concat(chunks, total);
}

/**
 * Injected Microsoft REST transport. The key and region are server-only
 * configuration; the browser/request never supplies an endpoint, key, model or
 * output format. Missing configuration fails closed before fetch.
 */
export function createCourtVoiceMicrosoftTransport({
  fetchImpl = null,
  key = '',
  region = '',
  timeoutMs = DEFAULTS.timeoutMs,
  maxAudioBytes = DEFAULTS.maxAudioBytes,
} = {}) {
  const configured = typeof key === 'string' && key.trim().length > 0 && typeof region === 'string' && REGION_PATTERN.test(region);
  let endpoint = '';
  if (configured) endpoint = endpointFor(region);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 8000) throw new TypeError('Invalid Microsoft transport timeout');
  if (!Number.isSafeInteger(maxAudioBytes) || maxAudioBytes < 44 || maxAudioBytes > 1048576) throw new TypeError('Invalid Microsoft transport byte limit');

  return async function microsoftTransport(input = {}) {
    if (!configured || typeof fetchImpl !== 'function') throw fail('MICROSOFT_TRANSPORT_CONFIG');
    const profile = input.profile;
    const ssml = buildMicrosoftSsml(profile, input.text);
    if (input.ssml !== ssml) throw fail('MICROSOFT_TRANSPORT_SSML');
    if (typeof profile?.adapterVersion !== 'string' || !profile.adapterVersion.trim()) throw fail('MICROSOFT_TRANSPORT_UNAVAILABLE');
    if (input.signal?.aborted) throw fail('MICROSOFT_TRANSPORT_ABORTED');

    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    input.signal?.addEventListener('abort', onExternalAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await abortable(fetchImpl(endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: controller.signal,
        headers: {
          'Ocp-Apim-Subscription-Key': key.trim(),
          'Content-Type': 'application/ssml+xml',
          'X-Microsoft-OutputFormat': OUTPUT_FORMAT,
          'User-Agent': 'PadbolMatch-CourtVoice/1.0',
        },
        body: ssml,
      }), controller.signal);
      if (!response || response.status !== 200 || response.ok !== true) throw fail('MICROSOFT_TRANSPORT_HTTP');
      const contentType = String(response.headers?.get?.('content-type') || '').split(';')[0].trim().toLowerCase();
      if (contentType !== 'audio/wav') throw fail('MICROSOFT_TRANSPORT_CONTENT_TYPE');
      const bytes = await readCapped(response, maxAudioBytes, controller.signal);
      return { bytes, contentType: 'audio/wav', sampleRateHz: 24000, channels: 1 };
    } catch (error) {
      // Never pass provider body, key, region, URL or raw exception text upward.
      if (['MICROSOFT_TRANSPORT_ABORTED', 'MICROSOFT_TRANSPORT_AUDIO_TOO_LARGE', 'MICROSOFT_TRANSPORT_BODY', 'MICROSOFT_TRANSPORT_CONTENT_TYPE'].includes(error?.code)) throw error;
      throw fail('MICROSOFT_TRANSPORT_UNAVAILABLE');
    } finally {
      clearTimeout(timer);
      input.signal?.removeEventListener('abort', onExternalAbort);
    }
  };
}

export const MICROSOFT_TRANSPORT_CONTRACT = Object.freeze({
  endpoint: 'https://{region}.tts.speech.microsoft.com/cognitiveservices/v1',
  outputFormat: OUTPUT_FORMAT,
  profiles: Object.freeze({ ...PROFILES }),
  keyRegion: 'server-injected only; no env lookup in this module',
  requiresEngineVersion: 'profile.adapterVersion from engineVersions.microsoft; missing → UNAVAILABLE before fetch',
  request: 'SSML exact profile/rate/pitch; no client URL/key/format',
  limits: Object.freeze({ timeoutMs: 8000, maxTextChars: MAX_TEXT_CHARS, maxAudioBytes: 1048576 }),
});
