import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createPortContractMiddleware,
  PORT_CONTRACT,
  HEADER_CONTRACT,
  HEADER_ENVIRONMENT,
  playerSedePortContractMiddleware,
} from './playerSedePortContract.js';
import { QA_PROJECT, QA_SERVICE, QA_URL } from './playerSedePortRuntime.js';
import { PRODUCTION_IDENTITY } from './playerSedeProductionGate.js';

// Stub Express res with header capture
function mockRes() {
  const headers = {};
  return {
    headers,
    setHeader(name, value) { headers[name] = value; },
  };
}

function runMiddleware(mw) {
  const req = {};
  const res = mockRes();
  let called = false;
  mw(req, res, () => { called = true; });
  return { headers: res.headers, nextCalled: called };
}

describe('PORT_CONTRACT export', () => {
  it('equals the canonical contract name', () => {
    assert.equal(PORT_CONTRACT, 'player-sede-v2');
  });
});

describe('production validated', () => {
  it('sets exact neutral headers', () => {
    const mw = createPortContractMiddleware('production');
    const { headers, nextCalled } = runMiddleware(mw);
    assert.equal(headers[HEADER_CONTRACT], 'player-sede-v2');
    assert.equal(headers[HEADER_ENVIRONMENT], 'production');
    assert.equal(nextCalled, true);
  });

  it('does not leak any IDs, secrets, or extra values', () => {
    const mw = createPortContractMiddleware('production');
    const { headers } = runMiddleware(mw);
    const keys = Object.keys(headers);
    assert.equal(keys.length, 2, 'exactly two headers set');
    for (const val of Object.values(headers)) {
      assert.equal(typeof val, 'string');
      assert.ok(!val.includes('vpldffhsxhgnmitiikof'), 'no project ref leaked');
      assert.ok(!val.includes('srv-'), 'no service id leaked');
      assert.ok(!val.includes('onrender'), 'no api origin leaked');
      assert.ok(!val.includes('supabase'), 'no supabase ref leaked');
    }
  });

  it('environment header does not contain qa', () => {
    const mw = createPortContractMiddleware('production');
    const { headers } = runMiddleware(mw);
    assert.equal(headers[HEADER_ENVIRONMENT], 'production');
    assert.ok(!headers[HEADER_ENVIRONMENT].includes('qa'));
  });
});

describe('QA staging', () => {
  it('sets contract and qa environment only', () => {
    const mw = createPortContractMiddleware('qa');
    const { headers, nextCalled } = runMiddleware(mw);
    assert.equal(headers[HEADER_CONTRACT], 'player-sede-v2');
    assert.equal(headers[HEADER_ENVIRONMENT], 'qa');
    assert.equal(nextCalled, true);
  });

  it('does not include production identity in headers', () => {
    const mw = createPortContractMiddleware('qa');
    const { headers } = runMiddleware(mw);
    const keys = Object.keys(headers);
    assert.equal(keys.length, 2, 'exactly two headers, no production extras');
    for (const val of Object.values(headers)) {
      assert.ok(!val.includes('vpldffhsxhgnmitiikof'), 'no project ref');
      assert.ok(!val.includes('srv-'), 'no service id');
      assert.ok(!val.includes('padbol-backend'), 'no api host');
    }
  });
});

describe('production flag off (not validated)', () => {
  it('adds no headers', () => {
    // portEnvironment returns "legacy" when production gate fails
    const mw = createPortContractMiddleware('legacy');
    const { headers, nextCalled } = runMiddleware(mw);
    assert.deepEqual(headers, {});
    assert.equal(nextCalled, true);
  });
});

describe('QA wrong identity (falls to legacy)', () => {
  it('adds no headers', () => {
    const mw = createPortContractMiddleware('legacy');
    const { headers, nextCalled } = runMiddleware(mw);
    assert.deepEqual(headers, {});
    assert.equal(nextCalled, true);
  });
});

describe('legacy / unvalidated runtime', () => {
  it('adds nothing for legacy string', () => {
    const mw = createPortContractMiddleware('legacy');
    const { headers } = runMiddleware(mw);
    assert.deepEqual(headers, {});
  });

  it('adds nothing for undefined environment', () => {
    const mw = createPortContractMiddleware(undefined);
    const { headers } = runMiddleware(mw);
    assert.deepEqual(headers, {});
  });

  it('adds nothing for empty string', () => {
    const mw = createPortContractMiddleware('');
    const { headers } = runMiddleware(mw);
    assert.deepEqual(headers, {});
  });

  it('adds nothing for null', () => {
    const mw = createPortContractMiddleware(null);
    const { headers } = runMiddleware(mw);
    assert.deepEqual(headers, {});
  });
});

describe('no value leaks across all environments', () => {
  for (const env of ['production', 'qa', 'legacy', undefined, '']) {
    it(`environment=${JSON.stringify(env)} leaks no secrets`, () => {
      const mw = createPortContractMiddleware(env);
      const { headers } = runMiddleware(mw);
      const allValues = Object.values(headers).join(' ');
      // No project refs, service IDs, URLs, tokens, DB names
      assert.ok(!allValues.includes('vpldffhsxhgnmitiikof'));
      assert.ok(!allValues.includes('srv-d7brh3ea2pns73equ2ug'));
      assert.ok(!allValues.includes('onrender.com'));
      assert.ok(!allValues.includes('supabase'));
      assert.ok(!allValues.includes('padbolmatch'));
      assert.ok(!allValues.includes('vercel'));
    });
  }
});

describe('Express safety', () => {
  it('calls next even when res has no setHeader', () => {
    const mw = createPortContractMiddleware('production');
    const req = {};
    const res = {}; // no setHeader, no set
    let called = false;
    mw(req, res, () => { called = true; });
    assert.equal(called, true);
  });

  it('uses res.set fallback when setHeader is missing', () => {
    const mw = createPortContractMiddleware('qa');
    const req = {};
    const headers = {};
    const res = { set(name, value) { headers[name] = value; } };
    let called = false;
    mw(req, res, () => { called = true; });
    assert.equal(headers[HEADER_CONTRACT], 'player-sede-v2');
    assert.equal(headers[HEADER_ENVIRONMENT], 'qa');
    assert.equal(called, true);
  });
});

describe('live gate -> neutral marker', () => {
  const prod={BACKEND_RUNTIME_MODE:'production',PLAYER_SEDE_PRODUCTION_ENABLED:'true',SUPABASE_URL:`https://${PRODUCTION_IDENTITY.project_ref}.supabase.co`,RENDER_SERVICE_ID:PRODUCTION_IDENTITY.service_id,RENDER_EXTERNAL_URL:PRODUCTION_IDENTITY.api_origin,RENDER_GIT_COMMIT:'a'.repeat(40)};
  const qa={BACKEND_RUNTIME_MODE:'staging',STAGING_SUPABASE_PROJECT_REF:QA_PROJECT,SUPABASE_URL:`https://${QA_PROJECT}.supabase.co`,RENDER_SERVICE_ID:QA_SERVICE,RENDER_EXTERNAL_URL:QA_URL,RENDER_GIT_COMMIT:'b'.repeat(40)};
  const run = mw => runMiddleware(mw);
  it('validated fixed production emits production marker', () => {
    const {headers,nextCalled}=run(playerSedePortContractMiddleware({env:prod}));
    assert.equal(headers[HEADER_CONTRACT],PORT_CONTRACT);assert.equal(headers[HEADER_ENVIRONMENT],'production');assert.equal(nextCalled,true);
  });
  it('valid QA identity emits qa marker', () => {
    const {headers}=run(playerSedePortContractMiddleware({env:qa}));
    assert.equal(headers[HEADER_CONTRACT],PORT_CONTRACT);assert.equal(headers[HEADER_ENVIRONMENT],'qa');
  });
  it('production flag off adds no marker', () => {
    const {headers}=run(playerSedePortContractMiddleware({env:{...prod,PLAYER_SEDE_PRODUCTION_ENABLED:'false'}}));
    assert.deepEqual(headers,{});
  });
  it('QA-like wrong service identity adds no marker', () => {
    const {headers}=run(playerSedePortContractMiddleware({env:{...qa,RENDER_SERVICE_ID:'srv-wrong'}}));
    assert.deepEqual(headers,{});
  });
});
