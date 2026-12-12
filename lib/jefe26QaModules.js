import { strictSuperAdminRole } from './fipaDocumentLibrary.js';
import { assertAltaSedeSchemaReady } from './altaSedeSchema.js';
import { createAltaSedePostgresRepository } from './altaSedePostgresRepository.js';
import { createAltaSedeHost } from './altaSedeHost.js';
import { createAltaSedeReview } from './altaSedeReview.js';
import { registerAltaSedeRoutes } from '../routes/altaSede.js';
import { registerSedeAltaEstadoRoute } from '../routes/sedeAltaEstado.js';
import { assertCourtVoiceSchemaReady } from './courtVoiceSchema.js';
import { createCourtVoiceVenueAccess } from './courtVoiceVenueAccess.js';
import { createCourtVoiceRateLimit } from './courtVoiceRateLimit.js';
import { createCourtVoiceHost } from './courtVoiceHost.js';
import { createCourtVoiceSpeakerLease } from './courtVoiceSpeakerLease.js';
import { createCourtVoiceAudioRoutes } from '../routes/courtVoiceAudio.js';

/** Exported QA candidate composition only. Existing backend runtime, bearer
 * verification, pg TLS and staging identity checks remain in their own host.
 * No SQL or external calls occur with both rollout flags disabled.
 */
export async function registerJefe26QaModules({ app, pool, supabaseAdmin,
  authUserFromBearer, numberCourts, serviceRoleConfigured, runtime,
  synthesis = null, env = process.env } = {}) {
  const altaEnabled = env.ALTA_SEDE_ENABLED === 'true';
  const voiceEnabled = env.COURT_VOICE_ENABLED === 'true';
  if (!altaEnabled && !voiceEnabled) return { alta: false, voice: false };
  if (runtime?.staging !== true) throw new Error('JEFE26_QA_RUNTIME_REQUIRED');
  if (!serviceRoleConfigured || typeof pool?.query !== 'function' ||
      typeof pool?.connect !== 'function' || typeof supabaseAdmin?.from !== 'function' ||
      typeof authUserFromBearer !== 'function') throw new Error('JEFE26_QA_HOST_BINDINGS_REQUIRED');
  if (altaEnabled) {
    await assertAltaSedeSchemaReady(pool);
    const host = createAltaSedeHost({ repository: createAltaSedePostgresRepository({ pool }),
      authUserFromBearer, supabaseAdmin, strictSuperAdminRole,
      resolveRole: async ({ id }) => {
        const { data, error } = await supabaseAdmin.from('user_roles').select('role').eq('user_id', id).limit(2);
        if (error || !Array.isArray(data) || data.length > 1) throw new Error('ALTA_ROLE_LOOKUP_UNAVAILABLE');
        return data[0] || null;
      } });
    registerAltaSedeRoutes({ app, ...host, review: createAltaSedeReview({ pool, authorize: host.authorize }) });
    registerSedeAltaEstadoRoute({app,pool,authUserFromBearer,supabaseAdmin});
  }
  if (voiceEnabled) {
    if (typeof numberCourts !== 'function') throw new Error('COURT_VOICE_NUMBERING_REQUIRED');
    await assertCourtVoiceSchemaReady(pool, { requireServiceRole: true, requireConsumerRoles: true });
    const access = createCourtVoiceVenueAccess({ supabaseAdmin, strictSuperAdminRole,
      canchasConNumeroReserva: numberCourts,
      fetchCanchasRowsForSede: async sedeId => {
        const { data, error } = await supabaseAdmin.from('canchas').select('*').eq('sede_id', sedeId).order('id', { ascending: true });
        if (error || !Array.isArray(data)) throw new Error('COURT_VOICE_COURTS_UNAVAILABLE');
        return data;
      } });
    // Keep the host handle so the audio factory can reuse the exact same
    // authenticate middleware and controlService authorization/getConfig.
    const host = createCourtVoiceHost({ pool, authUserFromBearer, ...access,
      rateLimit: createCourtVoiceRateLimit({ pool }) });
    host.register(app);
    const audio = createCourtVoiceAudioRoutes({
      authenticate: host.authenticate,
      getConfig: host.controlService.getConfig,
      assertSpeakerLease: createCourtVoiceSpeakerLease({ pool }).assertSpeakerLease,
      synthesis,
    });
    audio.register(app);
  }
  return { alta: altaEnabled, voice: voiceEnabled };
}
