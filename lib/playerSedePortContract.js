// Contract/environment marker middleware for the Player/Sede port.
// Sets neutral headers so downstream clients can validate the active contract
// according to their own config. No secrets, IDs or credentials in headers.
//
// Production environment requires resolvePlayerSedeProductionGate validation.
// QA environment requires the original strict guard via portEnvironment.
// Legacy/unvalidated runtime: no headers added.

import { portEnvironment } from './playerSedePortRuntime.js';
import { backendRuntime } from './backendRuntime.js';

export const PORT_CONTRACT = 'player-sede-v2';
export const HEADER_CONTRACT = 'X-Port-Contract';
export const HEADER_ENVIRONMENT = 'X-Port-Environment';

function safeSetHeader(res, name, value) {
  if (typeof res.setHeader === 'function') {
    res.setHeader(name, value);
  } else if (typeof res.set === 'function') {
    res.set(name, value);
  }
}

/**
 * Pure middleware factory from a resolved environment string.
 * Testable without any external imports.
 *
 * @param {string} environment - 'production' | 'qa' | 'legacy'
 * @returns {function} Express middleware
 */
export function createPortContractMiddleware(environment) {
  if (environment !== 'production' && environment !== 'qa') {
    return function portContractNoOp(_req, _res, next) { next(); };
  }
  const env = environment; // capture
  return function portContractMarker(_req, res, next) {
    safeSetHeader(res, HEADER_CONTRACT, PORT_CONTRACT);
    safeSetHeader(res, HEADER_ENVIRONMENT, env);
    next();
  };
}

/**
 * Full middleware factory using live runtime resolution.
 * Uses portEnvironment from playerSedePortRuntime which internally
 * validates production via resolvePlayerSedeProductionGate and
 * QA via the original strict sedeQaRuntimeGuard.
 *
 * @param {object} [options]
 * @param {object} [options.env] - process.env override
 * @param {object} [options.runtime] - backendRuntime override
 * @returns {function} Express middleware
 */
export function playerSedePortContractMiddleware({ env = process.env, runtime } = {}) {
  const rt = runtime || backendRuntime(env);
  const environment = portEnvironment(rt, env);
  return createPortContractMiddleware(environment);
}
