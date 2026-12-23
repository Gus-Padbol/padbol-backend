import { backendRuntime } from './backendRuntime.js';
import { playerSedeProductionEnabled } from './playerSedeProductionGate.js';
import {
  installPlayerSedeOperationsBodyGate,
  mountPlayerSedeOperationsPort,
} from './playerSedeOperationsMount.js';

/** PRE-PARSER: only the operations cover body gate; no other mount before express.json. */
export async function installPlayerSedeHostBodyGate(app, deps = {}) {
  return installPlayerSedeOperationsBodyGate(app, deps);
}

/**
 * POST-PARSER production composition. Gate OFF returns before importing or
 * mounting anything, leaving the legacy server path byte-for-byte unchanged.
 */
export async function mountPlayerSedeHostProduction(app, deps = {}) {
  const env = deps.env || process.env;
  const runtime = backendRuntime(env);
  if (!playerSedeProductionEnabled(env, runtime)) {
    return { mounted: false, modes: [], legacyPreserved: true, disabled: true };
  }
  const [
    alta, torneosProduction, torneosContinuation, torneosPort, registrationWindow,
    promotion, calendarModule, freeEnrollment, ownedCatalog, catalogDto, scoreboardHooks,
    competitionRequests, teamCancellation, lightningAdmin, lightningPreparation,
    fipaGateModule, revisionModule, manualPreparationModule,
  ] = await Promise.all([
    import('./altaSedeProductionMount.js'),
    import('../routes/torneosPlayerProduction.js'),
    import('../routes/torneosPlayerContinuation.js'),
    import('./torneos/torneosPlayerProductionPort.js'),
    import('./torneos/qaRegistrationWindow.js'),
    import('./torneos/tournamentPromotionQa.js'),
    import('./torneos/qaTournamentCalendar.js'),
    import('../routes/freeEnrollment.js'),
    import('../routes/ownedTournamentCatalog.js'),
    import('../routes/playerSedeCatalogDtoHooks.js'),
    import('../routes/scoreboardProductionHooks.js'),
    import('../routes/sedeCompetitionRequestsQa.js'),
    import('../routes/teamCancellationQa.js'),
    import('../routes/qaLightning.js'),
    import('./torneos/qaLightningPreparation.js'),
    import('./torneos/qaFipaGate.js'),
    import('./torneos/tournamentRevision.js'),
    import('./torneos/qaFipaManualPreparation.js'),
  ]);
  const torneosPool = torneosPort.createTorneosPlayerPool(deps.pgPool, { runtime, env });
  // Visibility assertion is constructed from the durable helper, never invented.
  const makeVisible = (await import('./torneos/tournamentReadVisibility.js')).createTournamentVisibilityAssertion;
  const assertTournamentVisible = makeVisible({ db: deps.supabaseAdmin, getAudience: deps.qaCatalogAudience });
  // No requireQa:true in production; this is the real production writability ACL.
  const assertTournamentWritable = makeVisible({ db: deps.supabaseAdmin, getAudience: deps.qaCatalogAudience });
  const resolveRole = user => deps.resolveAuthRoleForUser(user, {
    fetchUserRoleRowForAuthUser: deps.fetchUserRoleRowForAuthUser,
    legacySuperAdminEmails: deps.legacySuperAdminEmails || [],
  });
  const qaLightningAfterCreate = lightningPreparation.createQaLightningAfterCreate({ runtime, env });
  const afterCreate = async (client, context) => {
    await qaLightningAfterCreate(client, context);
    await registrationWindow.createQaRegistrationAfterCreate({ runtime, env })(client, context);
    await promotion.persistPromotionAfterCreate(client, context);
  };
  const qaRegistrationWindowService = registrationWindow.createQaRegistrationWindowService({ pool: torneosPool, runtime, env });
  const qaFipaGate = fipaGateModule.createQaFipaGate({ pool: torneosPool, runtime, env });
  const qaFipaManualPreparation = manualPreparationModule.createQaFipaManualPreparation({ pool: torneosPool, runtime, env });
  const torneosCalendarStore = calendarModule.createQaTournamentCalendarStore({
    pool: torneosPool, runtime, env, afterCreate,
  });
  const ops = await mountPlayerSedeOperationsPort(app, {
    env, runtime, pgPool: deps.pgPool, supabaseAdmin: deps.supabaseAdmin,
    getAuthenticatedUser: deps.getAuthenticatedUser,
    fetchUserRoleRowForAuthUser: deps.fetchUserRoleRowForAuthUser,
    resolveAdminRole: resolveRole,
    authorizeTournament: deps.requireTorneoAdminByTorneoId,
    canAccessTournament: (auth, sedeId) => deps.resolveTorneoAdminAccess(auth, sedeId).allowed,
  });
  torneosProduction.mountTorneosPlayerProductionRoutes(app, {
    pool: torneosPool, runtime, env, getAuthenticatedUser: deps.getAuthenticatedUser,
    assertTournamentVisible, assertTournamentWritable,
  });
  torneosContinuation.mountTorneosPlayerContinuationRoutes(app, {
    pool: torneosPool, runtime, env, supabaseAdmin: deps.supabaseAdmin,
    getAuthenticatedUser: deps.getAuthenticatedUser,
    fetchUserRoleRowForAuthUser: deps.fetchUserRoleRowForAuthUser,
    legacySuperAdminEmails: deps.legacySuperAdminEmails || [],
    assertTournamentVisible, assertTournamentWritable,
    assertQaTournamentWritable: assertTournamentWritable,
    getAudience: deps.qaCatalogAudience, afterCreate,
  });
  freeEnrollment.mountFreeEnrollmentRoute(app, {
    getAuthenticatedUser: deps.getAuthenticatedUser, pool: torneosPool,
    logError: err => console.error('❌ Error POST /api/torneos/confirmar-inscripcion:', err?.message || err),
  });
  competitionRequests.mountSedeCompetitionRequestsQa(app, {
    pool: torneosPool, runtime, env, getAuthenticatedUser: deps.getAuthenticatedUser,
    fetchUserRoleRowForAuthUser: deps.fetchUserRoleRowForAuthUser,
    legacySuperAdminEmails: deps.legacySuperAdminEmails || [],
  });
  teamCancellation.mountTeamCancellationQaRoutes(app, {
    pool: torneosPool, runtime, env, getAuthenticatedUser: deps.getAuthenticatedUser,
    assertTournamentVisible,
  });
  lightningAdmin.mountQaLightningRoutes(app, {
    pool: torneosPool, runtime, env, getAuthenticatedUser: deps.getAuthenticatedUser,
  });
  ownedCatalog.mountOwnedTournamentCatalog(app, {
    db: deps.supabaseAdmin, authorize: deps.requireTorneoAdminForSede, pool: torneosPool,
  });
  catalogDto.mountPlayerSedeCatalogDtoHooks(app, {
    env, runtime, pool: torneosPool, supabaseAdmin: deps.supabaseAdmin,
    getAuthenticatedUser: deps.getAuthenticatedUser, qaCatalogAudience: deps.qaCatalogAudience,
    registrationWindowService: qaRegistrationWindowService,
  });
  scoreboardHooks.mountScoreboardProductionHooks(app, {
    db: deps.supabaseAdmin, enabled: true, getAuthenticatedUser: deps.getAuthenticatedUser,
    resolveRole, pool: torneosPool, io: deps.io,
  });
  const altaResult = await alta.mountAltaSedeProductionPort(app, {
    env, pgPool: deps.pgPool, supabaseAdmin: deps.supabaseAdmin,
    authUserFromBearer: deps.authUserFromBearer,
    getAuthenticatedUser: deps.getAuthenticatedUser,
    fetchUserRoleRowForAuthUser: deps.fetchUserRoleRowForAuthUser,
  });
  return {
    mounted: true,
    modes: ['operations', 'torneos-player', 'torneos-player-continuation', 'free-enrollment', 'owned-catalog', 'neutral-catalog-dto', 'scoreboard-free-screen-revancha', 'alta-sede-public', 'competition-requests', 'team-cancellation', 'qa-lightning', 'torneo-create-update-hooks'],
    contract: 'player-sede-v2', environment: 'production', ops, alta: altaResult,
    torneosAtomicCreate: torneosCalendarStore ? params => torneosCalendarStore.create(params) : null,
    torneosParticipantsHooks: {
      qaFipaManualPreparation,
      qaRegistrationWindowService,
    },
    torneosUpdate: {
      assertRevision: revisionModule.assertTournamentRevision,
      assertManualOpen: qaRegistrationWindowService ? torneosId => qaRegistrationWindowService.assertManualOpen(torneosId) : null,
      maybeOpen: (current, patch) => qaFipaGate.maybeOpen(current, patch),
      windowError: registrationWindow.registrationWindowHttpError,
    },
  };
}
