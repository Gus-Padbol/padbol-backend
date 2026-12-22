import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { normalizeEmail, normalizePhone } from './crmContact.js';
import { updateManualLeadContactOnly } from './crmManualLeadContactOnly.js';
import { isExplicitManagementActivity } from './crmCommercialMetadata.js';

const ACTOR = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CONV_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const CONTACT_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const OTHER_CONTACT = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const NON_MANUAL = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

function createPoolWrapper(pglite) {
  return {
    async connect() {
      return {
        async query(text, params) {
          return pglite.query(text, params);
        },
        release() {},
      };
    },
  };
}

function createMockDb(pglite) {
  return {
    from(table) {
      const state = { table, filters: [], selectCols: '*', single: false };
      const builder = {
        select(cols) { state.selectCols = cols; return builder; },
        eq(col, val) { state.filters.push({ col, op: 'eq', val }); return builder; },
        neq(col, val) { state.filters.push({ col, op: 'neq', val }); return builder; },
        order() { return builder; },
        limit() { return builder; },
        maybeSingle() { state.single = true; return builder; },
        single() { state.single = true; return builder; },
        async then(resolve) {
          let where = '';
          const params = [];
          for (const f of state.filters) {
            const idx = params.length + 1;
            if (f.op === 'eq') {
              where += `${where ? ' AND ' : ' WHERE '}${f.col} = $${idx}`;
              params.push(f.val);
            } else if (f.op === 'neq') {
              where += `${where ? ' AND ' : ' WHERE '}${f.col} != $${idx}`;
              params.push(f.val);
            }
          }
          try {
            const { rows } = await pglite.query(`SELECT * FROM ${state.table}${where} LIMIT 200`, params);
            const data = state.single ? (rows[0] || null) : rows;
            return resolve({ data, error: null });
          } catch (error) {
            return resolve({ data: null, error });
          }
        },
      };
      builder.insert = (row) => {
        const keys = Object.keys(row);
        const vals = keys.map((_, i) => `$${i + 1}`);
        const params = keys.map(k => typeof row[k] === 'object' && row[k] !== null ? JSON.stringify(row[k]) : row[k]);
        return {
          select() { return this; },
          single() { return this; },
          async then(resolve) {
            try {
              await pglite.query(`INSERT INTO ${state.table} (${keys.join(',')}) VALUES (${vals.join(',')})`, params);
              return resolve({ data: row, error: null });
            } catch (error) {
              return resolve({ data: null, error });
            }
          },
        };
      };
      return builder;
    },
    async rpc(name, args) {
      if (name === 'crm_commercial_team_case_allowed') {
        const { rows } = await pglite.query(
          'SELECT crm_commercial_team_case_allowed($1, $2, $3) AS result',
          [args.p_actor, args.p_superadmin, args.p_assigned]
        );
        return { data: rows[0]?.result, error: null };
      }
      if (name === 'crm_commercial_team_role') {
        return { data: 'advisor', error: null };
      }
      return { data: null, error: null };
    },
  };
}

async function fixture(fn) {
  const pg = new PGlite();
  try {
    await pg.exec(`
      CREATE TABLE crm_contacts (
        id UUID PRIMARY KEY,
        nombre TEXT,
        email_normalized TEXT,
        phone_normalized TEXT,
        review_needed BOOLEAN DEFAULT FALSE,
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE crm_conversations (
        id UUID PRIMARY KEY,
        contact_id UUID REFERENCES crm_contacts(id),
        source_channel TEXT,
        source_ref TEXT,
        attempt_id TEXT,
        identity_used TEXT,
        origin TEXT,
        estado TEXT,
        operador TEXT,
        subject TEXT,
        inbound_body TEXT,
        next_step TEXT,
        qualification_data JSONB,
        received_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE crm_commercial_form_cases (
        conversation_id UUID PRIMARY KEY REFERENCES crm_conversations(id),
        assigned_user_id UUID,
        assignment_version INT DEFAULT 0,
        progress_state TEXT DEFAULT 'nuevo',
        commercial_next_step TEXT,
        next_contact_at TIMESTAMPTZ,
        reminder_hours INT[] DEFAULT '{24,8}',
        closure_outcome TEXT
      );
      CREATE TABLE crm_commercial_team_audit (
        id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        actor_id UUID NOT NULL,
        action TEXT NOT NULL,
        subject_id UUID NOT NULL,
        details JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE crm_activities (
        id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
        contact_id UUID NOT NULL,
        conversation_id UUID NOT NULL,
        activity_type TEXT NOT NULL,
        summary TEXT NOT NULL,
        author TEXT NOT NULL,
        outcome TEXT,
        next_step TEXT,
        follow_up_at TIMESTAMPTZ,
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE crm_commercial_advisors (
        user_id UUID PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE OR REPLACE FUNCTION crm_commercial_team_case_allowed(p_actor UUID, p_superadmin BOOLEAN, p_assigned UUID)
      RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
        SELECT p_superadmin = TRUE OR p_actor = p_assigned;
      $$;

      CREATE OR REPLACE FUNCTION crm_commercial_team_role(p_actor UUID, p_superadmin BOOLEAN)
      RETURNS TEXT LANGUAGE sql STABLE AS $$
        SELECT CASE WHEN p_superadmin THEN 'manager' ELSE 'advisor' END;
      $$;
    `);

    const qualData = JSON.stringify({
      manual: {
        version: 1,
        company: 'Padbol SA',
        country: 'Argentina',
        city: 'Buenos Aires',
        interest: 'cancha',
        source_detail: 'Referido',
        created_by: 'advisor@test.com',
        created_at: '2026-01-01T00:00:00Z',
        updated_by: 'advisor@test.com',
        updated_at: '2026-01-01T00:00:00Z',
        linked_conversations: [],
      },
      routing: { workflow: 'commercial_lead', country: 'Argentina' },
      form_submission: {
        form: 'manual',
        fields: {
          Nombre: 'Juan Pérez',
          Correo: 'juan@example.com',
          'Teléfono': '+5491155551234',
          'Empresa, club o sede': 'Padbol SA',
          'País': 'Argentina',
          Ciudad: 'Buenos Aires',
          workflow: 'commercial_lead',
        },
      },
      analysis: { score: 85, tags: ['hot_lead'] },
    });

    await pg.query(
      `INSERT INTO crm_contacts (id, nombre, email_normalized, phone_normalized)
       VALUES ($1, 'Juan Pérez', 'juan@example.com', '5491155551234')`,
      [CONTACT_ID]
    );
    await pg.query(
      `INSERT INTO crm_contacts (id, nombre, email_normalized, phone_normalized)
       VALUES ($1, 'Otro Contacto', 'otro@example.com', '5491155559999')`,
      [OTHER_CONTACT]
    );
    await pg.query(
      `INSERT INTO crm_conversations (id, contact_id, source_channel, source_ref, origin, estado, subject, inbound_body, next_step, qualification_data, received_at)
       VALUES ($1, $2, 'email', 'manual:test', 'manual', 'en_atencion', 'Carga manual · cancha', 'Notas iniciales', 'Llamar mañana', $3, '2026-01-01T00:00:00Z')`,
      [CONV_ID, CONTACT_ID, qualData]
    );
    await pg.query(
      `INSERT INTO crm_commercial_form_cases (conversation_id, assigned_user_id, assignment_version, progress_state, commercial_next_step, next_contact_at, reminder_hours, closure_outcome)
       VALUES ($1, $2, 2, 'en_atencion', 'Llamar mañana', '2026-02-01T10:00:00Z', '{24,8}', NULL)`,
      [CONV_ID, ACTOR]
    );
    await pg.query(
      `INSERT INTO crm_conversations (id, contact_id, source_channel, source_ref, origin, estado, subject, qualification_data, received_at)
       VALUES ($1, $2, 'email', 'web:test', 'web_form:landing', 'nuevo', 'Web form', '{}', '2026-01-01T00:00:00Z')`,
      [NON_MANUAL, CONTACT_ID]
    );
    await pg.query(
      `INSERT INTO crm_commercial_form_cases (conversation_id, assigned_user_id)
       VALUES ($1, $2)`,
      [NON_MANUAL, ACTOR]
    );
    await pg.query(
      `INSERT INTO crm_commercial_advisors (user_id, email, active)
       VALUES ($1, 'advisor@test.com', true)`,
      [ACTOR]
    );

    const pool = createPoolWrapper(pg);
    const db = createMockDb(pg);
    const ctx = { actor: ACTOR, superadmin: false, email: 'advisor@test.com' };

    await fn({ pg, pool, db, ctx });
  } finally {
    await pg.close();
  }
}

// --- Existing tests ---

test('rejects when actor is not assigned and not superadmin', () =>
  fixture(async ({ pool, db }) => {
    const ctx = { actor: OTHER, superadmin: false, email: 'other@test.com' };
    await assert.rejects(
      updateManualLeadContactOnly(pool, db, ctx, CONV_ID, { contactOnly: true, name: 'Nuevo' }),
      err => err.status === 404 && err.code === 'MANUAL_NOT_FOUND'
    );
    const client = await pool.connect();
    const { rows: auditRows } = await client.query('SELECT count(*) AS n FROM crm_commercial_team_audit');
    client.release();
    assert.equal(Number(auditRows[0].n), 0);
  })
);

test('superadmin CAN update foreign-assigned case', () =>
  fixture(async ({ pool, db }) => {
    const ctx = { actor: OTHER, superadmin: true, email: 'admin@test.com' };
    const result = await updateManualLeadContactOnly(pool, db, ctx, CONV_ID, {
      contactOnly: true,
      name: 'Admin Editó',
    });
    assert.equal(result.id, CONV_ID);
    assert.equal(result.contact.nombre, 'Admin Editó');
  })
);

test('rejects non-manual origin conversation', () =>
  fixture(async ({ pool, db, ctx }) => {
    await assert.rejects(
      updateManualLeadContactOnly(pool, db, ctx, NON_MANUAL, { contactOnly: true, name: 'X' }),
      err => err.status === 404 && err.code === 'MANUAL_NOT_FOUND'
    );
  })
);

test('rejects unknown fields in payload', () =>
  fixture(async ({ pool, db, ctx }) => {
    await assert.rejects(
      updateManualLeadContactOnly(pool, db, ctx, CONV_ID, { contactOnly: true, name: 'Ok', status: 'cerrado' }),
      err => err.status === 400 && err.code === 'MANUAL_INVALID_FIELD'
    );
    await assert.rejects(
      updateManualLeadContactOnly(pool, db, ctx, CONV_ID, { contactOnly: true, nextStep: 'hack' }),
      err => err.status === 400 && err.code === 'MANUAL_INVALID_FIELD'
    );
    await assert.rejects(
      updateManualLeadContactOnly(pool, db, ctx, CONV_ID, { contactOnly: true, closureOutcome: 'venta_concretada' }),
      err => err.status === 400 && err.code === 'MANUAL_INVALID_FIELD'
    );
  })
);

test('rejects payload without contactOnly flag', () =>
  fixture(async ({ pool, db, ctx }) => {
    await assert.rejects(
      updateManualLeadContactOnly(pool, db, ctx, CONV_ID, { name: 'No flag' }),
      err => err.status === 400
    );
  })
);

test('rejects payload with no contact fields', () =>
  fixture(async ({ pool, db, ctx }) => {
    await assert.rejects(
      updateManualLeadContactOnly(pool, db, ctx, CONV_ID, { contactOnly: true }),
      err => err.status === 400 && err.code === 'MANUAL_CONTACT_REQUIRED'
    );
  })
);

test('rejects invalid UUID', () =>
  fixture(async ({ pool, db, ctx }) => {
    await assert.rejects(
      updateManualLeadContactOnly(pool, db, ctx, 'not-a-uuid', { contactOnly: true, name: 'X' }),
      err => err.status === 404
    );
  })
);

test('returns 503 when pool is missing', async () => {
  await assert.rejects(
    updateManualLeadContactOnly(null, {}, { actor: ACTOR, superadmin: false }, CONV_ID, { contactOnly: true, name: 'X' }),
    err => err.status === 503 && err.code === 'MANUAL_POOL_UNAVAILABLE'
  );
});

test('duplicate email conflict returns 409 and rolls back', () =>
  fixture(async ({ pg, pool, db, ctx }) => {
    await assert.rejects(
      updateManualLeadContactOnly(pool, db, ctx, CONV_ID, { contactOnly: true, email: 'otro@example.com' }),
      err => err.status === 409 && err.code === 'MANUAL_IDENTITY_CONFLICT'
    );
    const { rows } = await pg.query('SELECT email_normalized FROM crm_contacts WHERE id = $1', [CONTACT_ID]);
    assert.equal(rows[0].email_normalized, 'juan@example.com');
  })
);

test('duplicate phone conflict returns 409 and rolls back', () =>
  fixture(async ({ pg, pool, db, ctx }) => {
    await assert.rejects(
      updateManualLeadContactOnly(pool, db, ctx, CONV_ID, { contactOnly: true, phone: '+54 9 11 5555-9999' }),
      err => err.status === 409 && err.code === 'MANUAL_IDENTITY_CONFLICT'
    );
    const { rows } = await pg.query('SELECT phone_normalized FROM crm_contacts WHERE id = $1', [CONTACT_ID]);
    assert.equal(rows[0].phone_normalized, '5491155551234');
  })
);

test('management and status fields are preserved after contact-only update', () =>
  fixture(async ({ pg, pool, db, ctx }) => {
    await updateManualLeadContactOnly(pool, db, ctx, CONV_ID, {
      contactOnly: true,
      name: 'Juan Actualizado',
      company: 'Nueva Empresa',
    });

    const { rows: caseRows } = await pg.query(
      'SELECT progress_state, commercial_next_step, next_contact_at, reminder_hours, closure_outcome, assigned_user_id, assignment_version FROM crm_commercial_form_cases WHERE conversation_id = $1',
      [CONV_ID]
    );
    assert.equal(caseRows[0].progress_state, 'en_atencion');
    assert.equal(caseRows[0].commercial_next_step, 'Llamar mañana');
    assert.equal(caseRows[0].assigned_user_id, ACTOR);
    assert.equal(caseRows[0].assignment_version, 2);
    assert.equal(caseRows[0].closure_outcome, null);

    const { rows: convRows } = await pg.query(
      'SELECT estado, subject, inbound_body, next_step FROM crm_conversations WHERE id = $1',
      [CONV_ID]
    );
    assert.equal(convRows[0].estado, 'en_atencion');
    assert.equal(convRows[0].subject, 'Carga manual · cancha');
    assert.equal(convRows[0].inbound_body, 'Notas iniciales');
    assert.equal(convRows[0].next_step, 'Llamar mañana');
  })
);

test('qualification_data preserves analysis, routing, and unrelated manual fields', () =>
  fixture(async ({ pg, pool, db, ctx }) => {
    await updateManualLeadContactOnly(pool, db, ctx, CONV_ID, {
      contactOnly: true,
      city: 'Córdoba',
    });

    const { rows } = await pg.query('SELECT qualification_data FROM crm_conversations WHERE id = $1', [CONV_ID]);
    const qd = rows[0].qualification_data;

    assert.deepEqual(qd.analysis, { score: 85, tags: ['hot_lead'] });
    assert.equal(qd.routing.workflow, 'commercial_lead');
    assert.equal(qd.routing.country, 'Argentina');
    assert.equal(qd.manual.version, 1);
    assert.equal(qd.manual.interest, 'cancha');
    assert.equal(qd.manual.source_detail, 'Referido');
    assert.equal(qd.manual.created_by, 'advisor@test.com');
    assert.equal(qd.manual.created_at, '2026-01-01T00:00:00Z');
    assert.deepEqual(qd.manual.linked_conversations, []);
    assert.equal(qd.form_submission.form, 'manual');
    assert.equal(qd.form_submission.fields.workflow, 'commercial_lead');

    assert.equal(qd.manual.city, 'Córdoba');
    assert.equal(qd.manual.company, 'Padbol SA');
    assert.equal(qd.manual.country, 'Argentina');
    assert.equal(qd.manual.updated_by, 'advisor@test.com');
    assert.ok(qd.manual.updated_at > '2026-01-01');
    assert.equal(qd.form_submission.fields.Ciudad, 'Córdoba');
  })
);

test('only edited fields change, unedited contact fields preserved', () =>
  fixture(async ({ pg, pool, db, ctx }) => {
    await updateManualLeadContactOnly(pool, db, ctx, CONV_ID, {
      contactOnly: true,
      email: 'nuevo@example.com',
    });

    const { rows } = await pg.query('SELECT nombre, email_normalized, phone_normalized FROM crm_contacts WHERE id = $1', [CONTACT_ID]);
    assert.equal(rows[0].nombre, 'Juan Pérez');
    assert.equal(rows[0].email_normalized, normalizeEmail('nuevo@example.com'));
    assert.equal(rows[0].phone_normalized, '5491155551234');
  })
);

test('audit record is written in same transaction', () =>
  fixture(async ({ pg, pool, db, ctx }) => {
    await updateManualLeadContactOnly(pool, db, ctx, CONV_ID, {
      contactOnly: true,
      name: 'Auditado',
    });

    const { rows } = await pg.query(
      'SELECT actor_id, action, subject_id, details FROM crm_commercial_team_audit'
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].actor_id, ACTOR);
    assert.equal(rows[0].action, 'manual_lead_contact_updated');
    assert.equal(rows[0].subject_id, CONV_ID);
    assert.ok(rows[0].details.fields_updated.includes('name'));
  })
);

test('rollback on audit failure (dropped table)', () =>
  fixture(async ({ pg, pool, db, ctx }) => {
    await pg.exec('DROP TABLE crm_commercial_team_audit');
    await assert.rejects(
      updateManualLeadContactOnly(pool, db, ctx, CONV_ID, { contactOnly: true, name: 'Fail' }),
      err => err instanceof Error
    );
    const { rows } = await pg.query('SELECT nombre FROM crm_contacts WHERE id = $1', [CONTACT_ID]);
    assert.equal(rows[0].nombre, 'Juan Pérez');
  })
);

test('proper readback structure returned', () =>
  fixture(async ({ pool, db, ctx }) => {
    const result = await updateManualLeadContactOnly(pool, db, ctx, CONV_ID, {
      contactOnly: true,
      name: 'Readback Test',
      company: 'Readback Co',
    });

    assert.equal(result.id, CONV_ID);
    assert.equal(result.manual, true);
    assert.equal(result.origin, 'manual');
    assert.ok(result.contact);
    assert.equal(result.contact.id, CONTACT_ID);
    assert.equal(result.contact.nombre, 'Readback Test');
    assert.ok(result.manualData);
    assert.equal(result.status, 'en_atencion');
    assert.equal(result.nextStep, 'Llamar mañana');
  })
);

// --- New tests ---

test('pool without connect function returns 503', async () => {
  await assert.rejects(
    updateManualLeadContactOnly({ notConnect: true }, {}, { actor: ACTOR, superadmin: false }, CONV_ID, { contactOnly: true, name: 'X' }),
    err => err.status === 503 && err.code === 'MANUAL_POOL_UNAVAILABLE'
  );
});

test('invalid actor UUID returns 403', async () => {
  await assert.rejects(
    updateManualLeadContactOnly({ connect: async () => ({}) }, {}, { actor: 'not-uuid', superadmin: false }, CONV_ID, { contactOnly: true, name: 'X' }),
    err => err.status === 403 && err.code === 'MANUAL_UNAUTHORIZED'
  );
});

test('non-boolean superadmin returns 403', async () => {
  await assert.rejects(
    updateManualLeadContactOnly({ connect: async () => ({}) }, {}, { actor: ACTOR, superadmin: 'yes' }, CONV_ID, { contactOnly: true, name: 'X' }),
    err => err.status === 403 && err.code === 'MANUAL_UNAUTHORIZED'
  );
});

test('missing ctx returns 403', async () => {
  await assert.rejects(
    updateManualLeadContactOnly({ connect: async () => ({}) }, {}, null, CONV_ID, { contactOnly: true, name: 'X' }),
    err => err.status === 403 && err.code === 'MANUAL_UNAUTHORIZED'
  );
});

test('invalid email format returns 400', () =>
  fixture(async ({ pool, db, ctx }) => {
    await assert.rejects(
      updateManualLeadContactOnly(pool, db, ctx, CONV_ID, { contactOnly: true, email: 'not-an-email' }),
      err => err.status === 400 && err.code === 'MANUAL_INVALID_EMAIL'
    );
  })
);

test('invalid phone format returns 400', () =>
  fixture(async ({ pool, db, ctx }) => {
    await assert.rejects(
      updateManualLeadContactOnly(pool, db, ctx, CONV_ID, { contactOnly: true, phone: 'abc-not-phone' }),
      err => err.status === 400 && err.code === 'MANUAL_INVALID_PHONE'
    );
  })
);

test('object value for contact field returns 400 (no coercion)', () =>
  fixture(async ({ pool, db, ctx }) => {
    await assert.rejects(
      updateManualLeadContactOnly(pool, db, ctx, CONV_ID, { contactOnly: true, name: { first: 'Juan' } }),
      err => err.status === 400 && err.code === 'MANUAL_INVALID_FIELD'
    );
  })
);

test('array value for contact field returns 400 (no coercion)', () =>
  fixture(async ({ pool, db, ctx }) => {
    await assert.rejects(
      updateManualLeadContactOnly(pool, db, ctx, CONV_ID, { contactOnly: true, email: ['a@b.com'] }),
      err => err.status === 400 && err.code === 'MANUAL_INVALID_FIELD'
    );
  })
);

test('clearing both email and phone returns 400 and rolls back', () =>
  fixture(async ({ pg, pool, db, ctx }) => {
    await assert.rejects(
      updateManualLeadContactOnly(pool, db, ctx, CONV_ID, { contactOnly: true, email: '', phone: '' }),
      err => err.status === 400 && err.code === 'MANUAL_CONTACT_REQUIRED'
    );
    const { rows } = await pg.query('SELECT email_normalized, phone_normalized FROM crm_contacts WHERE id = $1', [CONTACT_ID]);
    assert.equal(rows[0].email_normalized, 'juan@example.com');
    assert.equal(rows[0].phone_normalized, '5491155551234');
  })
);

test('malformed qualification_data (scalar) fails closed and rolls back', () =>
  fixture(async ({ pg, pool, db, ctx }) => {
    await pg.query("UPDATE crm_conversations SET qualification_data = '42'::jsonb WHERE id = $1", [CONV_ID]);
    await assert.rejects(
      updateManualLeadContactOnly(pool, db, ctx, CONV_ID, { contactOnly: true, name: 'Bad' }),
      err => err.status === 500 && err.code === 'MANUAL_DATA_CORRUPT'
    );
    const { rows } = await pg.query('SELECT nombre FROM crm_contacts WHERE id = $1', [CONTACT_ID]);
    assert.equal(rows[0].nombre, 'Juan Pérez');
  })
);

test('malformed qualification_data (array) fails closed and rolls back', () =>
  fixture(async ({ pg, pool, db, ctx }) => {
    await pg.query("UPDATE crm_conversations SET qualification_data = '[1,2,3]'::jsonb WHERE id = $1", [CONV_ID]);
    await assert.rejects(
      updateManualLeadContactOnly(pool, db, ctx, CONV_ID, { contactOnly: true, name: 'Bad' }),
      err => err.status === 500 && err.code === 'MANUAL_DATA_CORRUPT'
    );
    const { rows } = await pg.query('SELECT nombre FROM crm_contacts WHERE id = $1', [CONTACT_ID]);
    assert.equal(rows[0].nombre, 'Juan Pérez');
  })
);

test('malformed qualification_data.manual (string) fails closed', () =>
  fixture(async ({ pg, pool, db, ctx }) => {
    await pg.query(
      'UPDATE crm_conversations SET qualification_data = $1 WHERE id = $2',
      [JSON.stringify({ manual: 'not an object', form_submission: { fields: {} } }), CONV_ID]
    );
    await assert.rejects(
      updateManualLeadContactOnly(pool, db, ctx, CONV_ID, { contactOnly: true, name: 'Bad' }),
      err => err.status === 500 && err.code === 'MANUAL_DATA_CORRUPT'
    );
  })
);

test('malformed qualification_data.form_submission.fields (array) fails closed', () =>
  fixture(async ({ pg, pool, db, ctx }) => {
    await pg.query(
      'UPDATE crm_conversations SET qualification_data = $1 WHERE id = $2',
      [JSON.stringify({ manual: {}, form_submission: { fields: [1, 2] } }), CONV_ID]
    );
    await assert.rejects(
      updateManualLeadContactOnly(pool, db, ctx, CONV_ID, { contactOnly: true, name: 'Bad' }),
      err => err.status === 500 && err.code === 'MANUAL_DATA_CORRUPT'
    );
  })
);

test('form_submission.fields preserves unedited fields byte-for-byte', () =>
  fixture(async ({ pg, pool, db, ctx }) => {
    const customQd = {
      manual: { version: 1, company: 'Padbol SA', country: 'Argentina', city: 'Buenos Aires' },
      form_submission: {
        form: 'manual',
        fields: {
          Nombre: 'Display Name Different',
          Correo: 'display@different.com',
          'Teléfono': '+0000000000',
          'Empresa, club o sede': 'Display Company',
          'País': 'Display Country',
          Ciudad: 'Display City',
          workflow: 'commercial_lead',
          customField: 'must survive',
        },
      },
      analysis: { score: 99 },
    };
    await pg.query('UPDATE crm_conversations SET qualification_data = $1 WHERE id = $2', [JSON.stringify(customQd), CONV_ID]);

    await updateManualLeadContactOnly(pool, db, ctx, CONV_ID, { contactOnly: true, city: 'Rosario' });

    const { rows } = await pg.query('SELECT qualification_data FROM crm_conversations WHERE id = $1', [CONV_ID]);
    const qd = rows[0].qualification_data;

    assert.equal(qd.form_submission.fields.Nombre, 'Display Name Different');
    assert.equal(qd.form_submission.fields.Correo, 'display@different.com');
    assert.equal(qd.form_submission.fields['Teléfono'], '+0000000000');
    assert.equal(qd.form_submission.fields['Empresa, club o sede'], 'Display Company');
    assert.equal(qd.form_submission.fields['País'], 'Display Country');
    assert.equal(qd.form_submission.fields.Ciudad, 'Rosario');
    assert.equal(qd.form_submission.fields.customField, 'must survive');
    assert.equal(qd.form_submission.fields.workflow, 'commercial_lead');
    assert.deepEqual(qd.analysis, { score: 99 });
    assert.equal(qd.form_submission.form, 'manual');
  })
);

test('zero affected rows on contact UPDATE fails and rolls back', async () => {
  const mockPool = {
    connect: async () => ({
      async query(text) {
        if (text === 'BEGIN' || text === 'ROLLBACK') return { rows: [] };
        if (text.includes('crm_conversations') && text.includes('FOR UPDATE')) {
          return { rows: [{ id: CONV_ID, contact_id: CONTACT_ID, origin: 'manual', qualification_data: { manual: {}, form_submission: { fields: {} } } }] };
        }
        if (text.includes('crm_commercial_form_cases') && text.includes('FOR UPDATE')) {
          return { rows: [{ conversation_id: CONV_ID, assigned_user_id: ACTOR }] };
        }
        if (text.includes('crm_contacts') && text.includes('FOR UPDATE')) {
          return { rows: [{ id: CONTACT_ID, nombre: 'Test', email_normalized: 'test@example.com', phone_normalized: '1234567890' }] };
        }
        if (text.includes('case_allowed')) {
          return { rows: [{ allowed: true }] };
        }
        if (text.includes('UPDATE') && text.includes('RETURNING')) {
          return { rows: [] };
        }
        return { rows: [] };
      },
      release() {},
    }),
  };

  await assert.rejects(
    updateManualLeadContactOnly(mockPool, {}, { actor: ACTOR, superadmin: true, email: 'a@b.com' }, CONV_ID, { contactOnly: true, name: 'Ghost' }),
    err => err.status === 500 && err.code === 'MANUAL_UPDATE_FAILED'
  );
});

test('database 23505 race maps to 409 safe message without raw SQL details', async () => {
  const mockPool = {
    connect: async () => ({
      async query(text) {
        if (text === 'BEGIN' || text === 'ROLLBACK') return { rows: [] };
        if (text.includes('crm_conversations') && text.includes('FOR UPDATE')) {
          return { rows: [{ id: CONV_ID, contact_id: CONTACT_ID, origin: 'manual', qualification_data: { manual: {}, form_submission: { fields: {} } } }] };
        }
        if (text.includes('crm_commercial_form_cases') && text.includes('FOR UPDATE')) {
          return { rows: [{ conversation_id: CONV_ID, assigned_user_id: ACTOR }] };
        }
        if (text.includes('crm_contacts') && text.includes('FOR UPDATE')) {
          return { rows: [{ id: CONTACT_ID, nombre: 'Test', email_normalized: 'old@example.com', phone_normalized: '1234567890' }] };
        }
        if (text.includes('case_allowed')) {
          return { rows: [{ allowed: true }] };
        }
        if (text.includes('SELECT id FROM') && text.includes('email_normalized')) {
          return { rows: [] };
        }
        if (text.includes('UPDATE') && text.includes('crm_contacts')) {
          const err = new Error('duplicate key value violates unique constraint "crm_contacts_email_key"');
          err.code = '23505';
          err.detail = 'Key (email_normalized)=(race@example.com) already exists.';
          throw err;
        }
        return { rows: [] };
      },
      release() {},
    }),
  };

  await assert.rejects(
    updateManualLeadContactOnly(mockPool, {}, { actor: ACTOR, superadmin: true, email: 'a@b.com' }, CONV_ID, { contactOnly: true, email: 'race@example.com' }),
    err => {
      return err.status === 409
        && err.code === 'MANUAL_IDENTITY_CONFLICT'
        && !err.message.includes('duplicate key')
        && !err.message.includes('23505')
        && !err.message.includes('crm_contacts_email_key');
    }
  );
});

test('readback failure after commit returns 503 MANUAL_READBACK_FAILED and data is committed', () =>
  fixture(async ({ pg, pool, ctx }) => {
    const failDb = {
      from() {
        const chain = {
          select() { return chain; },
          eq() { return chain; },
          neq() { return chain; },
          order() { return chain; },
          limit() { return chain; },
          maybeSingle() { return chain; },
          single() { return chain; },
          then(resolve) { return resolve({ data: null, error: new Error('connection lost') }); },
        };
        return chain;
      },
      async rpc() { return { data: null, error: new Error('connection lost') }; },
    };

    await assert.rejects(
      updateManualLeadContactOnly(pool, failDb, ctx, CONV_ID, { contactOnly: true, name: 'Committed But Unreadable' }),
      err => err.status === 503 && err.code === 'MANUAL_READBACK_FAILED'
    );

    const { rows } = await pg.query('SELECT nombre FROM crm_contacts WHERE id = $1', [CONTACT_ID]);
    assert.equal(rows[0].nombre, 'Committed But Unreadable');

    const { rows: auditRows } = await pg.query('SELECT count(*) AS n FROM crm_commercial_team_audit');
    assert.equal(Number(auditRows[0].n), 1);
  })
);

test('null qualification_data treated as empty object', () =>
  fixture(async ({ pg, pool, db, ctx }) => {
    await pg.query('UPDATE crm_conversations SET qualification_data = NULL WHERE id = $1', [CONV_ID]);
    await updateManualLeadContactOnly(pool, db, ctx, CONV_ID, { contactOnly: true, company: 'NullQD Co' });

    const { rows } = await pg.query('SELECT qualification_data FROM crm_conversations WHERE id = $1', [CONV_ID]);
    const qd = rows[0].qualification_data;
    assert.equal(qd.manual.company, 'NullQD Co');
    assert.ok(qd.form_submission);
    assert.equal(qd.form_submission.fields['Empresa, club o sede'], 'NullQD Co');
  })
);

test('unauthorized actor does not mutate any data', () =>
  fixture(async ({ pg, pool, db }) => {
    const ctx = { actor: OTHER, superadmin: false, email: 'other@test.com' };
    await assert.rejects(
      updateManualLeadContactOnly(pool, db, ctx, CONV_ID, { contactOnly: true, name: 'Hacker', email: 'hacker@evil.com' }),
      err => err.status === 404
    );
    const { rows: contactRows } = await pg.query('SELECT nombre, email_normalized FROM crm_contacts WHERE id = $1', [CONTACT_ID]);
    assert.equal(contactRows[0].nombre, 'Juan Pérez');
    assert.equal(contactRows[0].email_normalized, 'juan@example.com');
    const { rows: convRows } = await pg.query('SELECT qualification_data FROM crm_conversations WHERE id = $1', [CONV_ID]);
    assert.equal(convRows[0].qualification_data.manual.company, 'Padbol SA');
  })
);

test('ROOT: numeric, boolean and oversize fields never open a transaction', async () => {
  let connects = 0;
  const pool = {connect() { connects += 1; throw Error('must not connect'); }};
  const ctx = {actor: ACTOR, superadmin: false};
  for (const input of [{name: 123}, {city: true}, {phone: 5491155551234},
    ...Object.entries({name:160,email:254,phone:32,company:160,country:120,city:120})
      .map(([key,max]) => ({[key]:'A'.repeat(max+1)}))]) {
    await assert.rejects(updateManualLeadContactOnly(pool, {}, ctx, CONV_ID, {contactOnly:true,...input}),
      error => error.status === 400 && error.code === 'MANUAL_INVALID_FIELD');
  }
  assert.equal(connects, 0);
});

test('ROOT: connection errors have a safe503 without database details', async () => {
  const pool = {async connect() { throw Error('private database host unreachable'); }};
  await assert.rejects(updateManualLeadContactOnly(pool, {}, {actor:ACTOR,superadmin:false}, CONV_ID, {contactOnly:true,name:'QA'}),
    error => error.status === 503 && error.code === 'MANUAL_POOL_UNAVAILABLE' && !error.message.includes('private database'));
});

test('ROOT: zero conversation update rolls back an actual contact change and audit', () =>
  fixture(async ({pg, pool, db, ctx}) => {
    let released = false;
    const wrapped = {async connect() {
      const client = await pool.connect();
      return {async query(sql, params) {
        const result = await client.query(sql, params);
        return /^UPDATE public\.crm_conversations/.test(sql) ? {...result,rows:[]} : result;
      },release() {released = true;client.release();}};
    }};
    await assert.rejects(updateManualLeadContactOnly(wrapped, db, ctx, CONV_ID, {contactOnly:true,name:'Must roll back'}),
      error => error.status === 500 && error.code === 'MANUAL_UPDATE_FAILED');
    assert.equal((await pg.query('SELECT nombre FROM crm_contacts WHERE id=$1',[CONTACT_ID])).rows[0].nombre,'Juan Pérez');
    assert.equal(Number((await pg.query('SELECT count(*) AS n FROM crm_commercial_team_audit')).rows[0].n),0);
    assert.equal(released,true);
  })
);

test('ROOT: malformed form_submission fails closed before any contact mutation', () =>
  fixture(async ({pg,pool,db,ctx}) => {
    await pg.query('UPDATE crm_conversations SET qualification_data=$1 WHERE id=$2',
      [JSON.stringify({manual:{company:'Keep'},form_submission:'corrupt'}),CONV_ID]);
    await assert.rejects(updateManualLeadContactOnly(pool,db,ctx,CONV_ID,{contactOnly:true,name:'Must roll back'}),
      error => error.status===500 && error.code==='MANUAL_DATA_CORRUPT');
    assert.equal((await pg.query('SELECT nombre FROM crm_contacts WHERE id=$1',[CONTACT_ID])).rows[0].nombre,'Juan Pérez');
    assert.equal(Number((await pg.query('SELECT count(*) AS n FROM crm_commercial_team_audit')).rows[0].n),0);
  })
);

test('ROOT: an unexpected audit error is sanitized and rolls back the transaction', () =>
  fixture(async ({pg,pool,db,ctx}) => {
    const wrapped = {async connect() {
      const client = await pool.connect();
      return {query(sql,params) {
        if (/^INSERT INTO public\.crm_commercial_team_audit/.test(sql)) throw Error('private SQL audit relation detail');
        return client.query(sql,params);
      },release() {client.release();}};
    }};
    await assert.rejects(updateManualLeadContactOnly(wrapped,db,ctx,CONV_ID,{contactOnly:true,name:'Must roll back'}),
      error => error.status===503 && error.code==='MANUAL_UPDATE_FAILED' && !error.message.includes('private SQL'));
    assert.equal((await pg.query('SELECT nombre FROM crm_contacts WHERE id=$1',[CONTACT_ID])).rows[0].nombre,'Juan Pérez');
    assert.equal(Number((await pg.query('SELECT count(*) AS n FROM crm_commercial_team_audit')).rows[0].n),0);
  })
);


test('history note in DTO activities with correct actor name, field labels, and isExplicitManagementActivity false', () =>
  fixture(async ({ pg, pool, db, ctx }) => {
    await pg.query('ALTER TABLE crm_commercial_advisors ADD COLUMN name TEXT');
    await pg.query("UPDATE crm_commercial_advisors SET name='Test Advisor' WHERE user_id=$1", [ACTOR]);
    const result = await updateManualLeadContactOnly(pool, db, ctx, CONV_ID, {
      contactOnly: true,
      name: 'Editado',
      company: 'Nueva Empresa',
    });

    const { rows: actRows } = await pg.query(
      'SELECT id, contact_id, conversation_id, activity_type, summary, author FROM crm_activities WHERE conversation_id = $1',
      [CONV_ID]
    );
    assert.equal(actRows.length, 1);
    assert.equal(actRows[0].contact_id, CONTACT_ID);
    assert.equal(actRows[0].conversation_id, CONV_ID);
    assert.equal(actRows[0].activity_type, 'note');
    assert.ok(actRows[0].summary.includes('Test Advisor'));
    assert.ok(actRows[0].summary.includes('Nombre'));
    assert.ok(actRows[0].summary.includes('Empresa, club o sede'));
    assert.equal(actRows[0].author, 'system:contact-edit:' + ACTOR);

    assert.equal(isExplicitManagementActivity(actRows[0]), false);

    const { rows: auditRows } = await pg.query('SELECT details FROM crm_commercial_team_audit');
    assert.equal(auditRows.length, 1);
    assert.equal(auditRows[0].details.activity_id, actRows[0].id);

    assert.ok(Array.isArray(result.activities));
    const note = result.activities.find(a => a.activity_type === 'note' && a.author === 'system:contact-edit:' + ACTOR);
    assert.ok(note, 'DTO activities must contain the history note');
    assert.ok(note.summary.includes('Test Advisor'));
  })
);

test('history INSERT failure rolls back contact, qualification, and audit', () =>
  fixture(async ({ pg, pool, db, ctx }) => {
    await pg.exec('DROP TABLE crm_activities');
    await assert.rejects(
      updateManualLeadContactOnly(pool, db, ctx, CONV_ID, { contactOnly: true, name: 'Must roll back' }),
      err => err instanceof Error
    );
    const { rows: contactRows } = await pg.query('SELECT nombre FROM crm_contacts WHERE id = $1', [CONTACT_ID]);
    assert.equal(contactRows[0].nombre, 'Juan Pérez');
    assert.equal(Number((await pg.query('SELECT count(*) AS n FROM crm_commercial_team_audit')).rows[0].n), 0);
  })
);

test('audit INSERT failure also rolls back newly inserted history note', () =>
  fixture(async ({ pg, pool, db, ctx }) => {
    const wrapped = {
      async connect() {
        const client = await pool.connect();
        return {
          query(sql, params) {
            if (/^INSERT INTO public\.crm_commercial_team_audit/.test(sql)) throw Error('audit failure');
            return client.query(sql, params);
          },
          release() { client.release(); },
        };
      },
    };
    await assert.rejects(
      updateManualLeadContactOnly(wrapped, db, ctx, CONV_ID, { contactOnly: true, name: 'Must roll back' }),
      err => err instanceof Error
    );
    const { rows: contactRows } = await pg.query('SELECT nombre FROM crm_contacts WHERE id = $1', [CONTACT_ID]);
    assert.equal(contactRows[0].nombre, 'Juan Pérez');
    const { rows: actRows } = await pg.query('SELECT count(*) AS n FROM crm_activities WHERE conversation_id = $1', [CONV_ID]);
    assert.equal(Number(actRows[0].n), 0);
    assert.equal(Number((await pg.query('SELECT count(*) AS n FROM crm_commercial_team_audit')).rows[0].n), 0);
  })
);

test('ROOT history: blank advisor label uses the authenticated email and never edited contact name', () =>
  fixture(async ({pg,pool,db,ctx}) => {
    await pg.query('ALTER TABLE crm_commercial_advisors ADD COLUMN name TEXT');
    await pg.query("UPDATE crm_commercial_advisors SET name='  ' WHERE user_id=$1",[ACTOR]);
    const result=await updateManualLeadContactOnly(pool,db,ctx,CONV_ID,{contactOnly:true,name:'Not the advisor'});
    const note=result.activities.find(row=>row.author==='system:contact-edit:'+ACTOR);
    assert.ok(note.summary.includes('advisor@test.com'));
    assert.ok(!note.summary.includes('Not the advisor'));
    assert.equal(isExplicitManagementActivity(note),false);
  })
);

test('ROOT history: missing advisor record uses verified actor identity with one audit pointer', () =>
  fixture(async ({pg,pool,db,ctx}) => {
    await pg.query('DELETE FROM crm_commercial_advisors WHERE user_id=$1',[ACTOR]);
    const result=await updateManualLeadContactOnly(pool,db,{...ctx,superadmin:true},CONV_ID,{contactOnly:true,city:'Rosario'});
    const note=result.activities.find(row=>row.author==='system:contact-edit:'+ACTOR);
    assert.ok(note.summary.includes('advisor@test.com'));
    assert.ok(note.summary.includes('Ciudad'));
    assert.ok(!note.summary.includes('Rosario'));
    const audit=(await pg.query('SELECT details FROM crm_commercial_team_audit')).rows;
    assert.equal(audit.length,1);
    assert.equal(audit[0].details.activity_id,note.id);
  })
);

test('REGRESSION: actual no-name advisor schema — city edit preserves fields, one activity+audit, actor email in note', () =>
  fixture(async ({pg, pool, db, ctx}) => {
    const result = await updateManualLeadContactOnly(pool, db, ctx, CONV_ID, {
      contactOnly: true,
      city: 'Mendoza',
    });

    assert.equal(result.id, CONV_ID);

    const {rows: convRows} = await pg.query('SELECT qualification_data FROM crm_conversations WHERE id=$1', [CONV_ID]);
    const qd = convRows[0].qualification_data;
    assert.equal(qd.manual.city, 'Mendoza');
    assert.equal(qd.form_submission.fields.Ciudad, 'Mendoza');
    assert.deepEqual(qd.analysis, {score: 85, tags: ['hot_lead']});
    assert.equal(qd.manual.company, 'Padbol SA');
    assert.equal(qd.manual.country, 'Argentina');

    const {rows: caseRows} = await pg.query(
      'SELECT assigned_user_id, next_contact_at, progress_state FROM crm_commercial_form_cases WHERE conversation_id=$1', [CONV_ID]);
    assert.equal(caseRows[0].assigned_user_id, ACTOR);
    assert.ok(caseRows[0].next_contact_at);
    assert.equal(caseRows[0].progress_state, 'en_atencion');

    const {rows: convMeta} = await pg.query('SELECT inbound_body, next_step FROM crm_conversations WHERE id=$1', [CONV_ID]);
    assert.equal(convMeta[0].inbound_body, 'Notas iniciales');
    assert.equal(convMeta[0].next_step, 'Llamar mañana');

    const {rows: actRows} = await pg.query(
      'SELECT id, activity_type, summary, author FROM crm_activities WHERE conversation_id=$1', [CONV_ID]);
    assert.equal(actRows.length, 1);
    assert.equal(actRows[0].activity_type, 'note');
    assert.equal(actRows[0].author, 'system:contact-edit:' + ACTOR);
    assert.ok(actRows[0].summary.includes('advisor@test.com'));
    assert.ok(actRows[0].summary.includes('Ciudad'));

    const {rows: auditRows} = await pg.query('SELECT * FROM crm_commercial_team_audit');
    assert.equal(auditRows.length, 1);
    assert.equal(auditRows[0].details.activity_id, actRows[0].id);

    assert.equal(isExplicitManagementActivity(actRows[0]), false);
  })
);
