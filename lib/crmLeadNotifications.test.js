import test from 'node:test';
import assert from 'node:assert/strict';
import { createLeadNotificationService } from './crmLeadNotifications.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

function fakeDb(initialRows = [], { notificationsError = false, unreadError = false, updateError = false, countError = false, malformed = false, wrongReadId = false, insertAfterUpdate = false, insertError = false } = {}) {
  const rows = initialRows.map((row) => ({ ...row }));
  const calls = [];
  let inserted = false;
  const table = () => {
    const state = { kind: 'select', filters: [], selectOptions: null, update: null, insertRows: null, limit: null, order: null };
    const api = {
      select(_columns, options = {}) { state.secondSelect = true; state.selectOptions = options; return api; },
      update(values) { state.kind = 'update'; state.update = { ...values }; return api; },
      insert(values) { state.kind = 'insert'; state.insertRows = Array.isArray(values) ? values : [values]; return api; },
      eq(column, value) { state.filters.push({ type: 'eq', column, value }); return api; },
      is(column, value) { state.filters.push({ type: 'is', column, value }); return api; },
      order(column, options = {}) { state.order = { column, ascending: options.ascending !== false }; return api; },
      limit(value) { state.limit = value; return api; },
      maybeSingle() { return Promise.resolve(execute(state).maybe); },
      single() { return Promise.resolve(execute(state).single || execute(state).array); },
      then(resolve, reject) { return Promise.resolve(execute(state).array).then(resolve, reject); },
    };
    return api;
  };
  function matches(row, state) {
    return state.filters.every((filter) => filter.type === 'eq'
      ? String(row[filter.column] ?? '') === String(filter.value)
      : (filter.value === null ? row[filter.column] == null : row[filter.column] === filter.value));
  }
  function execute(state) {
    calls.push({ kind: state.kind, updates: state.update, filters: state.filters, selectOptions: state.selectOptions });
    if (state.kind === 'insert') {
      if (insertError) return { array: { data: null, error: { message: 'db insert failed' } }, maybe: { data: null, error: { message: 'db insert failed' } }, single: { data: null, error: { message: 'db insert failed' } } };
      const inserted = (state.insertRows || []).map((row, index) => ({ ...row, id: row.id || `99999999-9999-4999-8999-${String(index + 1).padStart(12, '0')}` }));
      rows.push(...inserted);
      return { array: { data: inserted, error: null }, maybe: { data: inserted[0] || null, error: null }, single: { data: inserted[0] || null, error: null } };
    }
    if (state.kind === 'update') {
      if (updateError) return { array: { data: null, error: { message: 'db update failed' } }, maybe: { data: null, error: { message: 'db update failed' } } };
      const matching = rows.filter((row) => matches(row, state));
      for (const row of matching) Object.assign(row, state.update);
      const selected = matching.map((row) => ({ ...row }));
      if (wrongReadId && selected.length) selected[0] = { ...selected[0], id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' };
      if (insertAfterUpdate && !inserted) { inserted = true; rows.push({ id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', user_id: A, created_at: '2026-12-21T16:00:00Z', read_at: null, title: 'Nuevo durante read-all' }); }
      if (state.secondSelect && state.selectOptions?.head) return { array: { data: null, error: null, count: selected.length }, maybe: { data: null, error: null } };
      return { array: { data: selected, error: null }, maybe: { data: selected[0] || null, error: null } };
    }
    if (state.selectOptions?.head) {
      if (unreadError || countError) return { array: { data: null, error: { message: 'count failed' }, count: null }, maybe: { data: null, error: { message: 'count failed' }, count: null } };
      return { array: { data: null, error: null, count: rows.filter((row) => matches(row, state)).length }, maybe: { data: null, error: null } };
    }
    if (notificationsError) return { array: { data: null, error: { message: 'read failed' } }, maybe: { data: null, error: { message: 'read failed' } } };
    if (malformed) return { array: { data: { nope: true }, error: null, count: 0 }, maybe: { data: { nope: true }, error: null } };
    const selected = rows.filter((row) => matches(row, state)).sort((a, b) => state.order?.ascending ? String(a.created_at).localeCompare(String(b.created_at)) : String(b.created_at).localeCompare(String(a.created_at)));
    const limited = state.limit == null ? selected : selected.slice(0, state.limit);
    return { array: { data: limited.map((row) => ({ ...row })), error: null, count: selected.length }, maybe: { data: limited[0] || null, error: null } };
  }
  return { rows, calls, db: { from: () => table() } };
}

function rowsFixture() {
  return [
    { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', user_id: A, created_at: '2026-12-21T10:00:00Z', read_at: null, title: 'Aviso A' },
    { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', user_id: A, created_at: '2026-12-21T09:00:00Z', read_at: '2026-12-21T09:30:00Z', title: 'Aviso A viejo' },
    { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', user_id: B, created_at: '2026-12-21T11:00:00Z', read_at: null, title: 'Aviso B' },
  ];
}

test('list returns only the authenticated user notifications and exact unread count', async () => {
  const fake = fakeDb(rowsFixture());
  const service = createLeadNotificationService({ db: fake.db });
  const result = await service.list(A);
  assert.deepEqual(result.notifications.map((row) => row.id), ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb']);
  assert.equal(result.unread, 1);
  assert.ok(fake.calls.every((call) => call.filters.some((filter) => filter.column === 'user_id' && filter.value === A)));
});

test('list throws a real 503 on notification or unread query failure and never returns an empty successful inbox', async () => {
  for (const options of [{ notificationsError: true }, { unreadError: true }, { malformed: true }]) {
    const service = createLeadNotificationService({ db: fakeDb(rowsFixture(), options).db });
    await assert.rejects(service.list(A), (error) => error.status === 503);
  }
});

test('markRead is owner-scoped, idempotent and returns the exact persisted read_at', async () => {
  const fake = fakeDb(rowsFixture());
  const service = createLeadNotificationService({ db: fake.db });
  const first = await service.markRead(A, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  assert.equal(first.ok, true);
  assert.equal(first.unread, 0);
  assert.equal(first.read_at, fake.rows[0].read_at);
  const second = await service.markRead(A, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  assert.equal(second.read_at, first.read_at);
  assert.equal(second.unread, 0);
  assert.equal(fake.rows[2].read_at, null, 'other user remains unread');
  assert.ok(fake.calls.some((call) => call.kind === 'update' && call.filters.some((filter) => filter.column === 'user_id' && filter.value === A)));
});

test('markRead cannot mark another user row or an invalid id', async () => {
  const fake = fakeDb(rowsFixture());
  const service = createLeadNotificationService({ db: fake.db });
  await assert.rejects(service.markRead(A, 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'), (error) => error.status === 404);
  const callsBeforeInvalid = fake.calls.length;
  await assert.rejects(service.markRead(A, 'not-a-uuid'), (error) => error.status === 404);
  assert.equal(fake.calls.length, callsBeforeInvalid);
  assert.equal(fake.rows[2].read_at, null);
});

test('markRead fails with 503 on update errors and readback failures', async () => {
  const updateFailure = createLeadNotificationService({ db: fakeDb(rowsFixture(), { updateError: true }).db });
  await assert.rejects(updateFailure.markRead(A, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'), (error) => error.status === 503);
  const countFailure = createLeadNotificationService({ db: fakeDb(rowsFixture(), { countError: true }).db });
  await assert.rejects(countFailure.markRead(A, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'), (error) => error.status === 503);
});

test('markAllRead returns the confirmed own IDs/read_at and the real unread count, idempotently', async () => {
  const fake = fakeDb(rowsFixture());
  const service = createLeadNotificationService({ db: fake.db });
  const first = await service.markAllRead(A);
  assert.equal(first.ok, true);
  assert.equal(first.updated, 1);
  assert.deepEqual(first.confirmed.map((row) => row.id), ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa']);
  assert.equal(first.confirmed[0].read_at, fake.rows[0].read_at);
  assert.equal(first.unread, 0);
  assert.equal(fake.rows[2].read_at, null, 'other user remains untouched');
  const second = await service.markAllRead(A);
  assert.equal(second.updated, 0);
  assert.deepEqual(second.confirmed, []);
  assert.equal(second.unread, 0);
});

test('markAllRead tolerates a new own notification arriving after the UPDATE and reports it unread', async () => {
  const fake = fakeDb(rowsFixture(), { insertAfterUpdate: true });
  const service = createLeadNotificationService({ db: fake.db });
  const result = await service.markAllRead(A);
  assert.equal(result.ok, true);
  assert.equal(result.updated, 1);
  assert.deepEqual(result.confirmed.map((row) => row.id), ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa']);
  assert.equal(result.unread, 1);
  assert.equal(fake.rows.find((row) => row.id === 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee').read_at, null);
});

test('markRead rejects a readback row whose id does not match the requested notification', async () => {
  const service = createLeadNotificationService({ db: fakeDb(rowsFixture(), { wrongReadId: true }).db });
  await assert.rejects(service.markRead(A, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'), (error) => error.status === 503);
});

test('markAllRead fails closed on update or unread readback errors', async () => {
  const updateFailure = createLeadNotificationService({ db: fakeDb(rowsFixture(), { updateError: true }).db });
  await assert.rejects(updateFailure.markAllRead(A), (error) => error.status === 503);
  const countFailure = createLeadNotificationService({ db: fakeDb(rowsFixture(), { countError: true }).db });
  await assert.rejects(countFailure.markAllRead(A), (error) => error.status === 503);
});


const QA_RUNTIME = { staging: true, mode: 'staging', outboundDeliveryEnabled: false, backgroundJobsEnabled: false, pushSendEnabled: false };
const PROD_RUNTIME = { staging: false, mode: 'production', outboundDeliveryEnabled: true, backgroundJobsEnabled: true, pushSendEnabled: true };

test('QA fixture creates one own test notification with zero provider calls and exact readback/read-all', async () => {
  const fake = fakeDb([]);
  const webPush = { notify: async () => { throw new Error('provider must not run in QA'); } };
  let providerCalls = 0;
  webPush.notify = async () => { providerCalls += 1; return { sent: 1 }; };
  const service = createLeadNotificationService({ db: fake.db, webPush, runtime: QA_RUNTIME });
  const fixture = await service.notifyTest(A);
  assert.equal(fixture.created, 1);
  assert.equal(fixture.sent, 0);
  assert.equal(providerCalls, 0);
  assert.equal(fake.rows.length, 1);
  assert.equal(fake.rows[0].user_id, A);
  assert.equal(fake.rows[0].case_type, 'test');
  assert.equal(fake.rows[0].id, fixture.id);
  const listed = await service.list(A);
  assert.equal(listed.notifications[0].id, fixture.id);
  assert.equal(listed.unread, 1);
  const read = await service.markRead(A, fixture.id);
  assert.equal(read.ok, true);
  assert.equal(read.id, fixture.id);
  assert.equal(read.read_at, fake.rows[0].read_at);
  const all = await service.markAllRead(A);
  assert.equal(all.unread, 0);
  assert.deepEqual(all.confirmed, []);
});

test('production runtime keeps provider delivery behavior exactly', async () => {
  const fake = fakeDb([]);
  let providerCalls = 0;
  const webPush = { notify: async ({ userId, payload }) => { providerCalls += 1; assert.equal(userId, A); assert.equal(typeof payload.title, 'string'); return { sent: 1 }; } };
  const service = createLeadNotificationService({ db: fake.db, webPush, runtime: PROD_RUNTIME });
  const fixture = await service.notifyTest(A);
  assert.equal(fixture.sent, 1);
  assert.equal(providerCalls, 1);
});
