import test from 'node:test';
import assert from 'node:assert/strict';
import { createAltaSedeTransaction } from './altaSedeTransaction.js';

function fixture({ fail, decisionClock = '2026-12-10T10:00:02Z' } = {}) {
  const calls = []; const releases = []; let connectionId = 0;
  const pool = { async connect() {
    const id = ++connectionId;
    return { async query(sql, values) {
      calls.push({ id, sql, values });
      if (fail?.(sql)) throw new Error(`failed ${sql}`);
      return { rows: sql.startsWith('SELECT transaction_timestamp') ? [{ now: '2026-12-10T10:00:00Z' }]
        : sql.startsWith('SELECT clock_timestamp') ? [{ now: decisionClock }] : [] };
    }, release(error) { releases.push(error); } };
  } };
  return { calls, releases, repo: createAltaSedeTransaction({ pool, createTx: ({ query }) => ({ query }) }) };
}
test('single client, database clock, commit and invalidation', async () => {
  const {repo,calls,releases}=fixture(); let escaped;
  assert.throws(()=>repo.now(), /active/);
  assert.deepEqual(await repo.transaction(async tx=>{
    escaped=tx; const now=repo.now(); now.setUTCFullYear(2000);
    assert.equal(repo.now().toISOString(),'2026-12-10T10:00:00.000Z');
    await tx.query('INSERT INTO example VALUES ($1)',[42]); return {ok:true};
  }),{ok:true});
  assert.deepEqual(calls.map(x=>x.sql),['BEGIN','SELECT transaction_timestamp() AS now','INSERT INTO example VALUES ($1)','COMMIT']);
  assert.equal(new Set(calls.map(x=>x.id)).size,1);
  assert.throws(()=>escaped.query('SELECT 1'), /ended/);
  assert.throws(()=>repo.now(), /active/); assert.deepEqual(releases,[undefined]);
});
test('thrown write failure rolls back and preserves original error',async()=>{
  const {repo,calls,releases}=fixture();const error=new Error('write failed');
  await assert.rejects(repo.transaction(async tx=>{await tx.query('WRITE');throw error;}),e=>e===error);
  assert.equal(calls.at(-1).sql,'ROLLBACK');assert.deepEqual(releases,[undefined]);
});
test('business failure rolls back instead of committing',async()=>{
  const {repo,calls}=fixture();const result=await repo.transaction(async tx=>{await tx.query('WRITE');return {ok:false,status:409};});
  assert.equal(result.status,409);assert.equal(calls.at(-1).sql,'ROLLBACK');
});
test('rollback failure discards client and preserves write error',async()=>{
  const {repo,releases}=fixture({fail:sql=>sql==='ROLLBACK'});const original=new Error('original');
  await assert.rejects(repo.transaction(()=>{throw original;}),e=>e===original);
  assert.match(releases[0].message,/discard/);
});
test('commit failure attempts rollback and does not report success',async()=>{
  const {repo,calls,releases}=fixture({fail:sql=>sql==='COMMIT'});
  await assert.rejects(repo.transaction(()=>({ok:true})),/COMMIT/);assert.equal(calls.at(-1).sql,'ROLLBACK');assert.ok(releases[0] instanceof Error);
});
test('nested transaction rejected without second connection',async()=>{
  const {repo,calls}=fixture();await assert.rejects(repo.transaction(()=>repo.transaction(()=>({ok:true}))),/Nested/);
  assert.equal(calls.filter(x=>x.sql==='BEGIN').length,1);
});
test('concurrent transaction scopes remain independent',async()=>{
  const {repo,calls,releases}=fixture();let resume;const gate=new Promise(r=>{resume=r;});
  await Promise.all([repo.transaction(async tx=>{await gate;await tx.query('FIRST');return {ok:true};}),repo.transaction(async tx=>{await tx.query('SECOND');resume();return {ok:true};})]);
  assert.notEqual(calls.find(x=>x.sql==='FIRST').id,calls.find(x=>x.sql==='SECOND').id);assert.equal(releases.length,2);
});
test('begin failure discards connection',async()=>{
  const {repo,releases}=fixture({fail:sql=>sql==='BEGIN'});await assert.rejects(repo.transaction(()=>({ok:true})),/BEGIN/);assert.ok(releases[0] instanceof Error);
});

test('one-shot business rollback failure still discards client',async()=>{
  let failures=0;
  const {repo,releases,calls}=fixture({fail:sql=>sql==='ROLLBACK' && failures++===0});
  await assert.rejects(repo.transaction(()=>({ok:false})),/ROLLBACK/);
  assert.equal(calls.filter(x=>x.sql==='ROLLBACK').length,1);
  assert.ok(releases[0] instanceof Error);
});

test('commit and rollback failures discard connection, preserve commit failure',async()=>{
  const {repo,releases}=fixture({fail:sql=>sql==='COMMIT'||sql==='ROLLBACK'});
  await assert.rejects(repo.transaction(()=>({ok:true})),/failed COMMIT/);
  assert.ok(releases[0] instanceof Error);
});
test('database clock query failure rolls back and releases',async()=>{
  const {repo,calls,releases}=fixture({fail:sql=>sql.startsWith('SELECT transaction_timestamp')});
  await assert.rejects(repo.transaction(()=>({ok:true})),/transaction_timestamp/);
  assert.equal(calls.at(-1).sql,'ROLLBACK'); assert.deepEqual(releases,[undefined]);
});
test('transaction factory error rolls back before returning connection',async()=>{
  const calls=[];let released=false;const original=new Error('mapping unavailable');
  const repo=createAltaSedeTransaction({pool:{async connect(){return {
    async query(sql){calls.push(sql);return {rows:[{now:'2026-12-10T10:00:00Z'}]};},
    release(){released=true;},
  };}},createTx(){throw original;}});
  await assert.rejects(repo.transaction(()=>({ok:true})),e=>e===original);
  assert.equal(calls.at(-1),'ROLLBACK');assert.equal(released,true);
});
test('nested guard remains active while COMMIT is pending',async()=>{
  let duringCommit;let opens=0;
  const repo=createAltaSedeTransaction({pool:{async connect(){opens++;return {
    async query(sql){if(sql==='COMMIT') await duringCommit();return {rows:[{now:'2026-12-10T10:00:00Z'}]};},release(){},
  };}},createTx:()=>({})});
  await repo.transaction(async()=>{
    duringCommit=async()=>{await assert.rejects(repo.transaction(()=>({ok:true})),/Nested/);assert.throws(()=>repo.now(),/active/);};
    return {ok:true};
  });
  assert.equal(opens,1);
});

test('decision clock uses active transaction client and never replaces stable creation clock', async () => {
  const { repo, calls } = fixture();
  await assert.rejects(repo.decisionNow(), /active/);
  let escaped;
  await repo.transaction(async () => {
    escaped = () => repo.decisionNow();
    const decision = await repo.decisionNow();
    assert.equal(decision.toISOString(), '2026-12-10T10:00:02.000Z');
    decision.setUTCFullYear(2000);
    assert.equal(repo.now().toISOString(), '2026-12-10T10:00:00.000Z');
    return { ok: true };
  });
  const count = calls.length;
  await assert.rejects(escaped(), /active/);
  assert.equal(calls.length, count, 'No query outside a transaction');
  assert.equal(new Set(calls.map(call => call.id)).size, 1);
});

test('decision clock rejects invalid DB values and rolls back before any writes', async () => {
  for (const decisionClock of [null, undefined, '', 'not-a-date', true, 0, new Date(NaN)]) {
    // Explicit undefined would use the fixture default, so test an absent row
    // separately below and use null here for the missing-clock case.
    const fixtureClock = decisionClock === undefined ? null : decisionClock;
    const { repo, calls } = fixture({ decisionClock: fixtureClock });
    await assert.rejects(repo.transaction(async () => { await repo.decisionNow(); return { ok: true }; }), /decision clock/);
    assert.equal(calls.at(-1).sql, 'ROLLBACK');
  }
  const { repo, calls } = fixture({ fail: sql => sql.startsWith('SELECT clock_timestamp') });
  await assert.rejects(repo.transaction(async () => { await repo.decisionNow(); }), /clock_timestamp/);
  assert.equal(calls.at(-1).sql, 'ROLLBACK');
});

test('escaped decision clock is invalidated before pending COMMIT, without extra query', async () => {
  let escaped; const calls = [];
  const repo = createAltaSedeTransaction({ pool: { async connect() { return {
    async query(sql) {
      calls.push(sql);
      if (sql === 'COMMIT') {
        const before = calls.length;
        await assert.rejects(escaped(), /active/);
        assert.equal(calls.length, before);
      }
      return { rows: [{ now: '2026-12-10T10:00:00Z' }] };
    }, release() {},
  }; } }, createTx: () => ({}) });
  await repo.transaction(async () => { escaped = () => repo.decisionNow(); return { ok: true }; });
});
