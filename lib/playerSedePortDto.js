/**
 * Common neutral wire envelope for Player/Sede port DTOs (top + nested).
 *
 * Production: one common marker {contract:'player-sede-v2',environment:'production'}
 * replaces historical qa_only markers at the root and in nested DTO envelopes.
 * QA: preserves the historical qa_only envelope. Legacy: unchanged.
 * No arbitrary business object gets a marker unless it was a DTO envelope.
 */
export const PORT_CONTRACT = 'player-sede-v2';

function transform(value, environment, root) {
  if (Array.isArray(value)) return value.map(item => transform(item, environment, false));
  if (!value || typeof value !== 'object') return value;

  const hadQa = Object.hasOwn(value, 'qa_only');
  const hadEnvelope = Object.hasOwn(value, 'contract') || Object.hasOwn(value, 'environment');
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === 'qa_only') continue;
    if (environment === 'production' && (key === 'contract' || key === 'environment')) continue;
    out[key] = transform(item, environment, false);
  }
  if (environment === 'production') {
    if (root || hadQa || hadEnvelope) {
      out.contract = PORT_CONTRACT;
      out.environment = 'production';
    }
    return out;
  }
  if (environment === 'qa') {
    if (root) out.qa_only = true;
    else if (hadQa && value.qa_only === true) out.qa_only = true;
    return out;
  }
  return value;
}

export function wrapPortResponse(environment, body) {
  if (!body || typeof body !== 'object') return body;
  if (environment === 'production') return transform(body, 'production', true);
  if (environment === 'qa') return transform(body, 'qa', true);
  return body;
}

export function portResponseMiddleware(environment) {
  if (environment !== 'production' && environment !== 'qa') return (_req, _res, next) => next();
  return (_req, res, next) => {
    const originalJson = res.json.bind(res);
    res.json = body => originalJson(wrapPortResponse(environment, body));
    next();
  };
}
