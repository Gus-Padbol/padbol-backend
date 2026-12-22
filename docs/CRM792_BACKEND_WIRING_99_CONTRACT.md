# CRM792 BACKEND WIRING 99 — strict channel evidence snapshot

Timestamp: `Date().toISOString()` in RESULT.json. Isolated candidate over base `badbc90`; no canonical/deploy/DB/env/provider change.

## Strict correction 99

- `lib/crmCommercialTeamApi.js`: channel entries are applied only when the probe result has `verified===true`, the known channel entry has `verified===true`, and `typeof connected === 'boolean'`. Global false with entry true, connected missing/null, and unknown-key-only results do not apply; those entries stay `unverified` with `connected:null` (never invented `unavailable`/`connected:false`). `probeVerified` is true only when at least one **known** channel evidence entry was actually applied. Explicit real disconnected evidence (`connected:false`) remains `verified:true` + `connection:'unavailable'`. `reconnectChannel` preserves explicit `reconnectAttempted:false`; legacy verified connectors without the field retain attempted=true.
- `lib/crmCommercialChannelProbe.js`: a snapshot is usable only with valid canonical `checkedAt` and a **complete** real safe result: all eight evidence fields are booleans, `metaPreflightPassed` is boolean, and `code` is non-empty; partial/error/malformed snapshots stay unverified. Complete preflight false => real disconnected (`connected:false` + unavailable); complete preflight true => connected. No `new Date()` per read; checkedAt is copied from snapshot.
- `lib/whatsappMetaStartupCheck.js`: existing runner remains the sole owner of startup IO/resubscribe; captures completed safe result + completion `checkedAt` closure only. Exact existing startup call/order preserved. Channels/reconnect never start the runner and cause 0 fetch/job/resubscribe mutation, including with `WHATSAPP_META_QA_RESUBSCRIBE_ONCE=true`.
- `lib/crmCommercialTeamBootstrap.js`: scoped `env` and `fetchImpl` are forwarded explicitly to `createCommercialTeamApi` and thus to injected consumers.
- `lib/crmCommercialQaBootstrap.js` / `server.js`: same QA guards, no new flags/provider; server passes existing probe snapshot reader. `sendApprovedTemplate` remains explicitly absent (generic safe Meta transport/recipient/catalog/dedup contract still missing); no fake ACK or template.
- Tests include strict positives with complete safe contract and negatives for global-false entry-true, connected missing/null, unknown-key-only, missing verified, global-only/empty/null, partial entries, thrown/error, incomplete snapshot, malformed checkedAt, real disconnected, pending snapshot, stable checkedAt, no runner/resubscribe IO, reconnectAttempted false, and scoped env/fetch identity.

## Remaining gaps

- `sendApprovedTemplate` F09 standard quote: no generic safe Meta transport/reusable approved template/recipient/one-off dedup contract. Historical HTML587 draft and `commercial_waiting_es_v1` fixtures/tests are not Meta approval. Default remains `TEMPLATE_TRANSPORT_UNAVAILABLE`.
- `channelProbe` only partial WhatsApp QA via existing startup snapshot; other four channels unverified; no generic five-channel probe/reconnect.
- Analysis/translation consumers remain explicit existing-only dependencies, disconnected by default; no GPT/OpenAI/provider activation; no new permissions.
