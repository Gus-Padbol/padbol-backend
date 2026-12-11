import { AsyncLocalStorage } from 'node:async_hooks';

/** PostgreSQL transaction boundary for alta. No pool construction, env or connection on import.
 * createTx must implement the canonical schema operations using ONLY its supplied query.
 * This is transaction infrastructure, not a complete persistence repository.
 */
export function createAltaSedeTransaction({ pool, createTx } = {}) {
  if (typeof pool?.connect !== 'function' || typeof createTx !== 'function') {
    throw new TypeError('pool.connect and createTx are required');
  }
  const context = new AsyncLocalStorage();
  return {
    now() {
      const scope = context.getStore();
      if (!scope?.active) throw new Error('now requires an active alta transaction');
      return new Date(scope.now.getTime());
    },
    async decisionNow() {
      const scope = context.getStore();
      if (!scope?.active || typeof scope.query !== 'function') throw new Error('decisionNow requires an active alta transaction');
      const { rows } = await scope.query('SELECT clock_timestamp() AS now');
      if (!scope.active) throw new Error('Alta transaction has ended');
      const value = rows?.[0]?.now;
      const clock = value instanceof Date ? new Date(value.getTime())
        : typeof value === 'string' && value.trim() ? new Date(value) : null;
      if (!clock || !Number.isFinite(clock.getTime())) throw new Error('Invalid PostgreSQL decision clock');
      return clock;
    },
    async transaction(fn) {
      if (typeof fn !== 'function') throw new TypeError('transaction callback required');
      if (context.getStore()?.inProgress) throw new Error('Nested alta transactions are not supported');
      const client = await pool.connect();
      const scope = { active: true, inProgress: true, now: null };
      let began = false;
      let discard;
      try {
        await client.query('BEGIN');
        began = true;
        const { rows } = await client.query('SELECT transaction_timestamp() AS now');
        scope.now = new Date(rows[0]?.now);
        if (!rows[0]?.now || !Number.isFinite(scope.now.getTime())) throw new Error('Invalid PostgreSQL transaction clock');
        return await context.run(scope, async () => {
          const query = (sql, values) => {
            if (!scope.active) throw new Error('Alta transaction has ended');
            return client.query(sql, values);
          };
          scope.query = query;
          const tx = await createTx({ query });
          const result = await fn(tx);
          // Service failures return {ok:false}; never commit writes from a failed operation.
          scope.active = false;
          if (result?.ok === false) {
            began = false; // A failed rollback is not retried on an uncertain connection.
            try { await client.query('ROLLBACK'); }
            catch (error) { discard = new Error('Alta rollback failed; discard connection'); throw error; }
          } else {
            try { await client.query('COMMIT'); }
            catch (error) { discard = new Error('Alta commit failed; discard connection'); throw error; }
          }
          began = false;
          return result;
        });
      } catch (error) {
        scope.active = false;
        if (began) {
          try { await client.query('ROLLBACK'); }
          catch { discard = new Error('Alta rollback failed; discard connection'); }
        } else {
          // BEGIN failure may leave connection state unknown.
          discard ||= new Error('Alta transaction could not start; discard connection');
        }
        throw error;
      } finally {
        scope.active = false;
        scope.inProgress = false;
        client.release(discard);
      }
    },
  };
}
