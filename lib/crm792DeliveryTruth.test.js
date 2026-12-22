import test from 'node:test';
import assert from 'node:assert/strict';
import { createCommercialTeamApi } from './crmCommercialTeamApi.js';

const manager = '7225442b-defd-42c1-a5a2-b9c1c339fa69';
const formCase = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

function apiWithDeliveryResult(deliveryResult) {
  const db = {
    async rpc(name) {
      if (name === 'crm_commercial_team_role') return { data: 'manager' };
      if (name === 'crm_commercial_team_form_read') return { data: { id: formCase, version: 1, replies: [], inbound: [] } };
      if (name === 'crm_commercial_team_schedule_read') return { data: {} };
      if (name === 'crm_commercial_team_calls_list') return { data: [] };
      if (name === 'crm_commercial_team_delivery_status') return deliveryResult;
      return { data: [] };
    },
  };
  return createCommercialTeamApi({
    db,
    sendClaimed: async () => { throw Error('must not send'); },
    sendFormClaimed: async () => { throw Error('must not send'); },
    resolveTrustedSuperadmin: async () => false,
  });
}

test('dependencia de entrega ausente falla 503 explícito y no fabrica estado', async () => {
  const api = apiWithDeliveryResult({ error: { message: 'relation "crm_email_provider_receipts" does not exist' } });
  await assert.rejects(
    api.deliveryStatus({ id: manager, email: 'sm@padbol.com' }, 'form', formCase),
    (error) => error.status === 503 && error.code === 'DELIVERY_STATUS_UNAVAILABLE',
  );
});

test('resultado de entrega sin forma verificable falla cerrado en vez de convertirse en lista vacía', async () => {
  for (const deliveryResult of [{ data: null }, { data: {} }, { data: { replies: null } }]) {
    const api = apiWithDeliveryResult(deliveryResult);
    await assert.rejects(
      api.deliveryStatus({ id: manager, email: 'sm@padbol.com' }, 'form', formCase),
      (error) => error.status === 503 && error.code === 'DELIVERY_STATUS_UNAVAILABLE',
    );
  }
});
