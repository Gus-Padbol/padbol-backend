# CRM792 D06 generic approved-template transport — C108

Immutable isolated candidate over B `a626587b3cc0915ba0dc6b5b8f6ec4ddd6aa627a`; C107 preserved. No canonical commit, deploy, env, provider activation/IO, template/account/model/actor/resource/Stop, DDL except the disposable local PostgreSQL test database, or new table.

## C108 correction points

- API origin is now strictly explicit: the conversation origin must be a valid explicit WhatsApp origin and every inbound row must carry an explicit origin. Missing/empty conversation origin, missing row origin, or a row without the current origin is `TEMPLATE_WINDOW_UNKNOWN`; mixed other-origin rows are ignored, never merged. There is no fixed fallback. If a legacy QA projection does not provide origins, `TEMPLATE_WINDOW_UNKNOWN` is the correct fail-closed result. Future/malformed/missing dates remain closed.
- Boolean boundaries are literal: provider approval requires `approved === true` (strings/objects/1/null are rejected); sender revalidation requires `checked.ok === true` (string/1/null/{} cannot cancel as success). Existing other sender paths/norms are unchanged.
- Real end-to-end factory proof added in `lib/crm792Template108TransportPg.test.js`: default `createCommercialTemplateTransport` -> default SQL claim via pg.Pool -> existing sender hook -> dispatch SQL -> fake Meta fetch -> persisted reply. Includes positive human-body/sent/provider-id, same-UUID replay no provider call, missing ACK and HTTP false uncertain persistence + no fresh send, config/consent/recent-inbound changes inserted **after claim and before dispatch** by wrapping the test pool's claim query while the production factory stays unmodified, and a real sender hook loop with string/1/false/null/undefined/object `ok` values.
- Reuses 107's local PostgreSQL SQL chain/fixtures and its 48 tests; total focused suite now **50 PASS / 0 FAIL** with zero external network attempts.

## Files and evidence

Changed/new files: transport/API/bootstrap/sender, existing delivery-template window fixture adaptation, template transport/window tests, 107 PG test, new 108 PG transport test, SQL proposal, this document. `BASE-FULL-MANIFEST.json`, `CANDIDATE.diff`, `RESULT.json`, `TEST-RESULTS.log`, `LOCAL-PG-107.log`, `LOCAL-PG-108.log` and hashes are in the candidate directory.

## Still closed / gaps

- No real approved Meta template for the F09 standard quote exists in current evidence; fixture names are tests only. Transport fails `TEMPLATE_NOT_APPROVED` without a real catalog match.
- Consent requires both existing followup-plan evidence and structured `solicitudes_licencia` same-recipient WhatsApp-followup consent. No new consent contract/purpose was invented; the standard-quote consent gap remains closed.
- `server.js` unchanged; no resolver/transport injected or activated for QA. Injection remains documented in the code/candidate only.
