# Payment account linking + lifecycle — candidate

## Status and safety

- `PAYMENT_CONNECTIONS_ENABLED` is **OFF by default** (`'true'` only).
- The default QA path requires `runtime.staging === true` and
  `runtime.outboundDeliveryEnabled === true`.
- The production code path is **prepared but not active or deployed**. It requires all of:
  - `PAYMENT_CONNECTIONS_ENABLED=true`;
  - explicit `PAYMENT_CONNECTIONS_PRODUCTION_ENABLED=true` (default false);
  - valid encryption key, callback allowlist, provider client and redirect config;
  - a valid **production** UI origin in the env HTTPS + known allowlist;
  - `runtime.mode === 'production'`; and
  - `runtime.outboundDeliveryEnabled === true`.
  Without the explicit production opt-in the production path stays `restricted`/`qa_only`.
  No production values were configured and no production deployment or activation is claimed.
- QA uses `STRIPE_CONNECT_TEST_SECRET_KEY` (`sk_test_` only); production uses
  `STRIPE_SECRET_KEY` (`sk_live_` only). The provider mode checks remain strict.
- The existing guards are untouched:
  - `assertStagingIsolation()` still rejects production provider credentials in staging.
  - `installStagingFetchGuard()` still restricts staging fetch when `OUTBOUND_DELIVERY_ENABLED`
    is false.
  - No global `OUTBOUND_DELIVERY_ENABLED` change was made. Current QA provider use remains
    blocked/`restricted` until a scoped sandbox isolation is separately authorized.
- No provider credentials, env values, deployment, real provider calls, connected-account
  creation, TOS acceptance, charges/refunds, canonical writes or target-DB migration were
  executed. Tests inject a fake provider fetch and use ephemeral PGlite; they are not E2E proof.
- **Do not deploy this candidate to production without ROOT's final review.**

## Env checklist (names only, no values)

Shared:

- `PAYMENT_CONNECTIONS_ENABLED` (default off)
- `PAYMENT_CONNECTIONS_ENCRYPTION_KEY` — dedicated 32-byte key, hex 64 or base64 32 bytes.
  Never reuse `IDENTIDAD_ENCRYPTION_KEY`, service-role JWT or a derived platform secret.
- `PAYMENT_CONNECTIONS_CALLBACK_ALLOWLIST` — comma-separated exact backend origins whose
  `/api/payments/connections/<provider>/callback` URI is permitted.
- `PAYMENT_CONNECTIONS_PRODUCTION_ENABLED` — explicit production opt-in, default false.
- `PAYMENT_CONNECTIONS_PRODUCTION_UI_ORIGIN` — production UI origin, HTTPS only and one exact
  known allowlist origin. The known allowlist is the production set already present in the
  server CORS configuration: `https://padbolmatch.com`, `https://www.padbolmatch.com`,
  `https://padbol.com`, `https://www.padbol.com`, `https://padbol-match-9abn.vercel.app`,
  `https://padbol-match-9abn-klwz8xz8w-padbol1.vercel.app`,
  `https://padbol-match.netlify.app`.
  `PAYMENT_CONNECTIONS_UI_ORIGIN` is accepted as an alias. No production origin is configured
  in this candidate; without it, production remains `not_configured`.
- `PAYMENT_CONNECTIONS_PRODUCTION_UI_ORIGIN` / alias never come from a callback or browser
  parameter. Staging defaults to `https://padbol-match-dev-juanpi.vercel.app`.
- `MERCADOPAGO_WEBHOOK_SECRET` and `STRIPE_CONNECT_WEBHOOK_SECRET` — existing checkout
  confirmation secrets. `payment-capabilities` requires the relevant provider secret and
  reports the safe code `confirmation_unavailable` (never the env names) while it is absent.

Mercado Pago:

- `MERCADOPAGO_CONNECT_CLIENT_ID`
- `MERCADOPAGO_CONNECT_CLIENT_SECRET`
- `MERCADOPAGO_CONNECT_REDIRECT_URI` (must be in the allowlist)

Stripe Connect Standard:

- `STRIPE_CONNECT_CLIENT_ID`
- `STRIPE_CONNECT_TEST_SECRET_KEY` — staging only; must start with `sk_test_`.
  `assertStagingIsolation()` still rejects `STRIPE_SECRET_KEY` in staging.
- `STRIPE_SECRET_KEY` — production branch only; must start with `sk_live_`. The production
  branch remains disabled unless the explicit production opt-in is true.
- `STRIPE_CONNECT_REDIRECT_URI` (must be in the allowlist)

Current QA has no provider OAuth values configured and outbound delivery is off, so provider
paths stay `not_configured`/`restricted`; the feature never fabricates `connected` or
`available`. No variable was set by this candidate.

## Endpoints and DTOs

Account linking (venue admin/superadmin):

1. `GET /api/admin/sedes/:id/payment-connections` — returns
   `{providers:{mercadopago:{status,can_connect,reason,missing},stripe:{...}}}`. Frontend
   statuses remain `ready`, `not_configured`, `pending`, `connected`, `restricted`, `error`.
2. `POST /api/admin/sedes/:id/payment-connections/:provider/connect` — bearer auth + current
   venue role; no browser access token; stores a SHA-256 state hash and encrypted PKCE verifier;
   returns `{authorization_url}`.
3. `GET /api/payments/connections/:provider/callback` — public provider redirect. Stores only
   an encrypted authorization code in the pending state row and returns to the configured UI
   origin. It never returns `code`, tokens or raw provider descriptions. The callback does not
   exchange or link anything.
4. `POST /api/admin/sedes/:id/payment-connections/:provider/complete` with `{state}` — bearer
   auth, exact state actor, current venue role, venue/provider/environment match. The
   transaction locks/consumes the state once, exchanges server-side, validates the provider
   account and capabilities, encrypts tokens and then persists the connection.

Availability for an explicit SKU choice:

5. `GET /api/sedes/:id/payment-capabilities` — valid bearer (any authenticated user) and the
   existing visible/bookable venue guard. It performs no provider HTTP call and returns only:
   `{manual_available:boolean,providers:[{provider:'mercadopago'|'stripe',available:boolean,reason:<safe code>}]}`.
   It never returns an account ID, token, capability detail or provider body.
   `available:true` requires flags + runtime environment/config, the provider's existing
   confirmation webhook secret, a connected row with valid stored capabilities and, for
   Mercado Pago, a present unexpired token that decrypts under its AAD. `manual_available` is read from the real `cobros_en_sede` settings/legacy method
   and never mutates `metodo_pago`, defaults or `cobros_en_sede`. Unknown/non-bookable/QA-hidden
   venues return 404. Uncertain/unavailable provider states are false with safe reasons such as
   `not_connected`, `revoked`, `capabilities_invalid`, `token_expired`, `token_invalid`,
   `confirmation_unavailable`, `not_configured`, `not_allowed`, `feature_disabled` or `qa_only`.
   Frontend 1a consumes this endpoint for an explicit user SKU selection; the checkout owner
   must revalidate the selected provider server-side.

Rate limits:

- Start, complete and callback share a separate **30 requests / 5 minutes per IP** limiter
  created with the existing `createRateLimiter`; it is not the checkout payments budget.
- Its warning path is normalized by the existing limiter (no query string, code or state).
  GET payment-connections and payment-capabilities are not part of this limiter.

OAuth state expires after 15 minutes; the authorization code expires after 10 minutes for
Mercado Pago and 5 minutes for Stripe. Expired state rows are pruned on status reads.

## Lifecycle: expiry, refresh, revocation

- Mercado Pago `expires_in` from the OAuth token response is persisted as
  `token_expires_at` (`timestamptz`, UTC).
- `refreshPaymentConnection(pool, {provider:'mercadopago', sedeId, accountId, environment, config, runtime, fetchImpl, now})`
  requires an exact `sedeId` (a caller that omits it fails with `PAYMENT_SEDE_ID_REQUIRED`;
  the 3359 checkout must pass it) and locks only that venue's row with
  `WHERE sede_id=$4 ... FOR UPDATE`. The same provider account may be linked to several
  venues with different AAD, so refresh never selects an arbitrary row. It serializes, rotates
  encrypted access/refresh tokens with the same purpose/venue/provider/account/environment
  AAD, updates `token_expires_at`, and records `refresh_rotated_at`. A concurrent caller that observes a
  fresh rotated token returns cached metadata without a second provider call.
- Refresh only uses the stored encrypted refresh token. There is no fallback to
  `MP_ACCESS_TOKEN`, `MERCADOPAGO_ACCESS_TOKEN`, a platform token or legacy `sedes` columns.
- A provider timeout or transport failure rolls back and leaves the row retryable. A provider
  `invalid_grant` revokes the connection, clears tokens/capabilities and records the safe
  `INVALID_GRANT` code. Late refresh after expiry is support code but is not proven against
  a real provider here; the availability endpoint keeps an expired MP token false/closed
  (`token_expired`) until a reviewed refresh succeeds. A missing Mercado Pago capability (`site_id`) invalidates stored
  capabilities with `CAPABILITIES_INVALID`. Provider test/live mode mismatches fail closed.
  Tests inject a fake provider fetch; no live provider call is made here.
- `revokePaymentConnection(pool, {provider, accountId, environment})` is exported from
  `lib/paymentConnectionLifecycle.js` for 3359's signed deauthorization event. It may revoke
  all venues linked to that signed provider account, sets `status=revoked`, clears
  tokens/capabilities and `token_expires_at`, records a safe code and makes **no provider HTTP
  call**. It is idempotent.
- The callback/complete OAuth path still persists the initial validated connection. This
  candidate does not add a checkout charge route or any webhook handler.

## Provider validation

- Mercado Pago: OAuth code exchange with PKCE `code_verifier`, `test_token` for test mode,
  strict `live_mode`, token `expires_in`, then `GET /users/me` with the seller token. Account
  ID comes from the provider response, never the browser.
- Stripe Connect Standard: OAuth code exchange with `read_write`, strict `livemode`, then
  `GET /v1/accounts/:id` with the platform secret. Only an existing Standard account with
  `charges_enabled`, `payouts_enabled` and active card_payments/transfers is accepted.
  No `accounts.create` and no TOS acceptance.
- `connected` requires the stored validated capability shape. This candidate adds explicit
  token-expiry and refresh lifecycle; continuous background revalidation of Stripe accounts
  remains outside this scope.

## Checkout / webhook gap (separate owner)

`server.js` and checkout/webhook files are **not modified by this candidate**.
Actor 3359's separate `JEFE29-PAYMENTS-CHECKOUT-CANDIDATO` owns routing. Its current candidate
imports the existing `PAYMENT_PROVIDERS`, `connectionAad`, `decryptPaymentSecret`,
`paymentEnvironment` and `readPaymentConnectionConfig` exports from
`lib/paymentConnections.js`; those exports/signatures remain compatible. It does not yet call
the new lifecycle helpers. For its signed deauthorization event it should use
`revokePaymentConnection` from `lib/paymentConnectionLifecycle.js`, and for an expiring
Mercado Pago token it should call `refreshPaymentConnection` with the exact `sedeId` before
resolving the seller token.
This OAuth/lifecycle candidate does not itself charge a venue, bind `event.account`, or change
MP webhook/checkout legacy behavior. The checkout owner must still revalidate the chosen SKU
and provider server-side, and must not use a platform fallback when a venue connection exists.

## Security notes

- No raw provider error body, description, access token, refresh token, authorization code,
  callback state or account ID is stored/returned where not needed. Raw descriptions are never
  persisted or reflected.
- Tokens and PKCE/code material are AES-256-GCM encrypted with a dedicated env key and
  purpose/venue/provider/account/environment AAD. There is no key fallback or generation.
- OAuth state is random, single-use, bound to actor + venue + provider + test/live environment,
  and stored only as a hash. Postgres transactional locking prevents replay/concurrent
  completion; provider failure rolls back and marks state failed with a safe code.
- Availability responses intentionally omit account IDs, ciphertext, provider capabilities
  and internal env/secret names. Provider availability is false while its checkout
  confirmation webhook secret is absent (`confirmation_unavailable`).

## Migration

- `supabase/migrations/20261218174220_payment_connection_lifecycle.sql` was generated with
  `supabase migration new` and is a candidate only; it was **not executed** on the target DB.
- `sql/candidates/20261218_payment_connection_lifecycle.sql` is the test/candidate copy.
- It adds `token_expires_at`, `refresh_rotated_at` and safe `last_error_code` to
  `payment_connections`; it inherits the existing RLS/grants (service_role only).
- The earlier OAuth candidate remains
  `supabase/migrations/20261218173452_payment_connections_oauth.sql` and
  `sql/candidates/20261218_payment_connections_oauth.sql`.
- Both migrations are applied only in ephemeral PGlite tests here.

## Official references consulted

- Stripe Connect OAuth reference: https://docs.stripe.com/connect/oauth-reference
- Mercado Pago OAuth token creation: https://www.mercadopago.com.ar/developers/es/docs/security/oauth/creation
