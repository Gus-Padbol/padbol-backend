import {qaManualCancellationCreditAmount,isQaManualCancellation} from './lib/qaManualCancellationCredit.js';
import {mountQaInscriptionCreateRoutes} from './routes/qaInscriptionCreate.js';
import { decoratePlayerTournamentPresentation } from './lib/torneos/playerTournamentPresentation.js';
import {readOwnTournamentCatalogIds} from './lib/torneos/playerOwnedTournamentCatalog.js';
import {mountTeamCancellationQaRoutes} from './routes/teamCancellationQa.js';
import {mountPlayerOwnEnrollmentRoutes} from './routes/playerOwnEnrollment.js';
import {mountQaTeamJoinRoutes} from './routes/qaTeamJoin.js';
import {qaGuardRequired as qaCheckinLegacyDisabled} from './lib/sedeQaRuntimeGuard.js';
import {createQaReservaCheckinStore} from './lib/reservaCheckinQa.js';
import {mountReservaCheckinQaRoutes} from './routes/reservaCheckinQa.js';
import {createQaAgendaRead} from './lib/qaAgendaRead.js';
import {readQaManualPaymentChoice,withQaManualBooking} from './lib/miSedeManualPayments.js';
import {createQaRegistrationWindowService,createQaRegistrationAfterCreate,registrationWindowHttpError} from './lib/torneos/qaRegistrationWindow.js';
import {createQaLightningAfterCreate} from './lib/torneos/qaLightningPreparation.js';
import {mountQaLightningRoutes} from './routes/qaLightning.js';
import {mountPlayerLightningPlaceQaRoutes} from './routes/playerLightningPlaceQa.js';
import {mountTournamentOpeningSubscriptionQa} from './routes/tournamentOpeningSubscriptionQa.js';
import {createQaGuardedPool} from './lib/sedeQaRuntimeGuard.js';
import {persistPromotionAfterCreate} from './lib/torneos/tournamentPromotionQa.js';
import {mountTournamentPromotionQa} from './routes/tournamentPromotionQa.js';
import {createQaTournamentCalendarStore} from './lib/torneos/qaTournamentCalendar.js';
import {boundedPublicName} from './lib/sedeOperationAudit.js';
import {mountQaTournamentCalendarRoutes} from './routes/qaTournamentCalendar.js';
import {createQaFipaManualPreparation} from './lib/torneos/qaFipaManualPreparation.js';
import {mountSedeInstructorRequestsQa} from './routes/sedeInstructorRequestsQa.js';
import {mountPaymentConnectionsRoutes} from './routes/paymentConnections.js';
import {initializeQaCommercialCore} from './lib/crmCommercialQaBootstrap.js';
import {createQaFipaEnrollmentMiddleware} from './lib/torneos/qaFipaEnrollment.js';
import {createQaFipaGate} from './lib/torneos/qaFipaGate.js';
import {mountOwnedTournamentCatalog} from './routes/ownedTournamentCatalog.js';
import {decorateTournamentCardSummaries} from './lib/torneos/tournamentCardSummary.js';
import {mountTorneoPlantillasRoutes} from './routes/torneoPlantillas.js';
import {mountCrmCompetitionRequestsQa} from './routes/crmCompetitionRequestsQa.js';
import {mountSedeCompetitionRequestsQa} from './routes/sedeCompetitionRequestsQa.js';
import {parseIncluirBalon,reservaBalonSchemaError} from './lib/reservaBalon.js';
import { createSupportWhatsappQaCanaryAccessFactory } from './lib/supportWhatsappQaCanaryAccessCandidate.js';
import { mountSupportExecutorCandidate } from './lib/supportExecutorCandidate.js';
import { isWhatsappQaMenuEnabled } from './lib/whatsappQaMenuGate.js';
import { createWhatsappLanguageMenu } from './lib/whatsappLanguageMenu.js';
import { createWhatsappMenuAtomicStore } from './lib/whatsappMenuAtomic.js';
import { createWhatsappContextRelay, createSupabaseContextOutbox } from './lib/whatsappContextRelay.js';
import { classBookingGuardRejection, assertReservaNotClassOccurrencePg } from './lib/clases/classBookingGuard.js';
import {registerNationsMarkerDurableRoutes} from './lib/torneos/nationsMarkerDurableRuntime.js';
import {recoverOneGamesFinalization,startGamesFinalizationRecovery} from './lib/torneos/nationsGamesFinalizationRecovery.js';
import { mountAdminHelpRoutes, readAdminHelpRole } from './routes/adminHelp.js';
import { randomUUID } from 'node:crypto';
import { readAuthenticatedPlayerProfile, updateAuthenticatedPlayerProfile } from './lib/authenticatedPlayerProfile.js';
import {hasCheckoutQuote,checkoutQuoteParameters,assertOptionalCheckoutPriceQuote,checkoutQuoteRejection,createCheckoutPriceQuoteHandler} from './lib/checkoutPriceQuote.js';
import { createWhatsappContextRepository, registerWhatsappContextRoute } from './lib/whatsappContextBinding.js';
import { resolveWhatsappProductionMenuFlags } from './lib/whatsappProductionMenuFlagsCandidate.js';
import { mountBookingCapabilities } from './routes/bookingCapabilities.js';
import {mayReadTournamentEnrollment,mapTournamentTeamReadRow} from './lib/dto/tournamentScopedTeams.js';
import { projectVerifiedTournamentRankingTeams } from './lib/verifiedTournamentRanking.js';
import { mountTournamentParticipantsRoutes } from './routes/tournamentParticipants.js';
import { registerNationsActivationRoutes } from './routes/nationsActivation.js';
import { readNationsFichaReadiness, readNationsEnrollmentReadiness } from './lib/nationsFicha.js';
import {mountTournamentPlanningRoutes, startPlannedTournament} from './routes/tournamentPlanning.js';
import { canReadQaCatalogRow, pickPlayerSedeSummary } from './lib/qaCatalogVisibility.js';
import { canReadPublicTournamentCatalogRow } from './lib/torneos/tournamentCatalogVisibility.js';
import {createTournamentReadVisibility,createTournamentVisibilityAssertion} from './lib/torneos/tournamentReadVisibility.js';
import { mountQaManualTeamsRoutes } from './routes/qaManualTeams.js';
import { rankingTournamentEligible } from './lib/torneos/rankingTournamentEligibility.js';
import { readPublicReservationOccupancy } from './lib/reservasDisponibilidadPublica.js';
import { createClasesAssertReservaSinSolape } from './lib/clases/classBookingOverlap.js';
import { horasAnticipacionReserva } from './lib/reservaCancelacionTiming.js';
import { assertMiSedeCancellationPolicy } from './lib/miSedeSettingsCancellation.js';
import { confirmReservaGratuita } from './lib/reservaGratuita.js';
import {loadPublishedNationalPoints} from './lib/torneos/nationsPublishedPointsService.js';
import { isNationsPublicRevealed, resolveNationsReadAudience, projectNationsMatch, rejectLegacyNationsStandings, rejectConfiguredNationsDeletion } from './lib/torneos/nationsPublicAccess.js';
import { mountPointsConfigRoutes } from './routes/pointsConfig.js';
import { loadPointsPolicy, buildPointsRows } from './lib/torneos/pointsPolicyService.js';
import { mountNationsCupRoutes } from './routes/nationsCup.js';
import { mountNationsCountryRankingRoutes } from './routes/nationsCountryRanking.js';
import { isNationalRoster, rankingPlayersForTeam, rankingPlayerKey, closeNationalTournament } from './lib/nationalTeamLineup.js';
import { mountNationalTeamRoutes } from './routes/nationalTeams.js';
import { createCrmEmailSender } from './lib/crmEmailSender.js';
import { CRM_EMAIL_PROVIDER_PATH, createCrmEmailReturn, registerCrmEmailProviderRoute } from './lib/crmEmailReturn.js';
import { createCrmEmailReturnQueue } from './lib/crmEmailReturnQueue.js';
import { createMetaDailyMonitor } from './lib/contentMetaMonitor.js';
import { createWhatsappMetaQaStartupCheck } from './lib/whatsappMetaStartupCheck.js';
import { createCommercialChannelProbe } from './lib/crmCommercialChannelProbe.js';
import { createWhatsappQaSandboxServiceFactory } from './lib/whatsappQaSandboxSend.js';
import { createCrmWhatsappManualSender } from './lib/crmWhatsappManualSender.js';
import { initializeCommercialRollout } from './lib/crmCommercialTeamBootstrap.js';
import { translateCrmMessage } from './lib/crmTranslation.js';
import { createCommercialSuperadminResolver } from './lib/crmCommercialTeamSuperadmin.js';

// The previous production baseline had no commercial-cases bootstrap. Keep that
// baseline inert until every rollout gate for the new team workspace is verified.
const initializeCommercialCases = () => ({ enabled: false });
import { createWhatsappQaCrmManualSender } from './lib/whatsappQaCrmManualSend.js';
import { resolveStoredRoleForVerifiedUser } from './lib/roleIdentity.js';
import { backendRuntime, assertStagingIsolation, installStagingFetchGuard, assertOutboundDeliveryEnabled, externalOperationsGate } from './lib/backendRuntime.js';
import { WHATSAPP_CLOUD_WEBHOOK_PATH } from './lib/whatsappCloud.js';
import { createQaRelay, RELAY_PATH } from './lib/whatsappQaRelay.js';
import { createWhatsappAdminService, createSupabaseWhatsappAdminRepository, registerWhatsappAdminRoutes } from './lib/whatsappAdmin.js';
import {readCrmDeskOperators} from './lib/crmDeskScope.js';
import { CRM_COMMERCIAL_OPERATORS, commercialSafeWhatsappPermissions } from './lib/crmCommercialScope.js';
import { createCrmAdminService, registerCrmAdminRoutes } from './lib/crmAdmin.js';
import { registerProspectRoutes } from './lib/crmProspectRoutes.js';
import { registerCrmSpaceAdminRoutes } from './lib/crmSpaceAdminRoutes.js';
import { registerCrmSpaceTicketRoutes } from './lib/crmSpaceTicketRoutes.js';
import { registerAcademyStudentRoutes } from './lib/academyStudentRoutes.js';
import { registerAcademyPaymentRoutes, claimAcademyPayments } from './lib/academyPaymentRoutes.js';
import { registerWhatsappMediaAccessRoute } from './lib/whatsappMediaAccess.js';
import { createCrmService, createSupabaseCrmRepository } from './lib/crmService.js';
import { createCrmFunnel, parseCrmFunnelPaths } from './lib/crmFunnel.js';
import { registerCrmInboundRoutes } from './lib/crmInboundRoutes.js';
import { createCrmLeadAutoAnalyzer } from './lib/crmLeadAutoAnalysis.js';
import { createCrmImapInboxSync, readCrmImapConfig } from './lib/crmImapInbound.js';
import {createCommercialImapSenderReader} from './lib/crmCommercialImapScope.js';
import {readCrmSupportImapConfig, createCrmSupportSender, routeCrmEmailSender, CRM_SUPPORT_OPERATORS} from './lib/crmSupportMailbox.js';
import { formSubmissionToCrmIngest } from './lib/crmInboundForm.js';
import { mountReleaseRoutes } from './lib/releaseServices.js';
import { mountWebPushRoutes } from './routes/webPush.js';
import { crmWebPushServiceForRuntime } from './lib/crmLeadNotificationTransport.js';
import { createAgendaBootstrap, AGENDA_FLAG } from './lib/crmAgendaBootstrap.js';
import { createProfilePhotoGate } from './lib/profilePhotoGate.js';
import { createContentDesignsBodyGate } from './lib/contentDesignsBodyGate.js';
import {createClubCustomerImportBodyGate,mountClubCustomerImport} from './lib/clubCustomerImportIntegration.js';
import { normalizeHandle } from './lib/publicAliasNamespace.js';
import { isHandleTaken } from './lib/publicAliasNamespace.js';
import { decodeProfilePhoto } from './lib/profilePhotoPayload.js';
import { createAgendaReminderNotifier } from './lib/crmAgendaReminderNotifier.js';
import { createLeadNotificationService } from './lib/crmLeadNotifications.js';
import { registerCrmLeadNotificationRoutes } from './lib/crmLeadNotificationRoutes.js';
import { prepareTournamentUpdate, getTournamentCompletionEvidence } from './lib/torneos/tournamentCompletionService.js';
import { assertTournamentRevision } from './lib/torneos/tournamentRevision.js';
import { mountTournamentEditRevision } from './routes/tournamentEditRevision.js';
import http from 'http';
import { registerJefe26QaModules } from './lib/jefe26QaModules.js';
import { selectWithAltaLifecycle } from './lib/jefe26SedeLifecycle.js';
import ws from 'ws';
import express from 'express';
import cors from 'cors';
import { Server as SocketIOServer } from 'socket.io';
import { createClient } from '@supabase/supabase-js';
import { buildCrearTorneoPayload } from './lib/torneos/crearTorneoPayload.js';
import { mountFreeEnrollmentRoute } from './routes/freeEnrollment.js';
import { mountTournamentFinalizationRoute, mountTournamentResultRoute } from './routes/tournamentLifecycle.js';
import { createReservaHandler as crearReservaHandler } from './lib/crearReservaHandler.js';
import { esSedeTorneo, errorSedeNoReservable } from './lib/sedeTipo.js';
import { enrichSedesWithCourtCatalog, normalizeAvailabilitySport } from './lib/sedeCourtCatalog.js';
import pg from 'pg';
import twilio from 'twilio';
import dotenv from 'dotenv';
import { MercadoPagoConfig, Preference } from 'mercadopago';
import Stripe from 'stripe';
import cronLibrary from 'node-cron';
import { createEquiposUsuarioRouter, mountJugadorInvitacionesEquipoRoute } from './routes/equipos.js';
import { accesoPlantelesTorneo } from './lib/tournamentTeamsPrivacy.js';
import { fetchNationsApprovalMap } from './lib/torneos/nationsApprovalMap.js';
import { decidirPayloadEquipos } from './lib/torneoEquiposRead.js';
import { createHubRouter } from './routes/hub.js';
import { createContentAdminRouter } from './routes/contentAdmin.js';
import { createContentWorkspaceRouter } from './routes/contentWorkspace.js';
import { createContentLibraryRouter } from './routes/contentLibrary.js';
import { createContentDesignsRouter } from './routes/contentDesigns.js';
import { createNextGenerationLedgerRouter } from './routes/nextGenerationLedger.js';
import { createContentPublicRouter } from './routes/contentPublic.js';
import { createMembresiasRouter, mountMembresiasSedeRoutes } from './routes/membresias.js';
import {
  buildPartidoAbiertoInsertRow,
  buildCapitanFields,
  buildReservaInsertRow,
  cancelExpiredPartidos,
  createPartidosAbiertosRouter,
  createPartidosRouter,
  buildDisponibilidadSlots,
  fetchDisponibilidadOccupancy,
  filterBlockingReservas,
  isCourtBlocked,
  classifyReservaWriteError,
  logPartidoCanchaBody,
  parsePositiveInt,
  resolvePartidoCanchaNombre,
  resolveReservaCanchaStorageText,
} from './routes/partidos.js';
import { reservaHoraInicioFromRow, reservaHoraFinFromRow, reservaMatchesSede } from './utils/reservasColumns.js';
import { createClasesRouter } from './routes/clases.js';
import { registerModuloClasesRoutes } from './lib/moduloClases.js';
import { mountSedesProfileRoutes } from './routes/sedesProfile.js';
import { miSedeSettingsEnabled, readMiSedeSettings } from './lib/miSedeSettingsStore.js';
import {createSedeCoverBodyGate,mountSedeCoverQa} from './routes/sedeCoverQa.js';
import {createQaClubReservaActionsStore} from './lib/clubReservaActionsQa.js';
import {mountClubReservaActionsQaRoutes} from './routes/clubReservaActionsQa.js';
import {mountClubReservaManualQa} from './routes/clubReservaManualQa.js';
import { mountSedeMiSedeHorarioRoutes } from './routes/sedeMiSedeHorario.js';
import { mountSedeMiSedeSettingsRoutes } from './routes/sedeMiSedeSettings.js';
import { mountSedeContractsRoutes } from './routes/sedeContracts.js';
import { createSedeContractPrivateStorage } from './lib/sedeContractPrivateStorage.js';
import { mountSurgeRoutes } from './routes/surge.js';
import { mountCanchasRoutes } from './routes/canchas.js';
import { mountRankingsLeaderboardRoutes } from './routes/rankingsLeaderboard.js';
import { mountFipaRankingClaimRoutes } from './routes/fipaRankingClaims.js';
import { loadOfficialFipaSource, mountFipaOfficialRankingRoutes } from './routes/fipaOfficialRanking.js';
import { mountResenasRoutes } from './routes/resenas.js';
import {
  mountReputacionRoutes,
  procesarReputacionTrasCancelacion,
  assertJugadorNoSuspendidoPg,
  resolveUserIdByEmailPg,
  PENALIZACION_UMBRAL_HORAS,
} from './routes/reputacion.js';
import { mountNotificacionesRoutes } from './routes/notificaciones.js';
import { mountJugadorReputacionRoutes } from './routes/jugadorReputacion.js';
import { mountJugadorIdentidadRoutes } from './routes/jugadorIdentidad.js';
import { upsertIdentidadPropia } from './src/jugador/jugadorIdentidadService.js';
import {
  buildIdentidadUpsertPayloadFromPerfilBody,
  fetchIdentidadForPerfil,
  perfilBodyHasIdentidadFields,
  resolvePaisDocumentoFallback,
  validateCiudad,
} from './src/jugador/jugadorPerfilFichaService.js';
import { mountTorneosFinalizadosRoutes } from './routes/torneosFinalizados.js';
import { mountReservasDiagnosticoRoutes } from './routes/reservasDiagnostico.js';
import { mountReservasHoldCleanupRoutes } from './routes/reservasHoldCleanup.js';
import {
  RESERVA_RELEASE_PENDING_STATES,
  assertReservaMatchesReleaseToken,
  createReservaReleaseToken,
  verifyReservaReleaseToken,
} from './lib/reservaReleaseToken.js';
import { mountSedeExtrasRoutes } from './routes/sedeExtras.js';
import { mountStoreSedeConfigRoutes } from './routes/storeSedeConfig.js';
import { mountStoreAdminRoutes } from './routes/storeAdmin.js';
import { mountStorePublicRoutes } from './routes/storePublic.js';
import { mountSedesDuracionesRoutes } from './routes/sedesDuraciones.js';
import { mountAdminJugadoresRoutes } from './routes/adminJugadores.js';
import { mountAdminCoreRoutes } from './routes/adminCore.js';
import { mountAdminQaPanelRoutes } from './routes/adminQaPanel.js';
import { mountAdminLegacyAliases } from './routes/adminLegacyAliases.js';
import { mountAdminValidationAndChannelsRoutes } from './routes/adminValidationAndChannels.js';
import { mountBuscaDuplaRoutes } from './routes/buscaDupla.js';
import { mountNextGenerationStatusRoutes } from './routes/nextGenerationStatus.js';
import { registerNextGenerationAdminRoutes } from './lib/nextGenerationAdmin.js';
import { mountAdminProfesoresRoutes } from './routes/adminProfesores.js';
import { mountAdminTorneosResumenStatsRoutes } from './routes/adminTorneosResumenStats.js';
import { mountSupportTicketsRoutes } from './routes/supportTickets.js';
import { mountRecorridosExternosRoutes } from './routes/recorridosExternos.js';
import { mountReservaScoreboardConfigRoutes } from './routes/reservaScoreboardConfig.js';
import { mountTorneoInteresRoutes } from './routes/torneoInteres.js';
import { mountListaEsperaGeneralRoutes } from './routes/listaEsperaGeneral.js';
import { mountLogrosPremiosRoutes } from './routes/logrosPremios.js';
import { mountLigasPremiosRoutes } from './routes/ligasPremios.js';
import { enrichSedeWithHeroPhoto } from './utils/sedeHero.js';
import { SEDE_PAYMENT_STATUS_SELECT, pickPublicSedeWithPaymentStatus } from './utils/sedePublicSelect.js';
import { mountMercadoPagoWebhookRoutes } from './routes/mercadopagoWebhook.js';
import { mountStripeWebhookRoutes } from './routes/stripeWebhook.js';
import {
  ensureReservaPendienteParaMpPg,
  normalizeCrearPreferenciaReservaInput,
  persistMercadoPagoPreferencePg,
  persistStripeCheckoutSessionPg,
} from './routes/reservaPendienteMp.js';
import { assertCancelReservaOwnerCompat, assertReservaOwnerOrAdmin, authorizeReservaWrite, buildAdminReservaPutUpdates, buildNormalUserReservaPutUpdates } from './lib/reservaAccess.js';
import {
  applyReservasListScopeToQuery,
  isAdminClubOrSuper,
  requireAdminUser,
  requireAuthenticatedUser,
  resolveAuthRoleForUser,
  resolveIngresosListScope,
  resolveReservasListScope,
} from './lib/authAccess.js';
import { quoteReservaPrice, assertClientPrecioMatchesQuote } from './lib/pricing/quoteReservaPrice.js';
import { createMembresiasSedeService } from './src/membresias/membresiasService.js';
import { envConfigured, maskEmail, maskPhone, safeQueryLog, summarizeError } from './lib/safeLog.js';
import { applySecurityHeaders } from './lib/httpSecurity.js';
import { buildClientErrorPayload, logServerError, sanitizeClientErrorMessage, sendHttpError } from './lib/httpErrors.js';
import {
  EQUIPO_TORNEO_PUBLIC_SELECT,
  JUGADOR_PUBLIC_SELECT,
  JUGADOR_TORNEO_PUBLIC_SELECT,
  legacyWriteDisabled,
  mapEquipoTorneoPublicRow,
  mapJugadorPublicRow,
  mapJugadorTorneoPublicRow,
  mapPartidoTorneoPublicRow,
  mapTorneoPublicRow,
  PARTIDO_TORNEO_DETAIL_PUBLIC_SELECT,
  PARTIDO_TORNEO_PUBLIC_SELECT,
  TORNEO_PUBLIC_SELECT,
} from './lib/dto/legacyPublic.js';
import {
  buildClasificacion,
  buildFinalRankingForTorneo,
  buildTablaLivePublicResponse,
  buildTablaPuntosFromRankingRows,
} from './lib/torneos/clasificacionService.js';
import {
  assertKnockoutBracketTeamCount,
  buildKnockoutBracketMatches,
  linkBracketMatches,
  mergeBracketLinks,
} from './lib/torneos/knockoutBracketService.js';
import { generarKnockoutDesdeGrupos } from './lib/torneos/generarKnockoutDesdeGruposService.js';
import { cargarResultadoManualPartidoTorneo } from './lib/torneos/cargarResultadoManualPartidoTorneoService.js';
import { mountManualPlayedDateRoutes } from './lib/torneos/manualPlayedDateService.js';
import { MANUAL_PLAYED_DATE_CAPABILITY } from './lib/torneos/manualPlayedDateCapability.js';
import { mountManualPlayedDateCapabilityRoute } from './lib/torneos/manualPlayedDateCapabilityService.js';
import {
  handleGetTorneoPermisos,
  resolveTorneoAdminAccess,
  resolveTorneoRowScope,
  TORNEO_ADMIN_ACCESS_REASON,
} from './lib/torneos/torneoAdminAccessService.js';
import {
  mapMisReservaRow,
  mapReservaDetailDto,
  mapReservaListDto,
  reservaSelectWithBalon,
  RESERVA_ADMIN_SELECT,
  RESERVA_OWNER_SELECT,
} from './lib/dto/reservaDto.js';
import {
  chiviRateLimit,
  aiRateLimit,
  configureRateLimitTrustProxy,
  isRateLimitDisabled,
  paymentsRateLimit,
  publicReadRateLimitIfMatch,
  pushTokensRateLimit,
  reservasWriteRateLimit,
  profilePhotoUploadRateLimit,
  profilePhotoIpRateLimit,
} from './lib/rateLimit.js';
import { toStripeMinorUnits, normalizeStripeCurrency } from './lib/stripe/stripeAmount.js';
import { refreshPaymentConnection } from './lib/paymentConnectionLifecycle.js';
import { readRankingCompetitionDivision, rankingTournamentMatchesDivision } from './lib/rankingCompetitionDivision.js';
import { assertStripeConnectWebhookSecret, resolvePaymentRouteForCheckout, stripeAccountRequestOptions, stripeConnectTestSecret } from './lib/paymentCheckoutRouting.js';
import { isSolicitudPendienteActiva } from './lib/solicitudesPartidoHorario.js';
import { mountReservaQrRoutes } from './routes/reservaQr.js';
import { mountJugadorPerfilPublicoRoutes } from './routes/jugadorPerfilPublico.js';
import { mountPushRoutes } from './routes/push.js';
import { mountAccountDeletionRoutes } from './routes/accountDeletion.js';
import { mountLicenseRequestRoutes } from './routes/licenseRequests.js';
import { mountArenaRoutes } from './routes/arena.js';
import { mountComunidadRoutes } from './routes/comunidad.js';
import { mountJugadorBuscarRoutes, handleLegacyUsuariosBuscar } from './routes/jugadorBuscar.js';
import { mountJugadorHistorialRoutes } from './routes/jugadorHistorial.js';
import {
  notifyReservaConfirmada,
  notifyTorneoInscripcionConfirmada,
  notifyTorneoSorteoPublicado,
} from './utils/push.js';
import { createXpRouter } from './src/routes/xp.js';
import { createChiviRouter } from './src/routes/chivi.js';
import { createAiRouter } from './src/routes/ai.js';
import { createArenaRouter } from './src/routes/arena.js';
import { createRangosRouter } from './src/routes/rangos.js';
import { createPadcoinsRouter, mountPadcoinsAdminRoutes } from './src/routes/padcoins.js';
import { mountPadcoinsReportesRoutes } from './src/routes/padcoinsReportes.js';
import { mountPadbolMatchSetupRoutes } from './src/routes/padbolMatchSetup.js';
import { mountMatchAttendanceAdminRoutes } from './src/routes/matchAttendanceAdmin.js';
import { mountPremiosCanjeablesRoutes } from './src/routes/premiosCanjeables.js';
import { initReservasCron } from './src/cron/reservasCron.js';
import { initReservasHoldCleanupCron } from './src/cron/reservasHoldCleanup.js';
import { initPadcoinsAlertasCron } from './src/cron/padcoinsAlertasCron.js';
import { initPadcoinsCanjesExpiryCron } from './src/cron/padcoinsCanjesExpiryCron.js';
import { initMatchAttendanceCron } from './src/cron/matchAttendanceCron.js';
import { initMatchAttendanceReminderCron } from './src/cron/matchAttendanceReminderCron.js';
import {
  penalizarPadcoinsPorCancelacionTarde,
  penalizarPadcoinsPorNoShow,
} from './src/padcoins/padcoinsPenaltiesService.js';
import { revertirPadcoinsParticipacionPorReserva } from './src/padcoins/matchParticipationPadcoinsReversalService.js';
import { isReservaNoShow } from './src/padcoins/padcoinsReservasService.js';
import {createScoreboardReadRateLimit,createScoreboardVerifiedReadResolver} from './lib/scoreboardVerifiedReadRateLimit.js';
import { createScoreboardLiveRouter } from './routes/scoreboardLive.js';
import { mountScoreboardRoutes, initScoreboardSocket, createNationsPublicScoreboardPublisher } from './routes/scoreboard.js';
import { generarScoreboardsForTorneo } from './src/scoreboard/scoreboardTorneoService.js';
import { registerNationsScoreboardGenerationRoute } from './routes/nationsScoreboardGeneration.js';
import { resolveScoreboardsMapForTorneoPartidos } from './src/scoreboard/scoreboardTorneoPartidoResolver.js';
import {
  actualizarRango,
  collectUserIdsFromEquipos,
} from './src/rangos/rangosService.js';

globalThis.WebSocket = ws;

dotenv.config();
assertStagingIsolation();
const runtime = backendRuntime();
const casualScoringPolicyEnabled = runtime.staging && process.env.RESERVA_SCOREBOARD_CONFIG_ENABLED === 'true';
// Capture the original fetch for the two narrowly scoped QA senders, then guard all other outbound traffic.
const runWhatsappMetaQaStartupCheck = createWhatsappMetaQaStartupCheck();
const commercialChannelProbe = createCommercialChannelProbe({readSnapshot:runWhatsappMetaQaStartupCheck.readSnapshot});
const whatsappQaSandboxServiceFactory = createWhatsappQaSandboxServiceFactory();
const whatsappQaCrmManualSenderFactory = createWhatsappQaCrmManualSender();
const crmWhatsappManualSenderFactory = createCrmWhatsappManualSender();
const qaRelay = createQaRelay();
const supportQaCanaryAccessFactory=createSupportWhatsappQaCanaryAccessFactory();
installStagingFetchGuard();
const cron = { schedule: (...args) => runtime.backgroundJobsEnabled ? cronLibrary.schedule(...args) : null };

const configuredOrigins = String(process.env.CORS_ORIGINS || process.env.CORS_ORIGIN || '').split(',').map(value => value.trim()).filter(Boolean);
const app = express();
configureRateLimitTrustProxy(app);
const httpServer = http.createServer(app);
const io = new SocketIOServer(httpServer, {
  cors: {
    origin: [
      ...configuredOrigins,
      'https://padbol.com',
      'https://www.padbol.com',
      'https://padbolmatch.com',
      'https://www.padbolmatch.com',
      'http://localhost:3000',
      'http://localhost:3001',
      'http://localhost:18080',
      'http://127.0.0.1:18080',
      'http://localhost:8081',
      'https://padbol-match.netlify.app',
      'https://padbol-match-9abn.vercel.app',
      'https://padbol-match-9abn-klwz8xz8w-padbol1.vercel.app',
      'https://dev.padbol.com',
    ],
    methods: ['GET', 'POST'],
    credentials: true,
  },
});
const PORT = Number(process.env.PORT || 3001);

// CORS
app.use(cors({
  origin: [
    ...configuredOrigins,
    'https://padbol.com',
    'https://www.padbol.com',
    'https://padbolmatch.com',
    'https://www.padbolmatch.com',
    'http://localhost:3000',
    'http://localhost:3001',
    'http://localhost:18080',
    'http://127.0.0.1:18080',
    'http://localhost:8081',
    'exp://192.168.0.19:8081',
    'https://expo.dev',
    'https://padbol-match.netlify.app',
    'https://padbol-match-9abn.vercel.app',
    'https://padbol-match-9abn-klwz8xz8w-padbol1.vercel.app',
    'https://dev.padbol.com',
  ],
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
  credentials: true,
  exposedHeaders: ['X-Live-Board', 'X-Live-Role', 'X-Live-Client', 'X-Live-Generation', 'X-Frame-At'],
}));
applySecurityHeaders(app);
app.use(WHATSAPP_CLOUD_WEBHOOK_PATH, express.raw({ type: 'application/json', limit: '1mb' }), (req, _res, next) => {
  if (Buffer.isBuffer(req.body)) req.rawBody = req.body;
  next();
});
app.use(RELAY_PATH, express.raw({ type: 'application/json', limit: '1mb' }), (req, _res, next) => {
  req.rawBody = req.body;
  next();
});
app.use('/api/internal/whatsapp-context', express.raw({ type: 'application/json', limit: '16kb' }));
// Foto de perfil: SOLO POST exacto a /api/usuarios/foto-perfil. Auth + rate-limit + parser 8mb
// antes del parser global de 100 KB; ninguna otra ruta ni método pasa por este parser.
app.use(createProfilePhotoGate({
  authenticate: getAuthenticatedUser,
  ipLimit: profilePhotoIpRateLimit,
  userLimit: profilePhotoUploadRateLimit,
}));
// Mis diseños: SOLO POST/PUT bajo /api/admin/content/designs. Parser 4 MB antes
// del parser global de 100 KB; el resto de las rutas conserva el default.
app.use(createClubCustomerImportBodyGate());
app.use(createContentDesignsBodyGate());
app.use(createSedeCoverBodyGate({runtime}));
app.use(express.json({
  verify: (req, _res, buf) => {
    if (req.originalUrl === '/api/webhooks/stripe' || req.url === '/api/webhooks/stripe' || req.path === '/api/webhooks/stripe' || req.path === '/api/webhooks/stripe/connect' || req.path === CRM_EMAIL_PROVIDER_PATH) {
      req.rawBody = buf;
    }
  },
}));

app.use(createScoreboardReadRateLimit({resolve:createScoreboardVerifiedReadResolver({getPool:()=>pgPool,getAuthenticatedUser,fetchUserRoleRowForAuthUser})}));
// Legacy compatibility URLs must be registered before the generic
// `/api/torneos/:id` route, otherwise Express treats `resumen-stats` as an id.
mountAdminLegacyAliases(app);
// Gate SDKs with their own HTTP transports before any payment persistence.
app.use(['/api/crear-pago-stripe', '/api/pago-exitoso',
  '/api/pago-exitoso-stripe', '/api/webhooks/mercadopago', '/api/webhooks/stripe', '/api/webhooks/stripe/connect'],
  externalOperationsGate(runtime));

// Supabase (desde .env)
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_KEY;
const SUPABASE_SERVICE_ROLE_KEY = String(
  process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.SUPABASE_SERVICE_KEY ?? '',
).trim();
const RESERVA_RELEASE_TOKEN_SECRET = String(
  process.env.RESERVA_RELEASE_TOKEN_SECRET || SUPABASE_SERVICE_ROLE_KEY || '',
).trim();
const RESERVA_RELEASE_TOKEN_TTL_SECONDS = Number.parseInt(
  String(process.env.RESERVA_RELEASE_TOKEN_TTL_SECONDS || ''),
  10,
);
const SUPABASE_CLIENT_GLOBAL_OPTS = {
  global: { WebSocket: ws },
  realtime: { enabled: false },
};
const SUPABASE_ADMIN_CLIENT_OPTS = {
  ...SUPABASE_CLIENT_GLOBAL_OPTS,
  auth: {
    autoRefreshToken: false,
    persistSession: false,
    detectSessionInUrl: false,
  },
};

function createSupabaseClientSafe(url, key, options, label) {
  if (!url || !key) {
    console.error(`❌ ${label} createClient skip: SUPABASE_URL o key faltante`);
    return null;
  }
  try {
    return createClient(url, key, options);
  } catch (err) {
    console.error(`❌ ${label} createClient init failed:`, err?.message || err);
    return null;
  }
}

let supabase = createSupabaseClientSafe(
  SUPABASE_URL,
  SUPABASE_KEY,
  SUPABASE_CLIENT_GLOBAL_OPTS,
  'supabase (anon)',
);
/** Service role (sb_secret_…): REST/storage; Realtime desactivado (sin suscripciones). */
let supabaseAdmin =
  SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY
    ? createSupabaseClientSafe(
        SUPABASE_URL,
        SUPABASE_SERVICE_ROLE_KEY,
        SUPABASE_ADMIN_CLIENT_OPTS,
        'supabaseAdmin',
      )
    : supabase;
if (!supabaseAdmin) {
  supabaseAdmin = supabase;
}

if (!SUPABASE_SERVICE_ROLE_KEY) {
  console.warn('⚠️  SUPABASE_SERVICE_ROLE_KEY no está configurado — supabaseAdmin usa SUPABASE_KEY (RLS puede bloquear pagos)');
}

const DATABASE_URL = String(process.env.DATABASE_URL || '').trim();
const pgPool = DATABASE_URL
  ? new pg.Pool({
      connectionString: DATABASE_URL,
      ssl: DATABASE_URL.includes('sslmode=disable') ? false : { rejectUnauthorized: false },
    })
  : null;
// Inert unless the dedicated read authorization and explicit rollout flag exist.
const metaDailyMonitor = createMetaDailyMonitor({pool:pgPool});
metaDailyMonitor.start();

// Internal preparation-only Mini worker; deployment opt-in required.
mountSupportExecutorCandidate(app, { pool: pgPool });
supportQaCanaryAccessFactory?.(app,{pool:pgPool});

async function verifyPgPoolConnection() {
  if (!pgPool) {
    console.log('🐘 PostgreSQL: DATABASE_URL no configurada — pgPool no disponible');
    return false;
  }
  try {
    await pgPool.query('SELECT 1 AS ok');
    console.log('🐘 PostgreSQL: pgPool conectado OK (DATABASE_URL)');
    return true;
  } catch (err) {
    console.error('🐘 PostgreSQL: pgPool falló al conectar:', err?.message || err);
    if (err?.code) console.error('🐘 PostgreSQL: código:', err.code);
    return false;
  }
}

/** Lee credenciales MP de sedes vía Postgres (evita PolicyAgent/RLS de Supabase REST). */
async function fetchSedeMpCredentialsPg(sedeId) {
  const sid = parseInt(String(sedeId), 10);
  if (!Number.isFinite(sid) || sid <= 0) return null;
  if (!pgPool) {
    const err = new Error('DATABASE_URL no configurada — pgPool no disponible para leer mp_access_token');
    err.status = 503;
    console.error('[POST /api/crear-preferencia] pg query abortado:', err.message);
    throw err;
  }
  console.log('[POST /api/crear-preferencia] pg query', {
    table: 'sedes',
    operation: 'select',
    client: 'pgPool',
    sede_id: sid,
  });
  try {
    const { rows } = await pgPool.query(
      'SELECT mp_access_token, mp_public_key FROM sedes WHERE id = $1',
      [sid],
    );
    const row = rows[0] ?? null;
    if (crearPreferenciaSupabaseLogActive) {
      console.log('[POST /api/crear-preferencia] pg query OK', {
        sedeId: sid,
        hasRow: Boolean(row),
        hasMpToken: Boolean(String(row?.mp_access_token || '').trim()),
      });
    }
    return row;
  } catch (err) {
    console.error('[POST /api/crear-preferencia] pg query error:', {
      message: err?.message,
      code: err?.code,
      detail: err?.detail,
      sedeId: sid,
    });
    throw err;
  }
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Mercado Pago
if (!process.env.MP_ACCESS_TOKEN) {
  console.warn('⚠️  MP_ACCESS_TOKEN no está configurado — los pagos fallarán en producción');
}
if (!process.env.ANTHROPIC_API_KEY) {
  console.warn('⚠️  ANTHROPIC_API_KEY no está configurado — Chivi chat no funcionará (cargar en Render dashboard)');
}
const mpClient = new MercadoPagoConfig({
  accessToken: process.env.MP_ACCESS_TOKEN || '',
});

const stripeClient = process.env.STRIPE_SECRET_KEY
  ? new Stripe(process.env.STRIPE_SECRET_KEY)
  : null;
if (!process.env.STRIPE_SECRET_KEY) {
  console.warn('⚠️  STRIPE_SECRET_KEY no está configurado — Stripe Checkout no estará disponible');
}
if (!process.env.STRIPE_WEBHOOK_SECRET) {
  console.warn('⚠️  STRIPE_WEBHOOK_SECRET no está configurado — el webhook Stripe rechazará eventos');
}
const stripeConnectTestKey = stripeConnectTestSecret(process.env, runtime);
const stripeConnectTestClient = stripeConnectTestKey ? new Stripe(stripeConnectTestKey) : null;

function normalizePaymentExtras(extras) {
  if (!Array.isArray(extras)) return [];

  return extras
    .map((extra) => ({
      id: extra.id,
      nombre: extra.nombre,
      precio: Number(extra.precio ?? 0),
      moneda: extra.moneda,
      categoria: extra.categoria,
      cantidad: Math.max(0, Number(extra.cantidad ?? extra.quantity ?? 0)),
    }))
    .filter((extra) => extra.cantidad > 0 && Number.isFinite(extra.precio));
}

function buildMercadoPagoItems({ titulo, moneda, pricing, extras = [] }) {
  const currency = moneda || 'ARS';
  const items = [{
    title: titulo,
    unit_price: Number(pricing?.base ?? 0),
    quantity: 1,
    currency_id: currency,
  }];

  for (const extra of normalizePaymentExtras(extras)) {
    items.push({
      title: extra.nombre,
      unit_price: extra.precio,
      quantity: extra.cantidad,
      currency_id: extra.moneda || currency,
    });
  }

  return items;
}

function buildStripeLineItems({ titulo, moneda, pricing, extras = [] }) {
  const currency = normalizeStripeCurrency(moneda);

  const line_items = [{
    price_data: {
      currency,
      product_data: { name: titulo },
      unit_amount: toStripeMinorUnits(currency, pricing?.base ?? 0),
    },
    quantity: 1,
  }];

  for (const extra of normalizePaymentExtras(extras)) {
    line_items.push({
      price_data: {
        currency: normalizeStripeCurrency(extra.moneda || moneda),
        product_data: { name: extra.nombre },
        unit_amount: toStripeMinorUnits(extra.moneda || moneda, extra.precio),
      },
      quantity: extra.cantidad,
    });
  }

  return line_items;
}

function computePartidoDeadlineCancel(fecha, hora) {
  const time = hora ? String(hora).slice(0, 5) : '00:00';
  const matchDate = new Date(`${fecha}T${time}:00-03:00`);
  if (Number.isNaN(matchDate.getTime())) {
    return new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  }
  return new Date(matchDate.getTime() - 8 * 60 * 60 * 1000).toISOString();
}

async function resolveMercadoPagoClient(sedeId) {
  if (!sedeId) return mpClient;

  let route = await resolvePaymentRouteForCheckout({
    pgPool,
    sedeId,
    provider: 'mercadopago',
    runtime,
    env: process.env,
  });
  if (route.mode === 'oauth') {
    const expiry = Date.parse(String(route.tokenExpiresAt || ''));
    if (!Number.isFinite(expiry) || expiry <= Date.now() + 60000) {
      await refreshPaymentConnection(pgPool, {
        provider: 'mercadopago',
        sedeId,
        accountId: route.accountId,
        environment: route.environment,
        runtime,
        env: process.env,
      });
      route = await resolvePaymentRouteForCheckout({ pgPool, sedeId, provider: 'mercadopago', runtime, env: process.env });
    }
    return new MercadoPagoConfig({ accessToken: route.accessToken });
  }

  const { data: sedeRow, error } = await supabaseAdmin
    .from('sedes')
    .select('mp_access_token')
    .eq('id', sedeId)
    .maybeSingle();
  if (error) throw error;

  if (sedeRow?.mp_access_token) {
    return new MercadoPagoConfig({ accessToken: sedeRow.mp_access_token });
  }

  return mpClient;
}

async function createMercadoPagoPreferenceInternal({
  titulo,
  precio,
  moneda,
  sedeNombre,
  sedeId,
  reservaData,
  extras = [],
  pricing,
}) {
  assertOutboundDeliveryEnabled(runtime);
  const client = await resolveMercadoPagoClient(sedeId);
  const paymentExtras = extras ?? reservaData?.extras ?? [];
  const paymentPricing = pricing ?? {
    base: reservaData?.precio_base ?? precio,
    fee: 0,
    extrasSubtotal: reservaData?.extras_subtotal ?? 0,
    total: precio,
  };
  const items = buildMercadoPagoItems({
    titulo,
    moneda,
    pricing: paymentPricing,
    extras: paymentExtras,
  });
  const externalReference = reservaData?.reserva_id
    ? String(reservaData.reserva_id)
    : (reservaData?.id ? String(reservaData.id) : '');
  const preference = new Preference(client);
  const response = await preference.create({
    body: {
      items,
      back_urls: {
        success: 'padbolmatch://pago-exitoso',
        failure: 'padbolmatch://pago-error',
        pending: 'padbolmatch://pago-exitoso',
      },
      auto_return: 'approved',
      external_reference: externalReference,
      statement_descriptor: sedeNombre || 'Padbol Match',
    },
  });

  return {
    init_point: response.init_point,
    preference_id: response.id,
  };
}

async function resolveSedeIdByNombre(sedeNombre) {
  if (!sedeNombre) return null;

  const { data: sedeRow } = await supabaseAdmin
    .from('sedes')
    .select('id')
    .eq('nombre', sedeNombre)
    .maybeSingle();

  return sedeRow?.id ?? null;
}

function normalizeReservaCancha(cancha) {
  if (cancha == null || cancha === '') return null;
  return String(cancha);
}

async function triggerPartidoCreatorPayment({ reserva, partido, sedeNombre, sedeId }) {
  let resolvedSedeNombre = sedeNombre ?? reserva.sede ?? null;
  let resolvedSedeId = sedeId ?? null;

  if (!resolvedSedeId && resolvedSedeNombre) {
    resolvedSedeId = await resolveSedeIdByNombre(resolvedSedeNombre);
  }

  if (!resolvedSedeNombre && resolvedSedeId) {
    const { data: sedeRow } = await supabaseAdmin
      .from('sedes')
      .select('nombre')
      .eq('id', resolvedSedeId)
      .maybeSingle();
    resolvedSedeNombre = sedeRow?.nombre ?? 'Sede';
  }

  const titulo = `Partido ${resolvedSedeNombre} - ${reserva.fecha} ${String(reserva.hora).slice(0, 5)}`;
  const reservaData = {
    action: 'confirmar_prereserva',
    reserva_id: reserva.id,
    partido_id: partido.id,
    sede_id: resolvedSedeId,
    sede: resolvedSedeNombre ?? reserva.sede,
    fecha: reserva.fecha,
    hora: reserva.hora,
    cancha: reserva.cancha,
    precio: reserva.precio,
    user_id: reserva.user_id,
  };

  const payment = await createMercadoPagoPreferenceInternal({
    titulo,
    precio: reserva.precio,
    moneda: reserva.moneda ?? 'ARS',
    sedeNombre: resolvedSedeNombre,
    sedeId: resolvedSedeId,
    reservaData,
    pricing: {
      base: reserva.precio,
      fee: 0,
      total: reserva.precio,
    },
  });

  await supabaseAdmin
    .from('reservas')
    .update({ pago_estado: 'pendiente_cobro' })
    .eq('id', reserva.id);

  await supabaseAdmin
    .from('partidos_abiertos')
    .update({ pago_url: payment.init_point ?? null })
    .eq('id', partido.id);

  return payment;
}

// Frontend URL for MP redirect callbacks
const FRONTEND_URL = process.env.FRONTEND_URL || 'https://padbol-match.netlify.app';
if (!process.env.FRONTEND_URL) {
  console.warn(`⚠️  FRONTEND_URL no está configurado — usando fallback: ${FRONTEND_URL}`);
}

// Twilio (desde .env)
const TWILIO_ACCOUNT_SID   = process.env.TWILIO_ACCOUNT_SID;
const TWILIO_AUTH_TOKEN    = process.env.TWILIO_AUTH_TOKEN;
const TWILIO_WHATSAPP_FROM = process.env.TWILIO_WHATSAPP_FROM || 'whatsapp:+14155238886';
const twilioTransport = twilio(TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN);
const twilioClient = new Proxy(twilioTransport, {
  get(target, property, receiver) {
    if (property === 'messages' && !runtime.outboundDeliveryEnabled) return { create: async () => ({ disabled: true }) };
    return Reflect.get(target, property, receiver);
  },
});

// ─── JWT + user_roles (mi-rol para panel /admin) ─────────────────────────────
const LEGACY_SUPER_ADMIN_EMAILS_API = [];

async function authUserFromBearer(req) {
  const auth = String(req.headers.authorization || '');
  const m = auth.match(/^Bearer\s+(.+)$/i);
  if (!m) return null;
  const token = m[1].trim();
  if (!token) return null;
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data?.user?.id) return null;
  return data.user;
}

async function fetchUserRoleRow(email) {
  const em = String(email || '').trim().toLowerCase();
  if (!em) return null;
  // supabaseAdmin: bypass RLS (el client anon puede no ver user_roles).
  let q = await supabaseAdmin
    .from('user_roles')
    .select('role, alcance, organizacion_id, provincia, ciudad, sede_id, nombre, pais, email, torneos_oficiales_habilitados')
    .eq('email', em)
    .maybeSingle();
  if (q.error && /colum|column/i.test(String(q.error.message || ''))) {
    q = await supabaseAdmin
      .from('user_roles')
      .select('role, sede_id, nombre, pais, email')
      .eq('email', em)
      .maybeSingle();
  }
  if (q.error) return null;
  return q.data;
}

const whatsappOperators = new Set(
  String(process.env.WHATSAPP_ASSISTANT_OPERATORS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .filter(email => !CRM_COMMERCIAL_OPERATORS.some(operator => operator.email === email)),
);
const whatsappSuperAdminEmails = new Set(LEGACY_SUPER_ADMIN_EMAILS_API);

const whatsappAdminService = createWhatsappAdminService({
  resolvePermissions: commercialSafeWhatsappPermissions,
  repository: createSupabaseWhatsappAdminRepository(supabaseAdmin),
  operators: whatsappOperators,
  superAdminEmails: whatsappSuperAdminEmails,
});
registerWhatsappAdminRoutes(app, { whatsappAdminService, authUserFromBearer, fetchUserRoleRow });

registerWhatsappContextRoute(app, { repository: createWhatsappContextRepository(supabaseAdmin), secret: process.env.WHATSAPP_CONTEXT_BINDING_SECRET, allowedSender: process.env.WHATSAPP_CONTEXT_ALLOWED_SENDER, rawParser: (_req, _res, next) => next() });
const crmService = createCrmService({ repository: createSupabaseCrmRepository(supabaseAdmin),
  whatsappAtomicConversationEnabled: resolveWhatsappProductionMenuFlags(process.env).reviewEnabled });
const crmLeadAnalyzer = createCrmLeadAutoAnalyzer({ crmService });
const crmEmailReturn = createCrmEmailReturnQueue({pool:pgPool,emailReturn:createCrmEmailReturn({pool:pgPool})});
registerCrmEmailProviderRoute(app,{emailReturn:crmEmailReturn});
const crmEmailSender = routeCrmEmailSender({commercialSender:createCrmEmailSender({ runtime }),supportSender:createCrmSupportSender({ runtime })});
const crmAdminService = createCrmAdminService({
  repository: createSupabaseCrmRepository(supabaseAdmin),
  operators: whatsappOperators,
  superAdminEmails: whatsappSuperAdminEmails,
  sendWhatsappReply: whatsappQaCrmManualSenderFactory?.({ supabaseAdmin }) || crmWhatsappManualSenderFactory?.({ supabaseAdmin }) || null,
  sendEmailReply: crmEmailSender,
  leadAnalyzer: crmLeadAnalyzer,
  superAdminCanOperate: Boolean(whatsappQaCrmManualSenderFactory),
  commercialOperators: CRM_COMMERCIAL_OPERATORS,
  supportOperators: CRM_SUPPORT_OPERATORS,
  supportActivityAtomicEnabled: process.env.CRM_SUPPORT_PROTOCOL_ENABLED === 'true',
  deskOperators: readCrmDeskOperators(process.env),
  whatsappMenuReviewEnabled: resolveWhatsappProductionMenuFlags(process.env).reviewEnabled,
});
registerCrmAdminRoutes(app, {
  crmAdminService,
  authUserFromBearer,
  fetchUserRoleRow,
  fetchUserRoleRowForAuthUser,
});
registerWhatsappMediaAccessRoute(app, { crmAdminService, supabaseAdmin, authUserFromBearer, fetchUserRoleRow, fetchUserRoleRowForAuthUser });
registerProspectRoutes(app, { db:supabaseAdmin, pool:pgPool, authUserFromBearer, resolveTrustedSuperadmin:createCommercialSuperadminResolver(supabaseAdmin) });
mountCrmCompetitionRequestsQa(app,{pool:pgPool,db:supabaseAdmin,runtime,authUserFromBearer,resolveTrustedSuperadmin:createCommercialSuperadminResolver(supabaseAdmin)});
mountSedeCompetitionRequestsQa(app,{pool:pgPool,runtime,getAuthenticatedUser,fetchUserRoleRowForAuthUser,legacySuperAdminEmails:LEGACY_SUPER_ADMIN_EMAILS_API});
mountSedeInstructorRequestsQa(app,{pool:pgPool,runtime,getAuthenticatedUser,fetchUserRoleRowForAuthUser});
// OAuth account linking is OFF by default and never used by checkout until the documented gap is closed.
mountPaymentConnectionsRoutes(app,{pool:pgPool,runtime,env:process.env,getAuthenticatedUser,fetchUserRoleRowForAuthUser,legacySuperAdminEmails:[]});
registerCrmSpaceAdminRoutes(app, { db:supabaseAdmin, pool:pgPool, authUserFromBearer, resolveTrustedSuperadmin:createCommercialSuperadminResolver(supabaseAdmin) });
registerCrmSpaceTicketRoutes(app, { db:supabaseAdmin, pool:pgPool, authUserFromBearer, resolveTrustedSuperadmin:createCommercialSuperadminResolver(supabaseAdmin) });
registerAcademyPaymentRoutes(app,{db:supabaseAdmin,inboundSecret:process.env.CRM_INBOUND_FORM_SECRET || process.env.CRM_INBOUND_EMAIL_SECRET || '',authUserFromBearer});
registerAcademyStudentRoutes(app,{db:supabaseAdmin,authUserFromBearer:async req=>{
  const user=await authUserFromBearer(req);
  if(user?.id && user.email_confirmed_at) await claimAcademyPayments(supabaseAdmin,user);
  return user;
}});
// The team workspace is inert until all rollout gates and its database migration are verified.
const qaCommercialCore=initializeQaCommercialCore({app,db:supabaseAdmin,pool:pgPool,runtime,authUserFromBearer,resolveTrustedSuperadmin:createCommercialSuperadminResolver(supabaseAdmin),channelProbe:commercialChannelProbe});
if (!qaCommercialCore.enabled) initializeCommercialRollout({
  app,
  db: supabaseAdmin,
  authUserFromBearer,
  manualWhatsappSender: crmWhatsappManualSenderFactory?.({ supabaseAdmin }) || null,
  emailSender: crmEmailSender,
  resolveTrustedSuperadmin: createCommercialSuperadminResolver(supabaseAdmin),
  onNewLead: event => leadNotifications?.notifyExisting(event.conversationId, 'form'),
  leadAnalyzer: crmLeadAnalyzer,
  translateMessage: translateCrmMessage,
  channelProbe: commercialChannelProbe,
  legacyBootstrap: initializeCommercialCases,
});

const whatsappMenuAtomicStore = process.env.WHATSAPP_MENU_ATOMIC_QA_ENABLED === 'true'
  && process.env.BACKEND_RUNTIME_MODE === 'staging' && SUPABASE_SERVICE_ROLE_KEY
  ? createWhatsappMenuAtomicStore(supabaseAdmin) : null;
// A dedicated QA-only gate; this does not enable general background sends.
const whatsappContextRelay = process.env.WHATSAPP_CONTEXT_QA_RELAY_ENABLED === 'true'
  ? createWhatsappContextRelay({ repository: createSupabaseContextOutbox(supabaseAdmin) }) : null;
const crmFunnel = createCrmFunnel({
  crmService,
  atomicMenuStore: whatsappMenuAtomicStore,
  languageMenu: isWhatsappQaMenuEnabled(process.env, { atomicMenuStore: whatsappMenuAtomicStore,
    qaRelay, sandboxFactory: whatsappQaSandboxServiceFactory, outboundEnabled: runtime.outboundDeliveryEnabled })
    ? createWhatsappLanguageMenu() : null,
  paths: parseCrmFunnelPaths(process.env.CRM_WHATSAPP_FUNNEL_PATHS_JSON),
  contextBridgeSender: (process.env.WHATSAPP_CONTEXT_BINDING_SECRET?.length >= 32
    && /^[1-9][0-9]{7,14}$/.test(process.env.WHATSAPP_CONTEXT_ALLOWED_SENDER || ''))
    ? process.env.WHATSAPP_CONTEXT_ALLOWED_SENDER : null,
});
let leadNotifications = null;
registerCrmInboundRoutes(app, {
  crmService,
  db: supabaseAdmin,
  pool: pgPool,
  leadAnalyzer: crmLeadAnalyzer,
  emailInboundSecret: process.env.CRM_INBOUND_EMAIL_SECRET || '',
  formInboundSecret: process.env.CRM_INBOUND_FORM_SECRET || '',
  onNewLead: event => leadNotifications?.notify(event),
  onExperienceAction: event => leadNotifications?.notifyExisting(event.conversation?.id, 'form'),
});
const crmImapInboxSync = createCrmImapInboxSync({
  crmService,
  config: {...readCrmImapConfig(process.env),readOnly:true,redactErrors:true},
  emailReturn: crmEmailReturn.enabled ? crmEmailReturn : null,
  readCommercialSenders: createCommercialImapSenderReader({pool:pgPool}),
});
crmImapInboxSync.start();
const crmSupportInboxSync = createCrmImapInboxSync({crmService,config:readCrmSupportImapConfig(process.env)});
crmSupportInboxSync.start();

/** Rol autenticado: `user_id` (JWT) primero, luego email. Service role bypass RLS. */
async function fetchUserRoleRowForAuthUser(user) {
  return resolveStoredRoleForVerifiedUser(supabaseAdmin, user);
}

function buildMiRolJsonPayload(email, row) {
  const em = String(email || '').trim().toLowerCase();
  if (!row) {
    return {
      email: em,
      rol: null,
      role: null,
      sede_id: null,
      sedeId: null,
      nombre: null,
      pais: null,
      torneosOficialesHabilitados: false,
    };
  }
  const sedeIdRaw = row.sede_id;
  const sedeIdNum =
    sedeIdRaw != null && sedeIdRaw !== '' ? Number(sedeIdRaw) : null;
  const rol =
    String(row.role || '')
      .trim()
      .toLowerCase() || null;
  return {
    email: String(row.email || em).trim().toLowerCase(),
    rol,
    role: rol,
    sede_id: Number.isFinite(sedeIdNum) ? sedeIdNum : null,
    sedeId: Number.isFinite(sedeIdNum) ? sedeIdNum : null,
    alcance: row.alcance || null,
    organizacion_id: row.organizacion_id || null,
    provincia: row.provincia || null,
    ciudad: row.ciudad || null,
    nombre: row.nombre ?? null,
    pais: row.pais ?? null,
    torneosOficialesHabilitados: Boolean(row.torneos_oficiales_habilitados),
  };
}

/** Rol en `user_roles` solo por `user_id` (JWT UUID). */
async function fetchUserRoleRowByJwtUserId(userId) {
  const uid = String(userId || '').trim();
  if (!uid) return { data: null, error: null };
  let q = await supabaseAdmin
    .from('user_roles')
    .select('role, alcance, organizacion_id, provincia, ciudad, sede_id, nombre, pais, email, torneos_oficiales_habilitados, user_id')
    .eq('user_id', uid)
    .maybeSingle();
  if (q.error && /colum|column/i.test(String(q.error.message || ''))) {
    q = await supabaseAdmin
      .from('user_roles')
      .select('role, sede_id, nombre, pais, email, user_id')
      .eq('user_id', uid)
      .maybeSingle();
  }
  return q;
}

function buildDefaultJugadorMiRolPayload(email) {
  const em = String(email || '').trim().toLowerCase();
  return {
    email: em,
    rol: 'jugador',
    role: 'jugador',
    sede_id: null,
    sedeId: null,
    nombre: null,
    pais: null,
    torneosOficialesHabilitados: false,
  };
}

/** GET /api/auth/mi-rol y GET /api/usuarios/mi-rol — JWT; lectura `user_roles`. */
async function handleGetMiRol(req, res) {
  try {
    const authUser = await authUserFromBearer(req);
    if (!authUser?.id) return res.status(401).json({ error: 'No autorizado' });

    const userId = String(authUser.id).trim();
    const email = String(authUser.email || '').trim().toLowerCase();

    console.log('[mi-rol] lookup:', { userId });

    const row = await fetchUserRoleRowForAuthUser(authUser);
    const roleError = null;

    console.log('[mi-rol] user_roles query result:', {
      userId,
      hasRow: Boolean(row),
      role: row?.role ?? null,
      sede_id: row?.sede_id ?? null,
      error: roleError?.message ?? null,
    });

    if (roleError || !row) {
      return res.json(buildDefaultJugadorMiRolPayload(email));
    }

    return res.json(buildMiRolJsonPayload(email, row));
  } catch (err) {
    console.error('❌ GET mi-rol:', err.message);
    return sendHttpError(res, err, { fallbackMessage: 'Error al obtener rol' });
  }
}

app.get('/api/auth/mi-rol', handleGetMiRol);
app.get('/api/usuarios/mi-rol', handleGetMiRol);

// WhatsApp confirmation helper
async function sendWhatsAppConfirmation(phone, { sede, fecha, hora, cancha, direccion }) {
  // Normalise number → E.164 without leading +, then prepend whatsapp:+
  const digits = String(phone).replace(/\D/g, '');
  const e164   = digits.startsWith('+') ? digits : `+${digits}`;
  const to     = `whatsapp:${e164}`;

  const body =
`✅ *Reserva confirmada en ${sede}*

📅 Fecha: ${fecha}
⏰ Hora: ${hora}
🎾 Cancha: ${cancha}${direccion ? `\n📍 ${direccion}` : ''}

⏱ Te esperamos 10 minutos antes.
❌ Podés cancelar hasta 24hs antes desde tu perfil en PADBOL MATCH.
💬 Ante cualquier consulta escribinos por WhatsApp.

*PADBOL MATCH*`;

  await twilioClient.messages.create({ from: TWILIO_WHATSAPP_FROM, to, body });
  console.log(`✓ WhatsApp enviado — dest ${maskPhone(to) || 'ok'}`);
}

async function getAuthenticatedUser(req) {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    return { user: null, status: 401, error: 'Se requiere Authorization Bearer token' };
  }

  const token = authHeader.slice(7);
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data?.user) {
    return { user: null, status: 401, error: 'Token inválido o expirado' };
  }

  return { user: data.user, status: null, error: null };
}

function buildUserEmailOrIdFilters(user, { emailField = 'email', userIdFields = ['user_id'] } = {}) {
  const filters = [];

  if (user.email) {
    filters.push(`${emailField}.eq."${String(user.email).replace(/"/g, '\\"')}"`);
  }

  for (const field of userIdFields) {
    filters.push(`${field}.eq.${user.id}`);
  }

  return filters;
}

function mapMisInscripcionRow(row) {
  const torneo = row.torneos ?? {};

  return {
    torneo_id: row.torneo_id ?? torneo.id ?? null,
    id: torneo.id ?? row.torneo_id ?? null,
    nombre: torneo.nombre ?? null,
    sede_nombre: torneo.sedes?.nombre ?? null,
    sede_id: torneo.sede_id ?? null,
    fecha_inicio: torneo.fecha_inicio ?? null,
    fecha_fin: torneo.fecha_fin ?? null,
    formato: torneo.tipo_torneo ?? null,
    tipo_torneo: torneo.tipo_torneo ?? null,
    categoria: torneo.categoria ?? torneo.nivel_torneo ?? null,
    estado: torneo.estado ?? null,
    created_at: row.created_at ?? null,
  };
}

function getTodayArgentinaDate() {
  const nowAR = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Argentina/Buenos_Aires' }));
  const year = nowAR.getFullYear();
  const month = String(nowAR.getMonth() + 1).padStart(2, '0');
  const day = String(nowAR.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function parseCheckinQrCode(qrCode) {
  try {
    const parsed = typeof qrCode === 'string' ? JSON.parse(qrCode) : qrCode;
    if (!parsed || typeof parsed !== 'object') return null;

    return {
      reserva_id: parsed.reserva_id ?? parsed.reservaId ?? null,
      user_id: parsed.user_id ?? parsed.userId ?? null,
      sede_id: parsed.sede_id ?? parsed.sedeId ?? null,
      fecha: parsed.fecha ?? null,
      hora: parsed.hora ?? null,
      ts: parsed.ts ?? null,
    };
  } catch {
    return null;
  }
}

async function reservaMatchesSedeId(reserva, sedeId) {
  const { data: sedeRow } = await supabaseAdmin
    .from('sedes')
    .select('id, nombre')
    .eq('id', sedeId)
    .maybeSingle();

  if (!sedeRow) return false;
  return reservaMatchesSede(reserva, { sedeId, sedeNombre: sedeRow.nombre });
}

async function getSedeNombre(reserva, sedeId) {
  if (reserva.sede_nombre) return reserva.sede_nombre;
  if (reserva.sede) return reserva.sede;

  const { data: sedeRow } = await supabaseAdmin
    .from('sedes')
    .select('nombre')
    .eq('id', sedeId)
    .maybeSingle();

  return sedeRow?.nombre ?? null;
}

function reservaBelongsToUser(reserva, user, qrUserId) {
  if (user.email && reserva.email && reserva.email === user.email) return true;
  if (reserva.user_id && reserva.user_id === user.id) return true;
  if (qrUserId && qrUserId === user.id) return true;
  return false;
}

async function qaCatalogAudience(req) {
  if (!req.headers?.authorization) return null;
  const { user } = await getAuthenticatedUser(req);
  return user ? {user, role: await resolveAuthRoleForUser(user, LEGACY_TORNEO_ADMIN_DEPS)} : null;
}

app.use(createQaFipaEnrollmentMiddleware({pool:pgPool,runtime,getAuthenticatedUser}));
const qaRegistrationWindowService=createQaRegistrationWindowService({pool:pgPool,runtime});
const qaLightningAfterCreate=createQaLightningAfterCreate({runtime});
const qaRegistrationAfterCreate=createQaRegistrationAfterCreate({runtime});
const qaTournamentCalendarStore=createQaTournamentCalendarStore({pool:pgPool,runtime,afterCreate:async(client,context)=>{await qaLightningAfterCreate(client,context);await qaRegistrationAfterCreate(client,context);await persistPromotionAfterCreate(client,context);}});
mountQaLightningRoutes(app,{pool:pgPool,runtime,getAuthenticatedUser});
mountTeamCancellationQaRoutes(app,{pool:pgPool,runtime,getAuthenticatedUser,assertTournamentVisible:createTournamentVisibilityAssertion({db:supabaseAdmin,getAudience:qaCatalogAudience,requireQa:true}),env:process.env});
mountQaInscriptionCreateRoutes(app, { pool: pgPool, runtime, getAuthenticatedUser, assertTournamentVisible: createTournamentVisibilityAssertion({ db: supabaseAdmin, getAudience: qaCatalogAudience }), assertQaTournamentWritable: createTournamentVisibilityAssertion({ db: supabaseAdmin, getAudience: qaCatalogAudience, requireQa: true }), env: process.env });
mountPlayerOwnEnrollmentRoutes(app,{pool:pgPool,runtime,getAuthenticatedUser,assertTournamentVisible:createTournamentVisibilityAssertion({db:supabaseAdmin,getAudience:qaCatalogAudience}),assertQaTournamentWritable:createTournamentVisibilityAssertion({db:supabaseAdmin,getAudience:qaCatalogAudience,requireQa:true}),env:process.env});
mountQaTeamJoinRoutes(app,{pool:pgPool,runtime,getAuthenticatedUser,assertTournamentVisible:createTournamentVisibilityAssertion({db:supabaseAdmin,getAudience:qaCatalogAudience}),env:process.env});
mountPlayerLightningPlaceQaRoutes(app,{pool:pgPool,runtime,getAuthenticatedUser,assertTournamentVisible:createTournamentVisibilityAssertion({db:supabaseAdmin,getAudience:qaCatalogAudience}),env:process.env});
mountTournamentOpeningSubscriptionQa(app,{pool:pgPool,runtime,getAuthenticatedUser,getAudience:qaCatalogAudience,env:process.env});
mountTournamentPromotionQa(app,{pool:pgPool,runtime,getAuthenticatedUser,fetchUserRoleRowForAuthUser});
mountQaTournamentCalendarRoutes(app,{store:qaTournamentCalendarStore,runtime,getAuthenticatedUser});
app.use('/api/torneos/:torneoId', createTournamentReadVisibility({db:supabaseAdmin,getAudience:qaCatalogAudience,onError:sendHttpError}));

const qaSedeCover=mountSedeCoverQa(app,{pool:pgPool,storage:supabaseAdmin.storage,runtime,getAuthenticatedUser,fetchUserRoleRowForAuthUser});
mountClubReservaManualQa(app,{pool:pgPool,db:supabaseAdmin,runtime,getAuthenticatedUser,fetchUserRoleRowForAuthUser});
mountClubReservaActionsQaRoutes(app,{store:createQaClubReservaActionsStore({pool:pgPool,runtime}),getAuthenticatedUser});

// GET sedes
app.get('/api/sedes', async (req, res) => {
  try {
    const sport = normalizeAvailabilitySport(req.query.deporte);
    console.log('📡 GET /api/sedes - Conectando a Supabase...');
    const { data, error } = await supabaseAdmin
      .from('sedes')
      .select(selectWithAltaLifecycle(`${SEDE_PAYMENT_STATUS_SELECT},es_prueba`));

    if (error) {
      console.error('❌ Error Supabase GET /api/sedes:', summarizeError(error));
      throw error;
    }

    console.log(`✓ GET /api/sedes — ${(data || []).length} sede(s)`);
    const audience = await qaCatalogAudience(req);
    const visible = (data || []).filter(row => canReadQaCatalogRow(row, audience));
    let sedes = await enrichSedesWithCourtCatalog(supabaseAdmin, visible.map(row => pickPlayerSedeSummary(pickPublicSedeWithPaymentStatus(row))));
    if(qaSedeCover){sedes=await qaSedeCover.decorateVisible(sedes);res.set('Cache-Control','private, no-store');}
    res.json(sport ? sedes.filter(sede => sede.deportes_disponibles.includes(sport)) : sedes);
  } catch (err) {
    console.error('❌ Error GET /api/sedes:', err.message);
    sendHttpError(res, err);
  }
});

mountSedesProfileRoutes(app, {
  readManualVenueLocation: miSedeSettingsEnabled() ? async id => (await readMiSedeSettings(createQaGuardedPool(pgPool,{runtime,env:process.env}),id)).settings.ubicacion_manual : undefined,
  decorateVisibleSedeCovers:qaSedeCover?.decorateVisible,
  qaCatalogAudience,
  supabase,
  supabaseAdmin,
  pgPool,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
  env: process.env,
});

mountSedeMiSedeSettingsRoutes(app, {
  supabaseAdmin,
  pgPool:createQaGuardedPool(pgPool,{runtime,env:process.env}),
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  qaCatalogAudience,
});

mountSedeMiSedeHorarioRoutes(app, {
  supabaseAdmin,
  pgPool,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
});
// Archivo privado de contratos: adaptador concreto con el SDK existente, pero
// apagado por defecto. Sin SEDE_CONTRATOS_PRIVATE_STORAGE_ENABLED='true' el
// mount recibe null y el archivo falla cerrado; el metadata-only sigue activo.
const sedeContractPrivateStorage = createSedeContractPrivateStorage({
  supabaseAdmin,
  enabled: process.env.SEDE_CONTRATOS_PRIVATE_STORAGE_ENABLED === 'true',
});
mountSedeContractsRoutes(app, {
  supabaseAdmin,
  pgPool,
  authUserFromBearer,
  privateStorage: sedeContractPrivateStorage,
});
mountClubCustomerImport(app,{pool:pgPool,getAuthenticatedUser,enabled:process.env.CLUB_CUSTOMER_IMPORT_ENABLED==='true'});
mountCanchasRoutes(app, {
  supabaseAdmin,
  pgPool,
  atomicWritesEnabled: runtime.staging && process.env.CANCHAS_ATOMIC_WRITE_ENABLED === 'true',
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
  env: process.env,
});
mountSurgeRoutes(app, {
  supabaseAdmin,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
});
mountResenasRoutes(app, {
  pgPool,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
});
mountReputacionRoutes(app, {
  pgPool,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
});
mountReservasDiagnosticoRoutes(app, {
  pgPool,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
});
mountReservasHoldCleanupRoutes(app, {
  supabaseAdmin,
  pgPool,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
});
mountSedeExtrasRoutes(app, {
  supabaseAdmin,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
});
mountStoreSedeConfigRoutes(app, {
  supabaseAdmin,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
});
mountStoreAdminRoutes(app, {
  supabaseAdmin,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
});
mountStorePublicRoutes(app, {
  supabaseAdmin,
  getAuthenticatedUser,
});
mountBookingCapabilities(app);
mountSedesDuracionesRoutes(app, {
  supabaseAdmin,
  pgPool,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
  env: process.env,
});
mountAdminJugadoresRoutes(app, {
  supabaseAdmin,
  pgPool,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
});
mountAdminCoreRoutes(app, {
  pgPool,
  resolveTerritorialScope: (req) => releaseServices.adminListScopeFromRequest(req),
  sedesPermitidasPorScope: (scope) => releaseServices.sedesPermitidasPorScope(scope),
  supabaseAdmin,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
});
mountAdminValidationAndChannelsRoutes(app, {
  supabaseAdmin,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
});
mountBuscaDuplaRoutes(app, { supabaseAdmin, getAuthenticatedUser });
mountAdminQaPanelRoutes(app, {
  supabaseAdmin,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
});
mountNextGenerationStatusRoutes(app, {
  supabaseAdmin,
  getAuthenticatedUser,
});
registerNextGenerationAdminRoutes(app, {
  supabaseAdmin,
  pgPool,
  adminListScopeFromRequest: (req) => releaseServices.adminListScopeFromRequest(req),
});
mountAdminProfesoresRoutes(app, {
  supabaseAdmin,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
});
mountLicenseRequestRoutes(app, {
  supabaseAdmin,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
  crmService,
  leadAnalyzer: crmLeadAnalyzer,
});
// Candidate is OFF until schema, recovery and end-to-end gates are verified.
const nationsGamesEnabled = process.env.NATIONS_GAMES_ENABLED === 'true';
if (nationsGamesEnabled && !pgPool) throw new Error('NATIONS_GAMES_REQUIRES_POSTGRES');
registerNationsMarkerDurableRoutes(app,{pgPool,getAuthenticatedUser,fetchUserRoleRowForAuthUser,enabled:nationsGamesEnabled,onCommitted:createNationsPublicScoreboardPublisher({io,supabaseAdmin,pool:pgPool})});
const stopNationsGamesRecovery = startGamesFinalizationRecovery({pool:pgPool,db:supabaseAdmin,enabled:nationsGamesEnabled,onResult:result=>{
  if(['blocked','pending'].includes(result.status))console.warn('[nations-games-recovery]',{status:result.status,reason:result.reason,scoreboardId:result.scoreboardId});
}});
httpServer.once('close',stopNationsGamesRecovery);
app.use('/api/scoreboard/partidos/:id/live', createScoreboardLiveRouter({pgPool,getAuthenticatedUser}));
mountScoreboardRoutes(app, {
  supabaseAdmin,
  casualScoringPolicyEnabled,
  nationsGamesEnabled,
  nationsGamesPool: pgPool,
  recoverNationsFinalization: scoreboardId=>recoverOneGamesFinalization({pool:pgPool,db:supabaseAdmin,scoreboardId}),
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
  io,
  // Recovery must stay enabled if transitions are turned off after activation.
  scoreboardSuspensionCandidateEnabled: process.env.SCOREBOARD_SUSPENSION_ENABLED === 'true' && process.env.SCOREBOARD_SUSPENSION_RECOVERY_ENABLED === 'true',
  scoreboardSuspensionRecoveryEnabled: process.env.SCOREBOARD_SUSPENSION_RECOVERY_ENABLED === 'true',
  env: process.env,
});
initScoreboardSocket(io,{supabaseAdmin,getAuthenticatedUser,getRole:user=>resolveAuthRoleForUser(user,LEGACY_TORNEO_ADMIN_DEPS)});
mountTorneoInteresRoutes(app, {
  supabaseAdmin,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
});
mountListaEsperaGeneralRoutes(app, {
  supabaseAdmin,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
});
mountLogrosPremiosRoutes(app, {
  supabaseAdmin,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
});
mountPremiosCanjeablesRoutes(app, {
  supabaseAdmin,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
});
mountLigasPremiosRoutes(app, {
  supabaseAdmin,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
});
mountNotificacionesRoutes(app, { supabaseAdmin, getAuthenticatedUser });
mountMercadoPagoWebhookRoutes(app, {
  pgPool,
  supabase,
  sendWhatsAppConfirmation,
  defaultMpToken: process.env.MP_ACCESS_TOKEN || '',
  runtime,
  env: process.env,
});
mountStripeWebhookRoutes(app, {
  pgPool,
  supabase,
  stripeClient,
  stripeConnectClient: stripeConnectTestClient,
  sendWhatsAppConfirmation,
  runtime,
  env: process.env,
});
mountRankingsLeaderboardRoutes(app, { supabaseAdmin, getAuthenticatedUser });
const fipaClaimStore = mountFipaRankingClaimRoutes(app,{pgPool,getAuthenticatedUser,fetchUserRoleRowForAuthUser});
mountFipaOfficialRankingRoutes(app,{readLinks:()=>fipaClaimStore.links()});
mountArenaRoutes(app, { supabaseAdmin, getAuthenticatedUser });
mountComunidadRoutes(app, {
  supabaseAdmin,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
});
mountJugadorBuscarRoutes(app, {
  supabaseAdmin,
  getAuthenticatedUser,
  isSolicitudPendienteActiva,
});

// GET /api/sedes/:id — datos públicos de la sede (reserva, horarios, precios; sin JWT)
app.get('/api/sedes/:id', async (req, res) => {
  try {
    const sedeId = parseInt(req.params.id, 10);
    if (Number.isNaN(sedeId)) {
      return res.status(400).json({ error: 'ID de sede inválido' });
    }

    const { data, error } = await supabaseAdmin
      .from('sedes')
      .select(selectWithAltaLifecycle(`${SEDE_PAYMENT_STATUS_SELECT},es_prueba`))
      .eq('id', sedeId)
      .maybeSingle();

    if (error) throw error;
    const audience = await qaCatalogAudience(req);
    if (!data || !canReadQaCatalogRow(data, audience)) {
      return res.status(404).json({ error: 'Sede no encontrada' });
    }

    const [withCatalog] = await enrichSedesWithCourtCatalog(supabaseAdmin, [pickPublicSedeWithPaymentStatus(data)]);
    let dto = enrichSedeWithHeroPhoto(withCatalog);
    if(qaSedeCover){[dto]=await qaSedeCover.decorateVisible([dto]);res.set('Cache-Control','private, no-store');}
    res.json(resolveTorneoAdminAccess(audience, data.id).allowed ? dto : pickPlayerSedeSummary(dto));
  } catch (err) {
    console.error('❌ Error GET /api/sedes/:id:', err.message);
    sendHttpError(res, err);
  }
});

// GET /api/sedes/:id/extras — extras públicos para checkout (sin JWT)
app.get('/api/sedes/:id/extras', async (req, res) => {
  try {
    const sid = parseInt(String(req.params.id || '').trim(), 10);
    if (!Number.isFinite(sid) || sid <= 0) {
      return res.status(400).json({ error: 'sede_id inválido' });
    }

    const { data, error } = await supabaseAdmin
      .from('sede_extras')
      .select('id,nombre,descripcion,precio,precio_moneda,imagen_url,stock')
      .eq('sede_id', sid)
      .eq('activo', true)
      .eq('aprobado_super', true)
      .order('nombre', { ascending: true });
    if (error) throw error;

    const extras = (data || [])
      .filter((row) => {
        if (row.stock == null) return true;
        const s = parseInt(String(row.stock), 10);
        return Number.isFinite(s) && s > 0;
      })
      .map((row) => ({
        ...row,
        precio: row.precio != null ? Math.round(Number(row.precio)) : 0,
      }));

    res.json({ extras });
  } catch (err) {
    console.error('❌ GET /api/sedes/:id/extras:', {
      sedeId: req.params.id,
      message: err?.message || String(err),
      code: err?.code,
      details: err?.details,
      stack: err?.stack,
    });
    sendHttpError(res, err);
  }
});

// GET disponibilidad — slots con reservas + partidos_abiertos (cancha + hora)
app.get('/api/disponibilidad', async (req, res) => {
  try {
    const sedeId = parsePositiveInt(req.query.sede_id);
    const fecha = req.query.fecha;
    const duracionMinutos = parsePositiveInt(req.query.duracion) ?? 90;
    const expandCourts = req.query.expand_courts === 'true' || req.query.expand_courts === '1';

    if (sedeId == null || !fecha) {
      return res.status(400).json({ error: 'sede_id y fecha son requeridos' });
    }

    const slots = await buildDisponibilidadSlots(supabaseAdmin, {
      sedeId,
      fecha,
      duracionMinutos,
      expandCourts,
      calendarBlockRanges:qaTournamentCalendarStore?await qaTournamentCalendarStore.courtBlocks(sedeId,fecha):[],
      deporte: req.query.deporte,
    });

    if (!slots) {
      return res.status(404).json({ error: 'Sede no encontrada' });
    }

    res.json({ slots });
  } catch (err) {
    console.error('❌ Error GET /api/disponibilidad:', err.message);
    sendHttpError(res, err);
  }
});

// GET bloqueos (reservas + partidos) para fallback del cliente
app.get('/api/disponibilidad/bloqueos', async (req, res) => {
  try {
    const sedeId = parsePositiveInt(req.query.sede_id);
    const fecha = req.query.fecha;

    if (sedeId == null || !fecha) {
      return res.status(400).json({ error: 'sede_id y fecha son requeridos' });
    }

    const { data: sede, error: sedeErr } = await supabaseAdmin
      .from('sedes')
      .select('id, nombre')
      .eq('id', sedeId)
      .maybeSingle();

    if (sedeErr) throw sedeErr;
    if (!sede) {
      return res.status(404).json({ error: 'Sede no encontrada' });
    }

    const occupancy = await fetchDisponibilidadOccupancy(supabaseAdmin, {
      sedeId,
      sedeNombre: sede.nombre,
      fecha,
    });

    res.json(occupancy);
  } catch (err) {
    console.error('❌ Error GET /api/disponibilidad/bloqueos:', err.message);
    sendHttpError(res, err);
  }
});

// GET disponibilidad — reservas bloqueantes por sede (nombre) + fecha
app.get('/api/disponibilidad/:sede/:fecha', async (req, res) => {
  try {
    const { sede, fecha } = req.params;
    const sedeId = req.query.sede_id == null ? null : parsePositiveInt(req.query.sede_id);
    if (req.query.sede_id != null && !sedeId) return res.status(400).json({ error: 'sede_id inválido' });
    const occupancy = await readPublicReservationOccupancy(supabaseAdmin, { sede, sedeId, fecha });
    res.set('Cache-Control', 'no-store');
    res.json(occupancy);
  } catch (err) {
    sendHttpError(res, err);
  }
});

// POST reserva
app.post('/api/reservas', reservasWriteRateLimit, crearReservaHandler({
  getAuthenticatedUser,
  supabaseAdmin,
  pgPool,
  computePartidoDeadlineCancel,
  sendHttpError,
}));

if (casualScoringPolicyEnabled) mountReservaScoreboardConfigRoutes({
  app,
  pool: pgPool,
  getAuthenticatedUser,
  supabaseAdmin,
  resolveAdminRole: user => resolveAuthRoleForUser(user, { fetchUserRoleRowForAuthUser }),
});

// POST /api/reservas/:id/confirmar — deshabilitado: confirmación solo vía pago MP verificado
app.post('/api/reservas/:id/confirmar', async (req, res) => {
  return res.status(410).json({
    error: 'Este endpoint ya no confirma reservas. La confirmación ocurre automáticamente tras un pago aprobado en Mercado Pago.',
    code: 'CONFIRMAR_DISABLED_USE_MP_WEBHOOK',
  });
});

mountReservaCheckinQaRoutes(app,{store:createQaReservaCheckinStore({pool:pgPool,runtime}),getAuthenticatedUser});

mountReservaQrRoutes(app, {
  pgPool,
  supabaseAdmin,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
});

// GET reservas — JWT; super_admin todas, admin_club su sede, jugador solo las propias
const qaAgendaRead=createQaAgendaRead({pool:pgPool,runtime,env:process.env,fetchUserRoleRowForAuthUser});

app.get('/api/reservas', async (req, res) => {
  try {
    const user = await requireAuthenticatedUser(req, res, getAuthenticatedUser);
    if (!user) return;

    const role = await resolveAuthRoleForUser(user, {
      fetchUserRoleRowForAuthUser,
      legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
    });

    const ownerFilters = buildUserEmailOrIdFilters(user, { userIdFields: ['user_id'] });
    const ownerFilter = ownerFilters.length > 0 ? ownerFilters.join(',') : null;
    const scope = await resolveReservasListScope(role, ownerFilter, supabaseAdmin);

    if (scope.kind === 'forbidden') {
      return res.status(403).json({ error: 'No tenés permiso para consultar reservas' });
    }

    const isAdmin = scope.kind === 'all' || scope.kind === 'sede';
    const selectCols = reservaSelectWithBalon(isAdmin ? RESERVA_ADMIN_SELECT : RESERVA_OWNER_SELECT,parseIncluirBalon(req.query.incluir_balon));

    let query = supabaseAdmin
      .from('reservas')
      .select(selectCols)
      .order('created_at', { ascending: false });

    query = applyReservasListScopeToQuery(query, scope);

    const { data, error } = await query;
    if (error) throw reservaBalonSchemaError(error)||error;
    const rows=(data||[]).map(row=>mapReservaListDto(row,{isAdmin}));
    res.json(isAdmin&&req.query.incluir_agenda==='1'&&qaAgendaRead?await qaAgendaRead.enrich(rows):rows);
  } catch (err) {
    sendHttpError(res, err);
  }
});

// Capability endpoint: never resolves or deletes reservations from client-provided slot fields.
app.post('/api/reservas/liberar-slot-pendiente', reservasWriteRateLimit, async (req, res) => {
  try {
    if (!pgPool) return res.status(503).json({ error: 'Base de datos no disponible' });
    const claims = verifyReservaReleaseToken(req.body?.release_token, {
      secret: RESERVA_RELEASE_TOKEN_SECRET,
    });
    const { rows } = await pgPool.query(
      `SELECT id, sede, fecha::text AS fecha, hora::text AS hora, cancha::text AS cancha, estado
         FROM reservas WHERE id = $1 LIMIT 1`,
      [claims.reservationId],
    );
    const reserva = rows[0];
    if (!reserva) return res.json({ ok: true, deleted: 0 });
    assertReservaMatchesReleaseToken(reserva, claims);

    // Slot and pending state are atomic preconditions on the exact signed id. They
    // close the SELECT/DELETE race without turning the slot into a lookup key.
    const deleted = await pgPool.query(
      `DELETE FROM reservas
        WHERE id = $1 AND sede = $2 AND fecha::text = $3 AND hora::text = $4
          AND cancha::text = $5 AND estado = ANY($6::text[])
        RETURNING id`,
      [
        claims.reservationId,
        reserva.sede,
        reserva.fecha,
        reserva.hora,
        reserva.cancha,
        [...RESERVA_RELEASE_PENDING_STATES],
      ],
    );
    return res.json({ ok: true, deleted: deleted.rowCount });
  } catch (err) {
    const status = Number.isFinite(Number(err?.status)) ? Number(err.status) : 500;
    return res.status(status).json({
      error: err?.message || 'No se pudo liberar la reserva',
      ...(err?.code ? { code: err.code } : {}),
    });
  }
});

// GET /api/reservas/mis-reservas — authenticated user's reservations (JWT required)
app.get('/api/reservas/mis-reservas', async (req, res) => {
  try {
    const { user, status, error: authError } = await getAuthenticatedUser(req);
    if (!user) {
      return res.status(status).json({ error: authError });
    }

    const filters = buildUserEmailOrIdFilters(user, {
      userIdFields: ['user_id'],
    });

    const { data, error } = await supabaseAdmin
      .from('reservas')
      .select(reservaSelectWithBalon(RESERVA_OWNER_SELECT,parseIncluirBalon(req.query.incluir_balon)))
      .or(filters.join(','))
      .order('fecha', { ascending: false })
      .order('hora', { ascending: false });

    if (error) throw reservaBalonSchemaError(error)||error;

    res.json((data || []).map(mapMisReservaRow));
  } catch (err) {
    console.error('❌ Error GET /api/reservas/mis-reservas:', err.message);
    sendHttpError(res, err);
  }
});

// GET ingresos — JWT admin (super_admin global, admin_club su sede)
app.get('/api/ingresos', async (req, res) => {
  try {
    const auth = await requireAdminUser(req, res, {
      getAuthenticatedUser,
      fetchUserRoleRowForAuthUser,
      legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
    });
    if (!auth) return;

    const scope = await resolveIngresosListScope(auth.role, supabaseAdmin);
    if (scope.kind === 'forbidden') {
      return res.status(403).json({ error: 'No tenés permiso para esta operación' });
    }

    let query = supabaseAdmin
      .from('reservas')
      .select('precio')
      .eq('estado', 'confirmada');

    query = applyReservasListScopeToQuery(query, scope);

    const { data, error } = await query;

    if (error) throw error;

    const total = (data ?? []).reduce((sum, r) => sum + (r.precio || 0), 0);
    res.json({ total, reservas: data?.length ?? 0 });
  } catch (err) {
    sendHttpError(res, err);
  }
});

// PUT reserva — JWT; jugador solo nombre; admin dentro de su alcance
app.put('/api/reservas/:id', reservasWriteRateLimit, async (req, res) => {
  try {
    const user = await requireAuthenticatedUser(req, res, getAuthenticatedUser);
    if (!user) return;

    const { id } = req.params;
    const { data: reserva, error: fetchErr } = await supabaseAdmin
      .from('reservas')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (fetchErr) throw fetchErr;

    const authz = await authorizeReservaWrite(user, reserva, {
      fetchUserRoleRowForAuthUser,
      legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
      supabaseAdmin,
      pgPool,
    });
    if (!authz.ok) {
      return res.status(authz.status).json({ error: authz.error });
    }
    const { access, rol } = authz;
    const includeBall=parseIncluirBalon(req.query.incluir_balon);

    const updates = access === 'admin'
      ? buildAdminReservaPutUpdates(req.body, {
        normalizeReservaCancha,
        // Solo super_admin puede reasignar la sede de una reserva;
        // un admin_club no puede "mover" recursos hacia otra sede.
        allowSedeReassign: rol === 'super_admin',
      })
      : buildNormalUserReservaPutUpdates(req.body);

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ error: 'No hay campos para actualizar' });
    }

    const { data, error } = await supabaseAdmin
      .from('reservas')
      .update(updates)
      .eq('id', id)
      .select(reservaSelectWithBalon(access === 'admin' ? RESERVA_ADMIN_SELECT : RESERVA_OWNER_SELECT,includeBall||Object.hasOwn(updates,'balon')));

    if (error) throw reservaBalonSchemaError(error)||error;

    if (
      access === 'admin'
      && updates.estado != null
      && isReservaNoShow({ estado: updates.estado })
      && !isReservaNoShow(reserva)
    ) {
      const updatedReserva = data?.[0] ?? { ...reserva, ...updates };
      try {
        const padcoinsNoShow = await penalizarPadcoinsPorNoShow(supabaseAdmin, id, {
          reserva: updatedReserva,
        });
        if (padcoinsNoShow?.penalizado) {
          console.log(
            `✓ PadCoins no_show reserva ${id} — -${padcoinsNoShow.padcoins} PC`,
          );
        }
      } catch (penErr) {
        console.warn(`⚠️ PadCoins no_show reserva ${id}:`, penErr.message);
      }
    }

    const mapped = (data || []).map((row) => mapReservaDetailDto(row, { isAdmin: access === 'admin' }));
    res.json(mapped);
  } catch (err) {
    const classBookingError = classBookingGuardRejection(err);
    if (classBookingError) return res.status(409).json({ error: classBookingError.error, code: classBookingError.code });
    const st = err.status || 500;
    if (st >= 400 && st < 500) {
      return res.status(st).json({ error: sanitizeClientErrorMessage(err, st) });
    }
    sendHttpError(res, err);
  }
});

// DELETE reserva — JWT; jugador usa cancelar-reserva; admin cancela sin borrar
app.delete('/api/reservas/:id', reservasWriteRateLimit, async (req, res) => {
  try {
    const user = await requireAuthenticatedUser(req, res, getAuthenticatedUser);
    if (!user) return;

    const { id } = req.params;
    const { data: reserva, error: fetchErr } = await supabaseAdmin
      .from('reservas')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (fetchErr) throw fetchErr;

    const authz = await authorizeReservaWrite(user, reserva, {
      fetchUserRoleRowForAuthUser,
      legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
      supabaseAdmin,
      pgPool,
    });
    if (!authz.ok) {
      return res.status(authz.status).json({ error: authz.error });
    }

    if (authz.access === 'owner') {
      return res.status(405).json({
        error: 'Use POST /api/cancelar-reserva para cancelar tu reserva',
        use: '/api/cancelar-reserva',
      });
    }

    if (reserva.estado === 'cancelada') {
      return res.status(409).json({ error: 'La reserva ya está cancelada' });
    }

    const { error } = await supabaseAdmin
      .from('reservas')
      .update({ estado: 'cancelada' })
      .eq('id', id);

    if (error) throw error;
    res.json({ mensaje: 'Reserva cancelada' });
  } catch (err) {
    const classBookingError = classBookingGuardRejection(err);
    if (classBookingError) return res.status(409).json({ error: classBookingError.error, code: classBookingError.code });
    const st = err.status || 500;
    if (st >= 400 && st < 500) {
      return res.status(st).json({ error: sanitizeClientErrorMessage(err, st) });
    }
    sendHttpError(res, err);
  }
});

// Health check
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    ...(process.env.RENDER_GIT_COMMIT
      ? { release: process.env.RENDER_GIT_COMMIT.slice(0, 7) }
      : {}),
    ...(runtime.staging ? { qaWhatsappManualSend: Boolean(whatsappQaCrmManualSenderFactory) } : {}),
  });
});

// ===== GENERADORES DE PARTIDOS =====

function generarRoundRobin(equipos, torneoId, sedeId) {
  const partidos = [];
  for (let i = 0; i < equipos.length; i++) {
    for (let j = i + 1; j < equipos.length; j++) {
      partidos.push({
        torneo_id: parseInt(torneoId),
        equipo_a_id: equipos[i].id,
        equipo_b_id: equipos[j].id,
        sede_id: sedeId || null,
        estado: 'pendiente',
        ronda: 1,
      });
    }
  }
  return partidos;
}

function generarGruposKnockout(equipos, torneoId, sedeId) {
  // Aim for ~4 teams per group, minimum 2 groups
  const numGrupos = Math.max(2, Math.round(equipos.length / 4));
  const grupos = Array.from({ length: numGrupos }, () => []);

  // Snake-draft distribution across groups
  equipos.forEach((eq, idx) => {
    grupos[idx % numGrupos].push(eq);
  });

  const letras = 'ABCDEFGH';
  const partidos = [];

  grupos.forEach((grupo, gIdx) => {
    const letra = letras[gIdx] || `G${gIdx + 1}`;
    for (let i = 0; i < grupo.length; i++) {
      for (let j = i + 1; j < grupo.length; j++) {
        partidos.push({
          torneo_id: parseInt(torneoId),
          equipo_a_id: grupo[i].id,
          equipo_b_id: grupo[j].id,
          sede_id: sedeId || null,
          estado: 'pendiente',
          ronda: 1,
          grupo: letra,
        });
      }
    }
  });

  return partidos;
}

// ===== TORNEOS (legacy admin writes — JWT + rol sede) =====
const LEGACY_TORNEO_ADMIN_DEPS = {
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
};

function parseTorneoRouteId(raw) {
  const n = parseInt(String(raw ?? '').trim(), 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Existencia + sede_id reales del torneo, siempre desde la base (nunca del cliente). */
async function fetchTorneoScopeById(torneoId) {
  const id = parseTorneoRouteId(torneoId);
  if (id == null) return resolveTorneoRowScope(null);
  const { data, error } = await supabaseAdmin
    .from('torneos')
    .select('id, sede_id')
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  return resolveTorneoRowScope(data);
}

function sendTorneoAdminForbidden(res, auth, reason) {
  if (auth.role.rol === 'admin_club' && reason === TORNEO_ADMIN_ACCESS_REASON.SEDE_NO_COINCIDE) {
    res.status(403).json({ error: 'No tenés permiso para operar torneos de otra sede' });
    return;
  }
  res.status(403).json({ error: 'No tenés permiso para esta operación' });
}

async function requireTorneoAdminForSede(req, res, torneoSedeId) {
  const auth = await requireAdminUser(req, res, LEGACY_TORNEO_ADMIN_DEPS);
  if (!auth) return null;

  const { allowed, reason } = resolveTorneoAdminAccess(auth, torneoSedeId);
  if (allowed) return auth;

  sendTorneoAdminForbidden(res, auth, reason);
  return null;
}

/**
 * Gate para rutas admin sobre un torneo puntual:
 * 1) JWT + rol admin (401/403);
 * 2) torneo inexistente → 404;
 * 3) scope contra la sede persistida del torneo (403).
 */
async function requireTorneoAdminByTorneoId(req, res, torneoId) {
  const auth = await requireAdminUser(req, res, LEGACY_TORNEO_ADMIN_DEPS);
  if (!auth) return null;

  const { exists, sedeId } = await fetchTorneoScopeById(torneoId);
  if (!exists) {
    res.status(404).json({ error: 'Torneo no encontrado' });
    return null;
  }

  const { allowed, reason } = resolveTorneoAdminAccess(auth, sedeId);
  if (allowed) return auth;

  sendTorneoAdminForbidden(res, auth, reason);
  return null;
}

mountNationsCupRoutes(app, { db: supabaseAdmin, getAuthenticatedUser, getRole: user => resolveAuthRoleForUser(user, LEGACY_TORNEO_ADMIN_DEPS) });
mountNationsCountryRankingRoutes(app, { db: supabaseAdmin });
mountQaManualTeamsRoutes(app, { db: supabaseAdmin, getAuthenticatedUser });
mountTournamentParticipantsRoutes(app, { db: supabaseAdmin, getAuthenticatedUser, qaFipaManualPreparation:createQaFipaManualPreparation({pool:pgPool,runtime}), qaRegistrationWindowService });
registerNationsActivationRoutes(app, { pool: pgPool, authUserFromBearer, selectorSourceDep: loadOfficialFipaSource, fichaReadinessDep: user => readNationsFichaReadiness({ supabaseAdmin, user }), enrollmentReadinessDep: user => readNationsEnrollmentReadiness({ supabaseAdmin, user }) });
mountTournamentPlanningRoutes(app, {db:supabaseAdmin, requireTorneoAdmin:requireTorneoAdminByTorneoId});
mountTournamentEditRevision(app,{db:supabaseAdmin,authorize:requireTorneoAdminByTorneoId,canAccess:(auth,sedeId)=>resolveTorneoAdminAccess(auth,sedeId).allowed});
mountNationalTeamRoutes(app, { db: supabaseAdmin, getAuthenticatedUser, getRole: user => resolveAuthRoleForUser(user, LEGACY_TORNEO_ADMIN_DEPS) });
mountTorneosFinalizadosRoutes(app, { pgPool });
// Notificaciones web push del CRM: solo se crean si hay claves VAPID y pool SQL.
// Se instancian una única vez, antes del cableado de rutas de release, para que
// el dispatch del panel admin pueda incluir dispositivos web sin crear un segundo
// transporte. QA sin transporte sigue devolviendo null y no crea VAPID.
const vapidPublic = String(process.env.VAPID_PUBLIC_KEY || '').trim();
const vapidPrivate = String(process.env.VAPID_PRIVATE_KEY || '').trim();
const webPushService = crmWebPushServiceForRuntime({
  runtime, vapidPublic, vapidPrivate, pgPool,
  subject: process.env.VAPID_SUBJECT || 'mailto:soporte@padbol.com',
});
const releaseServices = mountReleaseRoutes(app, { supabaseAdmin, getAuthenticatedUser, pgPool,
  serviceRoleConfigured: Boolean(SUPABASE_SERVICE_ROLE_KEY), runtime, cron, whatsappQaSandboxServiceFactory, crmFunnel, qaRelay, crmService, whatsappMenuAtomicStore, whatsappContextRelay, webPushService });

// Se monta siempre: sin claves la configuracion responde "enabled: false" y el
// navegador muestra la instruccion, en lugar de dar 404.
mountWebPushRoutes(app, { authUserFromBearer, webPush: webPushService, publicKey: vapidPublic || null });
leadNotifications = createLeadNotificationService({ db: supabaseAdmin, webPush: webPushService, runtime });
// Agenda programada: montaje con compuerta NUEVA, apagada por defecto. No arranca nada sin flag.
let agendaBootstrap = null;
if (String(process.env[AGENDA_FLAG] || '').toLowerCase() === 'true'
    && String(process.env.P9_AGENDA_DEPLOY_ENABLED || '').toLowerCase() === 'true'
    && pgPool && webPushService) {
  agendaBootstrap = createAgendaBootstrap({
    env: process.env,
    createNotifier: () => createAgendaReminderNotifier({ pool: pgPool, webPush: webPushService }),
  });
  agendaBootstrap.start();
}
registerCrmLeadNotificationRoutes(app, { authUserFromBearer, notifications: leadNotifications });

function clasesCanchasConNumeroReserva(rows) {
  const list = Array.isArray(rows) ? [...rows] : [];
  list.sort((a, b) => Number(a.id) - Number(b.id));
  return list.map((cancha, index) => {
    const orden = Number(cancha?.orden);
    return { ...cancha, numero_reserva: Number.isFinite(orden) && orden > 0 ? orden : index + 1 };
  });
}

async function clasesAssertUsuarioPuedeAdministrarSede(req, sedeId) {
  const scope = await releaseServices.adminListScopeFromRequest(req);
  if (!scope) throw Object.assign(new Error('No autorizado'), { status: 401 });
  if (scope.superA) return scope;
  const allowed = await releaseServices.sedesPermitidasPorScope(scope);
  if (!(allowed?.sedes || []).some((sede) => Number(sede.id) === Number(sedeId))) {
    throw Object.assign(new Error('No tienes permiso para esta sede'), { status: 403 });
  }
  return scope;
}

async function clasesAssertSuperAdminReq(req) {
  const scope = await releaseServices.adminListScopeFromRequest(req);
  if (!scope?.superA) throw Object.assign(new Error('No autorizado'), { status: scope ? 403 : 401 });
  return { ...scope, user: scope.user || { id: scope.authUserId, email: scope.email } };
}

const clasesAssertReservaSinSolape = createClasesAssertReservaSinSolape(supabaseAdmin);

app.use('/api/clases', createClasesRouter({ supabaseAdmin, getAuthenticatedUser }));
registerModuloClasesRoutes(app, {
  supabase: supabaseAdmin,
  supabaseAdmin,
  authUserFromBearer,
  adminListScopeFromRequest: releaseServices.adminListScopeFromRequest,
  assertUsuarioPuedeAdministrarSede: clasesAssertUsuarioPuedeAdministrarSede,
  assertSuperAdminReq: clasesAssertSuperAdminReq,
  canchasConNumeroReserva: clasesCanchasConNumeroReserva,
  assertReservaSinSolapeBackend: clasesAssertReservaSinSolape,
});

const qaFipaGate=createQaFipaGate({pool:pgPool,runtime});
mountOwnedTournamentCatalog(app,{db:supabaseAdmin,authorize:requireTorneoAdminForSede,pool:pgPool});
mountTorneoPlantillasRoutes(app,{supabaseAdmin,pgPool,runtime,getAuthenticatedUser,fetchUserRoleRowForAuthUser,legacySuperAdminEmails:LEGACY_SUPER_ADMIN_EMAILS_API});

app.post('/api/torneos', async (req, res) => {
  try {
    const { sede_id } = req.body;
    const targetSedeId = req.body.es_multisede === true ? null : (sede_id != null && sede_id !== '' ? Number(sede_id) : null);
    const auth = await requireTorneoAdminForSede(req, res, targetSedeId);
    if (!auth) return;

    const payload = buildCrearTorneoPayload(req.body, auth.user.id);
    if (!payload.continente_sede) return res.status(400).json({error:'Selecciona el continente de la sede.',code:'TOURNAMENT_CONTINENT_REQUIRED'});
    // Test status comes from the authorized persisted venue, never a client flag.
    if (targetSedeId != null) {
      const venue = await supabaseAdmin.from('sedes').select('id,es_prueba').eq('id',targetSedeId).maybeSingle();
      if (venue.error) throw venue.error;
      if (!venue.data) return res.status(404).json({error:'Sede no encontrada'});
      payload.es_prueba = venue.data.es_prueba === true;
    }
    if(req.body.calendario_qa!==undefined){
      if(!qaTournamentCalendarStore)return res.status(403).json({code:'QA_CALENDAR_UNAVAILABLE',error:'Calendario disponible sólo en QA.'});
      const row=await qaTournamentCalendarStore.create({payload,calendar:req.body.calendario_qa,actorId:auth.user.id,idempotencyKey:req.get('Idempotency-Key'),rawBody:req.body,actorName:boundedPublicName(auth.user)});
      return res.json([row]);
    }
    // The JWT/role/sede guard above authorizes this write; the anon client has no user JWT.
    const { data, error } = await supabaseAdmin
      .from('torneos')
      .insert([payload])
      .select();

    if (error) throw error;
    res.json(data);
  } catch (err) {
    sendHttpError(res, err);
  }
});

app.get('/api/torneos', async (req, res) => {
  try {
    // Audience lookup and the base list are independent. Resolve them
    // concurrently, then finish BOTH before filtering, enrichment or respond.
    const [baseResult, audience] = await Promise.all([
      supabaseAdmin
        .from('torneos')
        .select(`${TORNEO_PUBLIC_SELECT},es_prueba`)
        .order('created_at', { ascending: false }),
      qaCatalogAudience(req),
    ]);
    const { data, error } = baseResult;
    if (error) throw error;
    const visible=(data || [])
      .filter(row => canReadQaCatalogRow(row, audience))
      .filter(row => canReadPublicTournamentCatalogRow(row, audience))
      .map(mapTorneoPublicRow);
    const presented=await decoratePlayerTournamentPresentation(visible,{pool:pgPool,runtime});
    const summaries=await decorateTournamentCardSummaries(presented,{pool:pgPool});
    const decorated=qaRegistrationWindowService?await qaRegistrationWindowService.decorate(summaries):summaries;
    res.json(decorated);
  } catch (err) {
    sendHttpError(res, err);
  }
});

// GET /api/torneos/mis-inscripciones — authenticated user's tournament enrollments (JWT required)
app.get('/api/torneos/mis-inscripciones', async (req, res) => {
  try {
    const { user, status, error: authError } = await getAuthenticatedUser(req);
    if (!user) {
      return res.status(status).json({ error: authError });
    }

    const filters = buildUserEmailOrIdFilters(user, {
      userIdFields: ['user_id'],
    });

    const { data, error } = await supabaseAdmin
      .from('jugadores_torneo')
      .select(`
        torneo_id,
        created_at,
        torneos (
          id,
          nombre,
          sede_id,
          es_prueba,
          fecha_inicio,
          fecha_fin,
          tipo_torneo,
          categoria,
          nivel_torneo,
          estado,
          sedes ( nombre )
        )
      `)
      .or(filters.join(','))
      .order('created_at', { ascending: false });

    if (error) throw error;

    const audience=await qaCatalogAudience(req);
    const legacy=(data||[]).filter(row=>row.torneos&&canReadQaCatalogRow(row.torneos,audience)).map(mapMisInscripcionRow);
    const ownIds=await readOwnTournamentCatalogIds(pgPool,user);
    let ownRows=[];
    if(ownIds.length){
      const owned=await supabaseAdmin.from('torneos').select(`${TORNEO_PUBLIC_SELECT},es_prueba`).in('id',ownIds);
      if(owned.error)throw owned.error;
      ownRows=(owned.data||[]).filter(row=>canReadQaCatalogRow(row,audience)).map(mapTorneoPublicRow);
    }
    const combined=new Map(legacy.map(row=>[Number(row.id),row]));
    for(const row of ownRows)combined.set(Number(row.id),row);
    const summaries=await decorateTournamentCardSummaries([...combined.values()],{pool:pgPool});
    res.json(qaRegistrationWindowService?await qaRegistrationWindowService.decorate(summaries):summaries);
  } catch (err) {
    console.error('❌ Error GET /api/torneos/mis-inscripciones:', err.message);
    sendHttpError(res, err);
  }
});

app.get('/api/torneos/:id', async (req, res) => {
  try {
    const { id } = req.params;

    const { data, error } = await supabaseAdmin
      .from('torneos')
      .select(`${TORNEO_PUBLIC_SELECT},es_prueba`)
      .eq('id', id)
      .single();

    if (error) throw error;
    if (!canReadQaCatalogRow(data, await qaCatalogAudience(req))) return res.status(404).json({error:'Torneo no encontrado'});
    const visible=mapTorneoPublicRow(data);
    const presented=await decoratePlayerTournamentPresentation([visible],{pool:pgPool,runtime});
    const summarized=await decorateTournamentCardSummaries(presented,{pool:pgPool});
    res.json(qaRegistrationWindowService?(await qaRegistrationWindowService.decorate(summarized))[0]:summarized[0]);
  } catch (err) {
    sendHttpError(res, err);
  }
});

app.get('/api/torneos/:torneoId/permisos', async (req, res) => {
  try {
    const result = await handleGetTorneoPermisos(req, {
      supabaseAdmin,
      getAuthenticatedUser,
      resolveAuthRoleForUser,
      resolveAuthRoleOptions: {
        fetchUserRoleRowForAuthUser,
        legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
      },
    });

    res.status(result.statusCode).json(result.body);
  } catch (err) {
    console.error('❌ Error GET /api/torneos/:torneoId/permisos:', err.message);
    sendHttpError(res, err);
  }
});

// POST /api/torneos/confirmar-inscripcion — sólo inscripciones gratuitas, con guardas de servidor.
// La decisión se toma y persiste dentro de una única transacción con lock de torneo
// (ver confirmarInscripcionGratuitaAtomica): no hay ventana count -> update.
mountFreeEnrollmentRoute(app, { getAuthenticatedUser, pool: pgPool, logError: err => console.error('❌ Error POST /api/torneos/confirmar-inscripcion:', err?.message || err) });

app.put('/api/torneos/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const auth = await requireTorneoAdminByTorneoId(req, res, id);
    if (!auth) return;

    const { nombre, nivel_torneo, tipo_torneo, estado, fecha_inicio, fecha_fin, cupos_maximos } = req.body;
    const capacity = cupos_maximos === undefined ? undefined : cupos_maximos === '' || cupos_maximos == null ? null : Number(cupos_maximos);
    if (capacity != null && (!Number.isSafeInteger(capacity) || capacity < 2)) {
      return res.status(400).json({ error: 'La capacidad debe ser un número entero de al menos dos parejas.' });
    }

    const { patch, torneo: current } = await prepareTournamentUpdate(supabaseAdmin, id, {
      nombre, nivel_torneo, tipo_torneo, estado, fecha_inicio, fecha_fin, cupos_maximos: capacity,
    });
    assertTournamentRevision(current, req.body);
    const currentAccess=resolveTorneoAdminAccess(auth,current.sede_id);
    if(!currentAccess.allowed){sendTorneoAdminForbidden(res,auth,currentAccess.reason);return;}
    let qaOpened;
    try {
      if(qaRegistrationWindowService&&['abierto','inscripcion','inscripcion_abierta'].includes(String(patch.estado||'').trim().toLowerCase()))await qaRegistrationWindowService.assertManualOpen(Number(id));
      qaOpened=await qaFipaGate.maybeOpen(current,patch);
    }
    catch(error){const windowError=registrationWindowHttpError(error);if(windowError)return res.status(409).json(windowError);if(error?.code==='FIPA_APPROVAL_REQUIRED')return res.status(409).json({error:error.message,code:error.code,estado_autorizacion_fipa:error.estado_autorizacion_fipa});throw error;}
    if(qaOpened)return res.json([qaOpened]);
    if (patch.estado === 'en_curso' && !current.plan_nations && !['en_curso','activo'].includes(current.estado)) {
      const {data:equipos,error:teamError}=await supabaseAdmin.from('equipos').select('*').eq('torneo_id',Number(id)).order('id');
      if(teamError)throw teamError;
      const started=await startPlannedTournament(supabaseAdmin,{torneo:current,equipos,actorId:auth.user.id});
      return res.json([{...current,estado:started.estado}]);
    }
    // JWT, stored role and current persisted venue scope are verified for every format.
    let mutation = supabaseAdmin.from('torneos').update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', id).eq('estado', current.estado);
    mutation=current.sede_id==null?mutation.is('sede_id',null):mutation.eq('sede_id',current.sede_id);
    mutation = current.updated_at == null ? mutation.is('updated_at', null) : mutation.eq('updated_at', current.updated_at);
    const { data, error } = await mutation.select();
    if (!error && !data?.length) return res.status(409).json({ code: 'TORNEO_CHANGED_RETRY', error: 'El torneo cambió. Actualiza antes de volver a guardar.' });

    if (error?.message?.includes('TORNEO_STRUCTURE_FROZEN')) return res.status(409).json({error:'El formato y la capacidad no se pueden cambiar porque el torneo ya tiene fixture o resultados.'});
    const windowError=registrationWindowHttpError(error);if(windowError)return res.status(409).json(windowError);
    if (error) throw error;
    res.json(data);
  } catch (err) {
    sendHttpError(res, err);
  }
});

app.delete('/api/torneos/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const auth = await requireTorneoAdminByTorneoId(req, res, id);
    if (!auth) return;

    const event=await supabaseAdmin.from('torneos').select('id,sede_id,plan_nations,updated_at').eq('id',id).maybeSingle();if(event.error)throw event.error;
    if(!event.data)return res.status(404).json({error:'Torneo no encontrado'});
    const currentAccess=resolveTorneoAdminAccess(auth,event.data.sede_id);
    if(!currentAccess.allowed){sendTorneoAdminForbidden(res,auth,currentAccess.reason);return;}
    if(rejectConfiguredNationsDeletion(res,event.data))return;
    let deletion=supabaseAdmin.from('torneos').delete().eq('id',id).is('plan_nations',null);
    deletion=event.data.updated_at==null?deletion.is('updated_at',null):deletion.eq('updated_at',event.data.updated_at);
    deletion=event.data.sede_id==null?deletion.is('sede_id',null):deletion.eq('sede_id',event.data.sede_id);
    const {data,error}=await deletion.select('id');
    if(error)throw error;
    if(!data?.length)return res.status(409).json({code:'TORNEO_CHANGED_RETRY',error:'El torneo cambió o ya no está disponible. Actualiza antes de volver a eliminar.'});
    if(data.length!==1||Number(data[0].id)!==Number(id))throw Object.assign(new Error('No se pudo confirmar la eliminación del torneo.'),{status:503});
    res.json({mensaje:'Torneo eliminado',id:Number(data[0].id)});
  } catch (err) {
    sendHttpError(res, err);
  }
});

// Compatibility handler for legacy group formats; normal knockout/round-robin are intercepted by the planner.
// POST /api/torneos/:id/generar-partidos
// Reads all equipos for the torneo, generates matches based on tipo_torneo,
// saves them to partidos, and sets the torneo estado to 'en_curso'.
// Requires 'ronda' (int, nullable) and 'grupo' (text, nullable) columns on partidos table.
app.post('/api/torneos/:id/generar-partidos', async (req, res) => {
  try {
    const { id } = req.params;
    const auth = await requireTorneoAdminByTorneoId(req, res, id);
    if (!auth) return;

    const { data: torneo, error: errTorneo } = await supabaseAdmin
      .from('torneos')
      .select('*')
      .eq('id', id)
      .single();
    if (errTorneo) throw errTorneo;

    const { data: equiposRaw, error: errEquipos } = await supabaseAdmin
      .from('equipos')
      .select('*')
      .eq('torneo_id', parseInt(id))
      .order('created_at', { ascending: true });
    if (errEquipos) throw errEquipos;
    const equipos = (equiposRaw || []).filter((equipo) => !equipo.cancelado_at);

    if (!equipos || equipos.length < 2) {
      return res.status(400).json({ error: 'Se necesitan al menos 2 equipos para generar partidos' });
    }

    const { count: existingPartidosCount, error: errExistingPartidos } = await supabaseAdmin
      .from('partidos')
      .select('id', { count: 'exact', head: true })
      .eq('torneo_id', parseInt(id, 10));
    if (errExistingPartidos) throw errExistingPartidos;
    if (existingPartidosCount > 0) {
      return res.status(400).json({ error: 'El torneo ya tiene partidos generados' });
    }

    if (torneo.plan_nations) return res.status(409).json({code:'NATIONS_ATOMIC_DRAW_REQUIRED',error:'Usa el sorteo de Nations Cup para conservar las tres zonas y sus reglas.'});
    let partidosData;
    switch (torneo.tipo_torneo) {
      case 'round_robin':
        partidosData = generarRoundRobin(equipos, id, torneo.sede_id);
        break;
      case 'knockout':
        try {
          assertKnockoutBracketTeamCount(equipos.length);
        } catch (err) {
          if (err.status === 400) {
            return res.status(400).json({ error: err.message });
          }
          throw err;
        }
        partidosData = buildKnockoutBracketMatches({
          equipos,
          torneoId: id,
          sedeId: torneo.sede_id,
        });
        break;
      case 'grupos_knockout':
        partidosData = generarGruposKnockout(equipos, id, torneo.sede_id);
        break;
      default:
        partidosData = generarRoundRobin(equipos, id, torneo.sede_id);
    }

    if (torneo.es_prueba === true) {
      const { data, error } = await supabaseAdmin.rpc('guardar_fixture_qa', {
        p_torneo_id: Number(id), p_actor_id: auth.user.id,
        p_equipo_ids: equipos.map(equipo => Number(equipo.id)), p_partidos: partidosData,
      });
      if (error) return res.status(['40001','23505','55000'].includes(error.code) ? 409 : error.code==='42501' ? 403 : 503).json({error:'El listado de equipos o el estado cambió. Recarga antes de generar el fixture.',code:'QA_FIXTURE_UNCONFIRMED'});
      if (data?.ok !== true || Number(data.torneo_id)!==Number(id) || !Array.isArray(data.partidos) || data.total!==partidosData.length) return res.status(503).json({error:'No se confirmó el fixture QA.'});
      return res.json({partidos:data.partidos,total:data.total,formato:data.formato});
    }

    const { data: partidosInsertados, error: errPartidos } = await supabase
      .from('partidos')
      .insert(partidosData)
      .select();
    if (errPartidos) throw errPartidos;

    let partidos = partidosInsertados;
    if (torneo.tipo_torneo === 'knockout') {
      const linkUpdates = linkBracketMatches(partidosInsertados);
      for (const patch of linkUpdates) {
        const { id: partidoId, ...fields } = patch;
        const { error: errLink } = await supabase
          .from('partidos')
          .update(fields)
          .eq('id', partidoId);
        if (errLink) throw errLink;
      }
      partidos = mergeBracketLinks(partidosInsertados, linkUpdates);
    }

    await supabase.from('torneos').update({ estado: 'en_curso' }).eq('id', id);

    notifyTorneoSorteoPublicado(supabaseAdmin, parseInt(id, 10)).catch((err) =>
      console.warn('⚠️ Push sorteo torneo:', err.message),
    );

    console.log(`✅ ${partidos.length} partidos generados para torneo ${id} (${torneo.tipo_torneo})`);
    res.json({ partidos, total: partidos.length, formato: torneo.tipo_torneo });
  } catch (err) {
    console.error('❌ Error generar-partidos:', err.message);
    sendHttpError(res, err);
  }
});

// POST /api/torneos/:id/generar-scoreboards
// Bulk preparation is opt-in; default keeps the legacy Supabase path.
const SCOREBOARD_BULK_PREPARATION_ENABLED = String(process.env.NATIONS_BULK_PREPARATION_ENABLED || '').trim().toLowerCase() === 'true';
registerNationsScoreboardGenerationRoute(app, {
  pool: pgPool,
  supabaseAdmin,
  enabled: SCOREBOARD_BULK_PREPARATION_ENABLED,
  requireTorneoAdmin: requireTorneoAdminByTorneoId,
  generate: generarScoreboardsForTorneo,
  sendError: sendHttpError,
});

// POST /api/torneos/:id/generar-knockout-desde-grupos
// Para torneos grupos_knockout: al terminar la fase de grupos, genera la llave
// eliminatoria con los clasificados (siembra cruzada). No recalcula finalización.
app.post('/api/torneos/:id/generar-knockout-desde-grupos', async (req, res) => {
  try {
    const { id } = req.params;
    const auth = await requireTorneoAdminByTorneoId(req, res, id);
    if (!auth) return;

    const result = await generarKnockoutDesdeGrupos(supabaseAdmin, id);

    notifyTorneoSorteoPublicado(supabaseAdmin, parseInt(id, 10)).catch((err) =>
      console.warn('⚠️ Push sorteo torneo (grupos→knockout):', err.message),
    );

    console.log(`✅ Llave grupos→knockout torneo ${id}: ${result.total} partidos`);
    res.json(result);
  } catch (err) {
    const status = Number(err?.status ?? 500);
    if (status >= 500) {
      console.error('❌ Error generar-knockout-desde-grupos:', err.message);
    } else {
      console.warn(`⚠️ generar-knockout-desde-grupos ${req.params.id}: ${err.code ?? err.message}`);
    }
    sendHttpError(res, err);
  }
});

// ===== RANKINGS =====
function mapLegacyRankingPublicRow(entry) {
  return {
    nombre: entry.nombre ?? null,
    apellido: entry.apellido ?? '',
    pais: entry.pais ?? null,
    foto_url: entry.foto_url ?? null,
    nivel: entry.nivel ?? null,
    sede_id: entry.sede_id ?? null,
    equipo_nombre: entry.equipo_nombre ?? null,
    puntos_total: entry.puntos_total ?? 0,
    torneos_count: entry.torneos_count ?? 0,
  };
}

app.get('/api/jugadores/:userId/torneos-puntos',async(req,res)=>{try{const ap=await fetchNationsApprovalMap(supabaseAdmin,[]);const items=await loadPublishedNationalPoints(supabaseAdmin,{userId:req.params.userId,isRevealed:(t,now)=>isNationsPublicRevealed(t,now,ap.get(Number(t.id))===true)});res.json({ok:true,jugador_id:req.params.userId,items});}catch(error){sendHttpError(res,error);}});

async function assertNationsLegacyEventRead(req,torneoId,{roster=false}={}) {
 const event=await supabaseAdmin.from('torneos').select('id,sede_id,plan_nations,fecha_inicio,horas_revelar_equipos').eq('id',Number(torneoId)).maybeSingle();if(event.error)throw event.error;if(!event.data?.plan_nations)return;
 const audience=await resolveNationsReadAudience(req,{db:supabaseAdmin,getAuthenticatedUser,getRole:user=>resolveAuthRoleForUser(user,LEGACY_TORNEO_ADMIN_DEPS)},event.data);
 if(audience.admin||!roster&&audience.revealed)return {event:event.data,audience};
 throw Object.assign(new Error(roster?'Consulta los planteles mediante su acceso autorizado.':'El sorteo todavía no está publicado.'),{status:403,code:'NATIONS_PRIVATE_DATA'});
}

// GET /api/rankings?scope=local|nacional|internacional&sede_id=X&categoria=Y
app.get('/api/rankings', async (req, res) => {
  const { scope = 'internacional', sede_id, categoria } = req.query;

  try {
    const division = readRankingCompetitionDivision(req.query.tipo_competencia);
    // 1. Load finalizado torneos filtered by scope
    const SCOPE_NIVELES = {
      local:         ['club', 'club_oficial', 'club_no_oficial'],
      nacional:      ['nacional'],
      internacional: ['internacional', 'mundial'],
    };
    const nivelesPermitidos = SCOPE_NIVELES[scope] || SCOPE_NIVELES.internacional;

    let torneosQuery = supabaseAdmin
      .from('torneos')
      .select('id,sede_id,nivel_torneo,nombre,plan_nations,fecha_inicio,horas_revelar_equipos,es_prueba' + (division ? ',tipo_competencia,tipo_torneo_genero,genero_competencia,genero' : ''))
      .eq('estado', 'finalizado')
      .in('nivel_torneo', nivelesPermitidos);

    if (scope === 'local' && sede_id) {
      torneosQuery = torneosQuery.eq('sede_id', parseInt(sede_id));
    }

    const { data: torneos, error: errT } = await torneosQuery;
    if (errT) throw errT;
    if (!torneos?.length) return res.json([]);

    const categoryTorneos = torneos.filter(t => rankingTournamentMatchesDivision(t, division));
    const aprobaciones = await fetchNationsApprovalMap(supabaseAdmin, categoryTorneos.map(t=>t.id));
    const torneoIds = categoryTorneos.filter(t=>rankingTournamentEligible(t)&&isNationsPublicRevealed(t,Date.now(),aprobaciones.get(Number(t.id))===true)).map(t => t.id);
    if(!torneoIds.length)return res.json([]);

    // 2. Load tabla_puntos for those torneos
    const { data: puntos, error: errP } = await supabaseAdmin
      .from('tabla_puntos')
      .select('torneo_id, equipo_id, posicion, puntos')
      .in('torneo_id', torneoIds);
    if (errP) throw errP;
    if (!puntos?.length) return res.json([]);

    // 3. Load equipos
    const equipoIds = [...new Set(puntos.map(p => p.equipo_id))];
    const { data: equipos, error: errE } = await supabaseAdmin
      .from('equipos')
      .select('id, torneo_id, nombre, jugadores,modalidad_plantel,participantes_ranking')
      .in('id', equipoIds);
    if (errE) throw errE;

    const equipoMap = {};
    (await projectVerifiedTournamentRankingTeams(supabaseAdmin, equipos || [])).forEach(e => { equipoMap[e.id] = e; });

    // 4. Aggregate per player (keyed by email when available, else by name)
    const playerMap = {};

    puntos.forEach(p => {
      const equipo = equipoMap[p.equipo_id];
      if (!equipo) return;
      const jugadores = rankingPlayersForTeam(equipo);

      if (jugadores.length === 0 && !isNationalRoster(equipo) && !equipo.registry_ranking_verified) {
        // Fallback: team-level entry when no individual player data
        const key = `equipo:${equipo.id}`;
        if (!playerMap[key]) {
          playerMap[key] = { nombre: equipo.nombre, email: null, pais: null, foto_url: null, nivel: null, sede_id: null, equipo_nombre: equipo.nombre, puntos_total: 0, torneos_count: 0 };
        }
        playerMap[key].puntos_total += p.puntos;
        playerMap[key].torneos_count += 1;
      } else {
        jugadores.forEach(j => {
          const key = rankingPlayerKey(equipo,j);
          if (!key) return;
          if (!playerMap[key]) {
            playerMap[key] = { nombre: j.nombre || key, email: isNationalRoster(equipo)?null:(j.email || null), pais: j.pais??null, foto_url: null, nivel: null, sede_id: null, equipo_nombre: equipo.nombre, puntos_total: 0, torneos_count: 0 };
          }
          playerMap[key].puntos_total += p.puntos;
          playerMap[key].torneos_count += 1;
        });
      }
    });

    // 5. Enrich with jugadores_perfil where emails are known
    const emails = Object.values(playerMap).map(p => p.email).filter(Boolean);
    if (emails.length > 0) {
      const { data: perfiles } = await supabaseAdmin
        .from('jugadores_perfil')
        .select('email, nombre, apellido, pais, foto_url, sede_id, nivel')
        .in('email', emails);

      (perfiles || []).forEach(perfil => {
        const entry = playerMap[perfil.email] ?? Object.values(playerMap).find(p=>p.email===perfil.email);
        if (!entry) return;
        entry.foto_url = perfil.foto_url || null;
        entry.pais     = perfil.pais     || null;
        entry.nivel    = perfil.nivel    || null;
        entry.sede_id  = perfil.sede_id  || null;
        entry.nombre   = formatTournamentPlayerName(perfil) || entry.nombre;
        entry.apellido = perfil.apellido ?? '';
      });
    }

    // 6. Filter by categoria
    let result = Object.values(playerMap);
    if (categoria) result = result.filter(p => p.nivel === categoria);

    // 7. Sort by puntos_total desc, then torneos_count desc
    result.sort((a, b) => b.puntos_total - a.puntos_total || b.torneos_count - a.torneos_count);

    res.json(result.map(mapLegacyRankingPublicRow));
  } catch (err) {
    console.error('❌ Error GET /api/rankings:', err.message);
    sendHttpError(res, err);
  }
});

// ===== FINALIZAR TORNEO =====
// Required SQL migration:
// create table tabla_puntos (
//   id serial primary key,
//   torneo_id int references torneos(id) on delete cascade,
//   equipo_id int references equipos(id) on delete cascade,
//   posicion int not null,
//   puntos int not null,
//   created_at timestamp default now(),
//   unique(torneo_id, equipo_id)
// );

const BASE_PUNTOS = {
  club_no_oficial:  10,
  club_oficial:     30,
  nacional:        100,
  internacional:   300,
  mundial:        1000,
};

// Index 0 = 1st place, 1 = 2nd, ... 9 = 10th
const POSICION_MULT = [1.0, 0.6, 0.4, 0.25, 0.15, 0.10, 0.05, 0.05, 0.05, 0.05];

function calcPadcoinsPorPosicion(posicion) {
  const p = Number(posicion);
  if (!Number.isFinite(p) || p < 1) return 10;
  if (p === 1) return 100;
  if (p === 2) return 70;
  if (p === 3) return 50;
  if (p >= 4 && p <= 10) return 20;
  return 10;
}

mountTournamentFinalizationRoute(app, { supabase, supabaseAdmin, requireTorneoAdminByTorneoId, actualizarRango, sendHttpError });

app.get('/api/torneos/:id/tabla', async (req, res) => {
  try {
    const eventContext=await assertNationsLegacyEventRead(req,req.params.id,{roster:false});
    if(rejectLegacyNationsStandings(res,eventContext))return;
    const torneoId = parseInt(req.params.id, 10);
    if (!Number.isFinite(torneoId)) {
      return res.status(400).json({ ok: false, error: 'ID de torneo inválido' });
    }

    const scopeRaw = String(req.query.scope ?? 'all').trim().toLowerCase();
    if (!['all', 'general', 'grupos'].includes(scopeRaw)) {
      return res.status(400).json({ ok: false, error: 'scope inválido' });
    }

    const grupoFilter = req.query.grupo != null && String(req.query.grupo).trim() !== ''
      ? String(req.query.grupo).trim().toUpperCase()
      : null;

    const { data: torneo, error: errTorneo } = await supabaseAdmin
      .from('torneos')
      .select('id, tipo_torneo')
      .eq('id', torneoId)
      .single();

    if (errTorneo) {
      if (errTorneo.code === 'PGRST116') {
        return res.status(404).json({ ok: false, error: 'Torneo no encontrado' });
      }
      throw errTorneo;
    }

    const [{ data: equipos, error: errEq }, { data: partidos, error: errPart }] = await Promise.all([
      supabaseAdmin.from('equipos').select('id, nombre, cancelado_at').eq('torneo_id', torneoId),
      supabaseAdmin.from('partidos').select('*').eq('torneo_id', torneoId),
    ]);
    if (errEq) throw errEq;
    if (errPart) throw errPart;

    const clasificacion = buildClasificacion({
      equipos: equipos || [],
      partidos: partidos || [],
      tipoTorneo: torneo.tipo_torneo,
      scope: scopeRaw,
      grupo: grupoFilter,
    });

    const actualizadoAt = new Date().toISOString();
    const publicResponse = buildTablaLivePublicResponse({
      torneoId,
      tipoTorneo: torneo.tipo_torneo ?? null,
      clasificacion,
      actualizadoAt,
    });

    return res.json({
      ...publicResponse,
      scope: scopeRaw,
      calculated_at: actualizadoAt,
    });
  } catch (err) {
    console.error('❌ GET /api/torneos/:id/tabla:', err.message);
    sendHttpError(res, err);
  }
});

app.get('/api/torneos/:id/tabla-puntos', async (req, res) => {
  try {
    await assertNationsLegacyEventRead(req,req.params.id,{roster:false});
    const torneoId = Number(req.params.id);

    if (!Number.isFinite(torneoId)) {
      return res.status(400).json({ error: 'ID de torneo inválido' });
    }

    const { data, error } = await supabaseAdmin
      .from('tabla_puntos')
      .select('torneo_id, equipo_id, posicion, puntos')
      .eq('torneo_id', torneoId)
      .order('posicion', { ascending: true });

    if (error) throw error;

    const enriched = (data || []).map((row) => ({
      ...row,
      padcoins: calcPadcoinsPorPosicion(row.posicion),
      rankingPoints: Number(row.puntos) || 0,
    }));

    res.json(enriched);
  } catch (err) {
    console.error('❌ Error obteniendo tabla de puntos:', err.message);
    res.status(500).json({ error: 'Error obteniendo tabla de puntos' });
  }
});

// ===== JUGADORES =====
app.post('/api/jugadores', (req, res) => legacyWriteDisabled(res, 'POST /api/jugadores'));

app.get('/api/jugadores', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('jugadores')
      .select(JUGADOR_PUBLIC_SELECT)
      .eq('estado', 'activo')
      .order('created_at', { ascending: false });

    if (error) throw error;
    res.json((data || []).map(mapJugadorPublicRow));
  } catch (err) {
    sendHttpError(res, err);
  }
});

// GET perfil público: /api/jugador/perfil-publico/:userId (ver mountJugadorPerfilPublicoRoutes al final)

app.get('/api/jugadores/:id', async (req, res) => {
  try {
    const { id } = req.params;

    const { data, error } = await supabase
      .from('jugadores')
      .select(JUGADOR_PUBLIC_SELECT)
      .eq('id', id)
      .single();

    if (error) throw error;
    res.json(mapJugadorPublicRow(data));
  } catch (err) {
    sendHttpError(res, err);
  }
});

app.put('/api/jugadores/:id', (req, res) => legacyWriteDisabled(res, 'PUT /api/jugadores/:id'));

// ===== JUGADORES TORNEO =====
app.post('/api/torneos/:torneo_id/jugadores', async (req, res) => {
  try {
    const { user, status, error: authError } = await getAuthenticatedUser(req);
    if (!user) {
      return res.status(status ?? 401).json({ error: authError ?? 'No autorizado' });
    }

    const { torneo_id } = req.params;
    const { nombre, email, user_id, numero_camiseta, es_capitan, pais } = req.body;

    const bodyUserId = user_id != null && String(user_id).trim() !== ''
      ? String(user_id).trim()
      : null;
    const bodyEmail = email != null && String(email).trim() !== ''
      ? String(email).trim().toLowerCase()
      : null;
    const authEmail = String(user.email || '').trim().toLowerCase();

    if (bodyUserId && bodyUserId !== user.id) {
      return res.status(403).json({ error: 'No podés inscribir a otro usuario' });
    }
    if (bodyEmail && authEmail && bodyEmail !== authEmail) {
      return res.status(403).json({ error: 'No podés inscribir con otro email' });
    }

    const resolvedUserId = bodyUserId ?? user.id;
    const resolvedEmail = bodyEmail ?? authEmail ?? null;
    const resolvedNombre = nombre
      ?? user.user_metadata?.full_name
      ?? user.user_metadata?.name
      ?? resolvedEmail
      ?? 'Jugador';

    const { data, error } = await supabase
      .from('jugadores_torneo')
      .insert([{
        torneo_id: parseInt(torneo_id),
        nombre: resolvedNombre,
        email: resolvedEmail,
        user_id: resolvedUserId,
        numero_camiseta,
        es_capitan,
        pais: pais || null,
      }])
      .select();

    if (error) throw error;
    res.json(data);
  } catch (err) {
    sendHttpError(res, err);
  }
});

app.get('/api/torneos/:torneo_id/jugadores', async (req, res) => {
  try {
    await assertNationsLegacyEventRead(req,req.params.torneo_id,{roster:true});
    const { torneo_id } = req.params;

    const { data, error } = await supabaseAdmin
      .from('jugadores_torneo')
      .select(JUGADOR_TORNEO_PUBLIC_SELECT)
      .eq('torneo_id', parseInt(torneo_id));

    if (error) throw error;
    res.json((data || []).map(mapJugadorTorneoPublicRow));
  } catch (err) {
    sendHttpError(res, err);
  }
});

app.delete('/api/jugadores_torneo/:id', (req, res) => legacyWriteDisabled(res, 'DELETE /api/jugadores_torneo/:id'));

// ===== EQUIPOS =====
app.post('/api/torneos/:torneo_id/equipos', (req, res) => legacyWriteDisabled(res, 'POST /api/torneos/:torneo_id/equipos'));

app.get('/api/torneos/:torneo_id/equipos', async (req, res) => {
  try {
    const { torneo_id } = req.params;
    const tid = parseInt(torneo_id, 10);
    const eventRead = await supabaseAdmin.from('torneos').select('id,sede_id,plan_nations,fecha_inicio,horas_revelar_equipos,modalidad_plantel').eq('id',tid).maybeSingle();
    if(eventRead.error)throw eventRead.error;
    const audience=eventRead.data?.plan_nations?await resolveNationsReadAudience(req,{db:supabaseAdmin,getAuthenticatedUser,getRole:user=>resolveAuthRoleForUser(user,LEGACY_TORNEO_ADMIN_DEPS)},eventRead.data):null;
    const enrollmentAdmin=audience?audience.admin:mayReadTournamentEnrollment(await qaCatalogAudience(req),eventRead.data);
    if(audience&&!audience.admin&&!audience.captainIds.length&&!audience.revealed)return res.status(403).json({error:'El sorteo todavía no está publicado.',code:'NATIONS_REVEAL_PENDING'});
    // Fail-closed: un torneo de selecciones no expone planteles aunque plan_nations sea NULL.
    let gate=null;
    if(!audience){
      const flag=(await supabaseAdmin.from('nations_activation_events').select('roster_publication_approved').eq('torneo_id',tid).maybeSingle());
      const capRows=await supabaseAdmin.from('equipos').select('id').eq('torneo_id',tid).eq('creador_id',(await getAuthenticatedUser(req)).user?.id ?? null);
      var capitanIds=(capRows?.data??[]).map(r=>Number(r.id));
      gate=accesoPlantelesTorneo({torneo:eventRead.data,event:flag && !flag.error?flag.data:null,esAdmin:enrollmentAdmin,captainIds:capitanIds});
      if(!gate||!gate.allowed)return res.status(403).json({error:'El plantel todavía no está publicado.',code:'NATIONS_REVEAL_PENDING'});
    }

    const [
      { data: equipos, error: errE },
      { data: grupoPartidos },
      puntosResult,
    ] = await Promise.all([
      supabaseAdmin
        .from('equipos')
        .select(EQUIPO_TORNEO_PUBLIC_SELECT)
        .eq('torneo_id', tid)
        .order('puntos_totales', { ascending: false }),
      supabaseAdmin
        .from('partidos')
        .select('equipo_a_id, equipo_b_id, grupo')
        .eq('torneo_id', tid)
        .not('grupo', 'is', null),
      supabaseAdmin
        .from('tabla_puntos')
        .select('equipo_id, posicion')
        .eq('torneo_id', tid),
    ]);
    if (errE) throw errE;

    const puntosRows = puntosResult.error ? [] : (puntosResult.data || []);

    const grupoMap = {};
    (grupoPartidos || []).forEach((p) => {
      if (p.grupo) {
        if (p.equipo_a_id) grupoMap[p.equipo_a_id] = p.grupo;
        if (p.equipo_b_id) grupoMap[p.equipo_b_id] = p.grupo;
      }
    });

    const posicionMap = {};
    (puntosRows || []).forEach((row) => {
      if (row.equipo_id != null) posicionMap[row.equipo_id] = row.posicion;
    });

    const result = (equipos || []).map((eq) =>
      mapTournamentTeamReadRow(eq,{grupo:grupoMap[eq.id]||null,posicion:posicionMap[eq.id]??null,admin:enrollmentAdmin}),
    );
    res.json(decidirPayloadEquipos({result,audience,enrollmentAdmin,gate,capitanIds}));
  } catch (err) {
    sendHttpError(res, err);
  }
});

app.put('/api/equipos/:id', (req, res) => legacyWriteDisabled(res, 'PUT /api/equipos/:id'));

app.delete('/api/equipos/:id', (req, res) => legacyWriteDisabled(res, 'DELETE /api/equipos/:id'));

// ===== PARTIDOS ABIERTOS =====
const partidosRouter = createPartidosRouter({
  supabase,
  supabaseAdmin,
  getAuthenticatedUser,
  computePartidoDeadlineCancel,
  triggerPartidoCreatorPayment,
  pgPool,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
});
app.use('/api/partidos', partidosRouter);
/** Alias legacy (SedePublica fallback): misma respuesta que GET /api/partidos/abiertos */
app.get('/api/partidos-abiertos', (req, res, next) => {
  const qs = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
  req.url = `/abiertos${qs}`;
  return partidosRouter(req, res, next);
});
app.use('/api/partidos-abiertos', createPartidosAbiertosRouter({ supabaseAdmin, getAuthenticatedUser }));
app.use('/api/xp', createXpRouter({ supabaseAdmin, getAuthenticatedUser }));
app.use('/api/chivi', chiviRateLimit, createChiviRouter({ getAuthenticatedUser }));
app.use('/api/ai', aiRateLimit, createAiRouter({ getAuthenticatedUser, pgPool }));
app.use('/api/arena', createArenaRouter({ supabaseAdmin, getAuthenticatedUser }));
app.use('/api/rangos', createRangosRouter({ supabaseAdmin, getAuthenticatedUser }));
app.use('/api/padcoins', createPadcoinsRouter({ supabaseAdmin, getAuthenticatedUser }));
mountPadcoinsAdminRoutes(app, {
  supabaseAdmin,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
});
mountPadcoinsReportesRoutes(app, {
  supabaseAdmin,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
});
mountAdminTorneosResumenStatsRoutes(app, {
  supabaseAdmin,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
});
mountAdminHelpRoutes(app, { getAuthenticatedUser, fetchUserRoleRowForAuthUser: user => readAdminHelpRole(supabaseAdmin, user) });

mountSupportTicketsRoutes(app, {
  supabaseAdmin,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
});
mountRecorridosExternosRoutes(app, {
  supabaseAdmin,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
});
mountPadbolMatchSetupRoutes(app, {
  supabaseAdmin,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
});
mountMatchAttendanceAdminRoutes(app, {
  supabaseAdmin,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
});
app.use('/api/membresias', createMembresiasRouter({ supabaseAdmin, getAuthenticatedUser }));
mountMembresiasSedeRoutes(app, {
  supabaseAdmin,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
});
app.use('/api/equipos', createEquiposUsuarioRouter({ supabaseAdmin, getAuthenticatedUser }));
mountJugadorInvitacionesEquipoRoute(app, { supabaseAdmin, getAuthenticatedUser });

// ===== HUB (action card images — public GET /api/hub/imagenes) =====
app.use('/api/hub', createHubRouter({ supabaseAdmin }));
console.log('Hub router registered at /api/hub (GET /api/hub/imagenes)');
app.use('/api/admin/content/workspace', createContentWorkspaceRouter({supabaseAdmin,pgPool,getAuthenticatedUser,fetchUserRoleRowForAuthUser}));
app.use('/api/admin/content/library', createContentLibraryRouter({supabaseAdmin,pgPool,getAuthenticatedUser,fetchUserRoleRowForAuthUser,legacySuperAdminEmails:LEGACY_SUPER_ADMIN_EMAILS_API}));
app.use('/api/admin/content/designs', createContentDesignsRouter({pgPool,getAuthenticatedUser,fetchUserRoleRowForAuthUser}));
app.use('/api/admin/next-generation/cuentas', createNextGenerationLedgerRouter({pgPool,getAuthenticatedUser,fetchUserRoleRowForAuthUser,legacySuperAdminEmails:LEGACY_SUPER_ADMIN_EMAILS_API}));
app.use('/api/admin/content', createContentAdminRouter({
  supabaseAdmin,
  getAuthenticatedUser,
  fetchUserRoleRowForAuthUser,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
}));
app.use('/api/content', createContentPublicRouter({ supabaseAdmin }));

app.post('/api/notificaciones/zona-interes', async (req, res) => {
  try {
    const { user, status, error: authError } = await getAuthenticatedUser(req);
    if (!user) {
      return res.status(status ?? 401).json({ error: authError ?? 'No autorizado' });
    }

    const { deporte, lat, lng } = req.body ?? {};
    const parsedLat = Number(lat);
    const parsedLng = Number(lng);

    if (!deporte || !Number.isFinite(parsedLat) || !Number.isFinite(parsedLng)) {
      return res.status(400).json({ error: 'deporte, lat y lng son requeridos' });
    }

    const { error } = await supabaseAdmin
      .from('notificaciones_zona_interes')
      .insert({
        user_id: user.id,
        deporte: String(deporte).toLowerCase(),
        lat: parsedLat,
        lng: parsedLng,
        email: user.email ?? null,
      });

    if (error) throw error;
    res.json({ ok: true });
  } catch (err) {
    console.error('❌ Error POST /api/notificaciones/zona-interes:', err.message);
    sendHttpError(res, err);
  }
});

// ===== PARTIDOS (torneos — rutas legacy) =====
app.get('/api/torneos/:torneo_id/partidos', async (req, res) => {
  try {
    const { torneo_id } = req.params;
    const eventRead=await supabaseAdmin.from('torneos').select('id,sede_id,plan_nations,fecha_inicio,horas_revelar_equipos').eq('id',Number(torneo_id)).maybeSingle();
    if(eventRead.error)throw eventRead.error;
    const audience=eventRead.data?.plan_nations?await resolveNationsReadAudience(req,{db:supabaseAdmin,getAuthenticatedUser,getRole:user=>resolveAuthRoleForUser(user,LEGACY_TORNEO_ADMIN_DEPS)},eventRead.data):null;
    if(audience&&!audience.admin&&!audience.captainIds.length&&!audience.memberIds.length&&!audience.revealed)return res.status(403).json({error:'El sorteo todavía no está publicado.',code:'NATIONS_REVEAL_PENDING'});
    const { data, error } = await supabaseAdmin
      .from('partidos')
      .select(PARTIDO_TORNEO_PUBLIC_SELECT)
      .eq('torneo_id', parseInt(torneo_id, 10))
      .order('fecha_hora', { ascending: true });

    if (error) throw error;

    const partidos = (data || []).filter(m=>!audience||audience.admin||audience.revealed||[...audience.captainIds,...audience.memberIds].some(id=>[Number(m.equipo_a_id),Number(m.equipo_b_id)].includes(id)));
    if(audience&&!audience.admin)return res.json(partidos.map(projectNationsMatch));
    const scoreboardMap = await resolveScoreboardsMapForTorneoPartidos(
      supabaseAdmin,
      partidos.map((partido) => partido.id),
    );

    res.json(partidos.map((partido) => {
      const scoreboard = scoreboardMap.get(Number(partido.id));
      return mapPartidoTorneoPublicRow({
        ...partido,
        scoreboard_id: scoreboard?.scoreboard_id ?? null,
        scoreboard_estado: scoreboard?.scoreboard_estado ?? null,
      });
    }));
  } catch (err) {
    sendHttpError(res, err);
  }
});

mountManualPlayedDateCapabilityRoute(app, { supabaseAdmin, getAuthenticatedUser, capabilities: MANUAL_PLAYED_DATE_CAPABILITY });
mountManualPlayedDateRoutes(app, { supabaseAdmin, requireTorneoAdminByTorneoId, enabled: MANUAL_PLAYED_DATE_CAPABILITY.writeEnabled });

mountTournamentResultRoute(app, { supabaseAdmin, requireTorneoAdminByTorneoId, sendHttpError });

app.get('/api/partidos/:id', async (req, res) => {
  try {
    const { id } = req.params;

    const { data, error } = await supabase
      .from('partidos')
      .select(PARTIDO_TORNEO_DETAIL_PUBLIC_SELECT)
      .eq('id', id)
      .single();

    if (error) throw error;
    res.json(mapPartidoTorneoPublicRow(data));
  } catch (err) {
    sendHttpError(res, err);
  }
}); 

app.put('/api/partidos/:id', (req, res) => legacyWriteDisabled(res, 'PUT /api/partidos/:id'));

// ===== GAMES (legacy writes deshabilitados) =====
app.post('/api/partidos/:partido_id/games', (req, res) => legacyWriteDisabled(res, 'POST /api/partidos/:partido_id/games'));

app.get('/api/partidos/:partido_id/games', async (req, res) => {
  try {
    const { partido_id } = req.params;

    const parent=await supabaseAdmin.from('partidos').select('torneo_id').eq('id',Number(partido_id)).maybeSingle();if(parent.error)throw parent.error;if(parent.data?.torneo_id)await assertNationsLegacyEventRead(req,parent.data.torneo_id);
    const { data, error } = await supabase
      .from('games')
      .select('*')
      .eq('partido_id', parseInt(partido_id))
      .order('numero_game', { ascending: true });

    if (error) throw error;
    res.json(data || []);
  } catch (err) {
    sendHttpError(res, err);
  }
});

app.put('/api/games/:id', (req, res) => legacyWriteDisabled(res, 'PUT /api/games/:id'));

// ===== CONFIG PUNTOS =====
// Required SQL migration:
// create table config_puntos (
//   id serial primary key,
//   clave text unique not null,
//   valor jsonb not null,
//   updated_at timestamp default now()
// );
// insert into config_puntos (clave, valor) values
//   ('niveles', '{"club_no_oficial":10,"club_oficial":30,"nacional":100,"internacional":300,"mundial":1000}'),
//   ('posiciones', '{"1":100,"2":60,"3":40,"4":25,"5":15,"6":10,"7":5,"8":5,"9":5,"10":5}');

mountPointsConfigRoutes(app,{db:supabaseAdmin,getAuthenticatedUser,getRole:user=>resolveAuthRoleForUser(user,LEGACY_TORNEO_ADMIN_DEPS)});

// POST /api/cancelar-reserva — Cancellation with optional credit (JWT + dueño o admin)
app.post('/api/cancelar-reserva', reservasWriteRateLimit, async (req, res) => {
  try {
    const user = await requireAuthenticatedUser(req, res, getAuthenticatedUser);
    if (!user) return;

    const { reservaId, email } = req.body;
    if (!reservaId) {
      return res.status(400).json({ error: 'Faltan campos: reservaId, email' });
    }

    const { data: reserva, error: fetchErr } = await supabaseAdmin
      .from('reservas')
      .select('*')
      .eq('id', reservaId)
      .maybeSingle();

    if (fetchErr) throw fetchErr;
    if (!reserva) {
      return res.status(404).json({ error: 'Reserva no encontrada o no pertenece a este usuario' });
    }

    await assertCancelReservaOwnerCompat(user, reserva, email, {
      fetchUserRoleRowForAuthUser,
      legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
      supabaseAdmin,
      pgPool,
    });

    if (reserva.estado === 'cancelada') return res.status(409).json({ error: 'La reserva ya está cancelada' });

    const sedeTimingQuery = supabaseAdmin.from('sedes').select('timezone');
    const { data: sedeTiming, error: sedeTimingError } = reserva.sede_id != null
      ? await sedeTimingQuery.eq('id', reserva.sede_id).maybeSingle()
      : await sedeTimingQuery.eq('nombre', reserva.sede).maybeSingle();
    if (sedeTimingError) throw sedeTimingError;
    const horaInicio = reservaHoraInicioFromRow(reserva);
    const horasHasta = horasAnticipacionReserva(reserva, { timezone: sedeTiming?.timezone });
    await assertMiSedeCancellationPolicy({ user, reserva, hoursUntilStart: horasHasta, supabaseAdmin, fetchUserRoleRowForAuthUser, pgPool });
    const eligibleForCredit = horasHasta > 24;

    const reservaEmail = reserva.email
      ? String(reserva.email).trim().toLowerCase()
      : String(user.email || '').trim().toLowerCase();

    // Mark as cancelled; in QA a concurrent manual collection must be reread.
    const guardManualCredit = Boolean(qaAgendaRead && isQaManualCancellation(reserva));
    let cancellationUpdate = supabaseAdmin
      .from('reservas')
      .update({ estado: 'cancelada',...(qaAgendaRead?await qaAgendaRead.cancellationPatch({user,reserva,hoursUntilStart:horasHasta}):{}) })
      .eq('id', reservaId)
      .or('estado.is.null,estado.neq.cancelada');
    if (guardManualCredit) for (const field of ['precio','monto_pagado','pago_estado','payment_provider']) {
      cancellationUpdate = reserva[field] == null
        ? cancellationUpdate.is(field, null)
        : cancellationUpdate.eq(field, reserva[field]);
    }
    const { data: cancelled, error: updateErr } = await cancellationUpdate.select('id').maybeSingle();
    if (updateErr) throw updateErr;
    if (!cancelled) return res.status(409).json({ error: guardManualCredit
      ? 'La reserva cambió o ya está cancelada. Actualiza sus datos antes de reintentar.'
      : 'La reserva ya está cancelada' });

    let padcoinsParticipacionReversal = null;
    try {
      padcoinsParticipacionReversal = await revertirPadcoinsParticipacionPorReserva(
        supabaseAdmin,
        reservaId,
        { reserva },
      );
      if (padcoinsParticipacionReversal?.revertido) {
        console.log(
          `✓ PadCoins participación revertidos reserva ${reservaId} — eventos=${padcoinsParticipacionReversal.events_considered ?? 0}`,
        );
      }
    } catch (revErr) {
      console.warn(`⚠️ PadCoins reversa participación reserva ${reservaId}:`, revErr.message);
    }

    let reputacionCancel = null;
    let userIdReputacion = reserva.user_id ? String(reserva.user_id) : null;
    if (!userIdReputacion && pgPool && reservaEmail) {
      userIdReputacion = await resolveUserIdByEmailPg(pgPool, reservaEmail);
    }

    if (pgPool) {
      try {
        if (userIdReputacion) {
          reputacionCancel = await procesarReputacionTrasCancelacion(pgPool, {
            userId: userIdReputacion,
            reservaId,
            fecha: reserva.fecha,
            hora: horaInicio,
            horasAnticipacion: horasHasta,
          });
          if (reputacionCancel?.suspension_creada) {
            console.log(`⚠️ Suspensión 7d creada para user ${userIdReputacion} (${reputacionCancel.cancelacion?.id})`);
          }
        } else {
          console.warn(`⚠️ cancelar-reserva ${reservaId}: sin user_id para reputación`);
        }
      } catch (repErr) {
        console.error('❌ reputación tras cancelación:', repErr.message);
      }
    }

    let padcoinsCancelacionTarde = null;
    if (
      userIdReputacion
      && Number.isFinite(horasHasta)
      && horasHasta < PENALIZACION_UMBRAL_HORAS
    ) {
      try {
        padcoinsCancelacionTarde = await penalizarPadcoinsPorCancelacionTarde(supabaseAdmin, reservaId, {
          reserva,
          userId: userIdReputacion,
          horasAnticipacion: horasHasta,
        });
        if (padcoinsCancelacionTarde?.penalizado) {
          console.log(
            `✓ PadCoins cancelación tardía reserva ${reservaId} — -${padcoinsCancelacionTarde.padcoins} PC`,
          );
        }
      } catch (penErr) {
        console.warn(`⚠️ PadCoins cancelación tardía reserva ${reservaId}:`, penErr.message);
      }
    }

    // QA manual cancellations can only return an amount actually recorded as paid.
    // Outside the attested QA runtime, preserve the existing credit policy.
    const creditAmount = qaAgendaRead ? qaManualCancellationCreditAmount(reserva) : reserva.precio;
    let credito = null;
    if (eligibleForCredit && creditAmount > 0 && reservaEmail) {
      // Look up sede_id by name
      const { data: sedeRow } = await supabaseAdmin
        .from('sedes')
        .select('id')
        .eq('nombre', reserva.sede)
        .maybeSingle();

      const venceAt = new Date();
      venceAt.setDate(venceAt.getDate() + 30);

      const { data: creditData, error: creditErr } = await supabaseAdmin
        .from('creditos')
        .insert([{
          email: reservaEmail,
          monto: creditAmount,
          sede_id: sedeRow?.id || null,
          vence_at: venceAt.toISOString(),
          usado: false,
        }])
        .select()
        .maybeSingle();

      if (!creditErr) credito = creditData;
      else console.error('❌ Error al insertar crédito:', creditErr.message);
    }

    // WhatsApp notification (fire-and-forget)
    if (reserva.whatsapp) {
      const digits = String(reserva.whatsapp).replace(/\D/g, '');
      const to     = `whatsapp:+${digits}`;
      const creditLine = credito !== null
        ? `\n💳 Se acreditaron $${Number(credito.monto).toLocaleString('es-AR')} en tu cuenta (válido 30 días).`
        : eligibleForCredit ? '\nNo se generó crédito por esta cancelación.' : '\n⏱ La cancelación fue realizada con 24hs o menos de anticipación — no genera crédito.';

      const body =
`❌ *Reserva cancelada*

📅 ${reserva.fecha} ⏰ ${reserva.hora}
🏟️ ${reserva.sede} — Cancha ${reserva.cancha}
${creditLine}

Si necesitás ayuda, escribinos por WhatsApp.

*PADBOL MATCH*`;

      twilioClient.messages.create({ from: TWILIO_WHATSAPP_FROM, to, body })
        .catch(err => console.warn('⚠️ WhatsApp cancelación no enviado:', err.message));
    }

    console.log(`✓ Reserva ${reservaId} cancelada — crédito: ${credito ? credito.id : 'no'}`);;
    res.json({
      success: true,
      eligibleForCredit: credito !== null,
      credito,
      reputacion: reputacionCancel,
      padcoins_penalizacion: padcoinsCancelacionTarde,
    });
  } catch (err) {
    const classBookingError = classBookingGuardRejection(err);
    if (classBookingError) return res.status(409).json({ error: classBookingError.error, code: classBookingError.code });
    const st = err.status || 500;
    if (st >= 400 && st < 500) {
      return res.status(st).json({ error: sanitizeClientErrorMessage(err, st) });
    }
    console.error('❌ Error POST /api/cancelar-reserva:', err.message);
    sendHttpError(res, err);
  }
});

// GET /api/creditos/:email — JWT; propio usuario o admin
app.get('/api/creditos/:email', async (req, res) => {
  try {
    const user = await requireAuthenticatedUser(req, res, getAuthenticatedUser);
    if (!user) return;

    const emailParam = decodeURIComponent(req.params.email).trim().toLowerCase();
    const userEmail = String(user.email || '').trim().toLowerCase();
    const role = await resolveAuthRoleForUser(user, {
      fetchUserRoleRowForAuthUser,
      legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
    });

    if (!isAdminClubOrSuper(role) && emailParam !== userEmail) {
      return res.status(403).json({ error: 'No tenés permiso para consultar créditos de otro usuario' });
    }

    const now = new Date().toISOString();

    let creditQuery = supabaseAdmin
      .from('creditos')
      .select('id, monto, sede_id, created_at, vence_at')
      .eq('email', emailParam)
      .eq('usado', false)
      .gt('vence_at', now);
    // Personal ownership remains valid across venues. A club administrator reading
    // someone else's balance receives only that administrator's trusted venue.
    const creditRole = String(role?.role || role?.rol || '').trim().toLowerCase();
    if (emailParam !== userEmail && creditRole === 'admin_club') {
      creditQuery = creditQuery.eq('sede_id', role.sede_id);
    }
    const { data, error } = await creditQuery.order('created_at', { ascending: false }).limit(20);

    if (error) throw error;

    const total = (data || []).reduce((sum, c) => sum + Number(c.monto), 0);
    console.log(`✓ GET creditos ${maskEmail(emailParam)} — total: ${total} (${(data || []).length} registros)`);
    res.json({ total, creditos: data || [] });
  } catch (err) {
    console.error('❌ Error GET /api/creditos:', err.message);
    sendHttpError(res, err);
  }
});

function serializeRawErrorForLog(err, seen = new WeakSet(), depth = 0) {
  if (err == null) return err;
  if (typeof err !== 'object') return err;
  if (seen.has(err)) return '[Circular]';
  if (depth > 5) return '[MaxDepth]';
  seen.add(err);

  const out = { __type: err.constructor?.name || 'Object' };
  for (const key of Object.getOwnPropertyNames(err)) {
    if (typeof err[key] === 'function') continue;
    const val = err[key];
    out[key] =
      val != null && typeof val === 'object' ? serializeRawErrorForLog(val, seen, depth + 1) : val;
  }
  return out;
}

function logCrearPreferenciaError(phase, err, ctx = {}) {
  console.error('❌ POST /api/crear-preferencia', {
    phase,
    ...summarizeError(err),
    ...ctx,
  });
}

/** Activo solo durante POST /api/crear-preferencia — traza queries Supabase (PA_UNAUTHORIZED). */
let crearPreferenciaSupabaseLogActive = false;
let crearPreferenciaSupabaseLogSeq = 0;

function supabaseClientLabelForLog(client) {
  if (client === supabaseAdmin) return 'supabaseAdmin';
  if (client === supabase) return 'supabase (anon)';
  return 'unknown';
}

async function registerMembresiaUsoIncluidaIfNeeded({ quote, user, reservaId, sedeId }) {
  const applied = quote?.membresia || quote?.pricing_snapshot?.membresia;
  if (!applied?.reserva_incluida || !applied?.membresia_id || !reservaId || !supabaseAdmin) return;
  try {
    const svc = createMembresiasSedeService({ supabaseAdmin });
    await svc.registerUsoReservaIncluida({
      membresiaId: applied.membresia_id,
      userId: user?.id,
      sedeId: sedeId ?? applied.sede_id,
      reservaId,
      detalle: { beneficio: applied.beneficio, total: quote?.total },
    });
  } catch (err) {
    console.warn('⚠️ registro uso membresía:', err.message);
  }
}

function logCrearPreferenciaSupabaseQuery(client, table, operation, params = {}) {
  if (!crearPreferenciaSupabaseLogActive) return;
  crearPreferenciaSupabaseLogSeq += 1;
  console.log('[POST /api/crear-preferencia] Supabase query', {
    seq: crearPreferenciaSupabaseLogSeq,
    table,
    operation,
    client: supabaseClientLabelForLog(client),
    ...(Object.keys(params).length ? { params: safeQueryLog(params) } : {}),
  });
}

// Read-only quote for opt-in clients; no reservation, notification or provider call.
app.post('/api/reservas/cotizacion', paymentsRateLimit, createCheckoutPriceQuoteHandler({db:supabaseAdmin,pool:pgPool,getAuthenticatedUser}));

// POST /api/crear-preferencia — Mercado Pago Checkout Pro
app.post('/api/crear-preferencia', paymentsRateLimit, async (req, res) => {
  crearPreferenciaSupabaseLogActive = true;
  crearPreferenciaSupabaseLogSeq = 0;
  const ctx = { sedeId: req.body?.sedeId ?? null, titulo: req.body?.titulo ?? null };
  const db = supabaseAdmin;
  try {
    const { user, status, error: authError } = await getAuthenticatedUser(req);
    if (!user) {
      return res.status(status ?? 401).json({ error: authError ?? 'No autorizado' });
    }

    if (!db) {
      logCrearPreferenciaError('config', new Error('Supabase client no inicializado'), ctx);
      return res.status(503).json({
        error: 'Configuración del servidor incompleta (Supabase no disponible). Contactá soporte.',
      });
    }
    if (!SUPABASE_SERVICE_ROLE_KEY) {
      logCrearPreferenciaError('config', new Error('SUPABASE_SERVICE_ROLE_KEY no configurada'), ctx);
      return res.status(503).json({
        error: 'Configuración del servidor incompleta (SUPABASE_SERVICE_ROLE_KEY). Contactá soporte.',
      });
    }

    const {
      titulo,
      precio,
      moneda,
      sedeNombre,
      reservaData,
      sedeId,
      extras,
    } = req.body;
    if (!titulo) {
      return res.status(400).json({ error: 'Falta campo requerido: titulo' });
    }

    if (!pgPool) {
      return res.status(503).json({ error: 'DATABASE_URL no configurada — no se puede crear reserva pendiente' });
    }

    const quoteInput = normalizeCrearPreferenciaReservaInput(req.body);
    await assertReservaNotClassOccurrencePg(pgPool, quoteInput.reserva_id);
    const resolvedSedeId = parsePositiveInt(sedeId ?? quoteInput.sede_id);
    if (resolvedSedeId == null) {
      return res.status(400).json({ error: 'sedeId o sede_id es requerido' });
    }

    let quote;
    try {
      quote = await quoteReservaPrice(db, checkoutQuoteParameters(req.body,user,{provider:'mercadopago',sedeId:resolvedSedeId,input:quoteInput,readOnly:hasCheckoutQuote(req.body)}));
    } catch (quoteErr) {
      logCrearPreferenciaError('quote', quoteErr, ctx);
      return res.status(quoteErr.status || 500).json({ error: quoteErr.message || 'No se pudo calcular el precio' });
    }

    if(hasCheckoutQuote(req.body)){try{await assertOptionalCheckoutPriceQuote(pgPool,req.body,user,quote,'mercadopago',db);}catch(error){return res.status(error.status||503).json(checkoutQuoteRejection(error));}}

    try {
      assertClientPrecioMatchesQuote(precio ?? reservaData?.precio ?? req.body?.pricing?.total, quote.total, undefined, { strict: req.body?.price_confirmation_strict === true });
    } catch (priceErr) {
      return res.status(priceErr.status || 400).json({
        error: priceErr.message,
        serverTotal: priceErr.serverTotal ?? quote.total,
        clientPrecio: priceErr.clientPrecio ?? precio,
      });
    }

    // A free slot never requires provider credentials or creates a payment.
    if (quote.total === 0) {
      const free = await confirmReservaGratuita({ db, pgPool, body: req.body, user, quote });
      await registerMembresiaUsoIncluidaIfNeeded({ quote, user, reservaId: free.reserva_id, sedeId: resolvedSedeId });
      return res.status(201).json(free);
    }

    // Payment mode is owned by the venue. A manual/on-site venue must never create
    // a Mercado Pago preference or redirect the player to an external checkout.
    const { rows: sedePaymentRows } = await pgPool.query(
      'SELECT metodo_pago, pago_manual_instrucciones FROM sedes WHERE id = $1 LIMIT 1',
      [resolvedSedeId],
    );
    const sedePayment = sedePaymentRows[0] || {};
    const metodoPago = String(sedePayment.metodo_pago || '').trim().toLowerCase();
    const requestedProvider = String(req.body.payment_provider || '').trim().toLowerCase();
    const explicitMercadoPagoChoice = ['mp', 'mercadopago'].includes(requestedProvider);
    let mpRoute = null;
    if (explicitMercadoPagoChoice) {
      mpRoute = await resolvePaymentRouteForCheckout({
        pgPool,
        sedeId: resolvedSedeId,
        provider: 'mercadopago',
        runtime,
        env: process.env,
      });
    }
    const manualChoice = mpRoute?.mode === 'oauth'
      ? null
      : await readQaManualPaymentChoice(pgPool,resolvedSedeId,req.body.payment_provider);
    const isManualPayment = mpRoute?.mode === 'oauth'
      ? false
      : (manualChoice?manualChoice.provider==='manual':['manual', 'presencial', 'efectivo', 'pago_en_sede', 'pago en sede'].includes(metodoPago));
    if (isManualPayment) {
      if(manualChoice&&!hasCheckoutQuote(req.body)&&(!Number.isSafeInteger(req.body.manual_payment_revision)||req.body.manual_payment_revision!==manualChoice.revision))return res.status(409).json({code:'MANUAL_PAYMENT_CHANGED',error:'MANUAL_PAYMENT_CHANGED',operation_created:false});
      try {
        const pending = await withQaManualBooking(pgPool,{sedeId:resolvedSedeId,expected:manualChoice,body:req.body},(client,policy)=>ensureReservaPendienteParaMpPg(client, req.body, {
          authUser: user,
          quote:policy?{...quote,pricing_snapshot:{...quote.pricing_snapshot,pago_en_sede:{medios:policy.config.medios,revision:policy.revision}}}:quote,
          paymentProvider: 'manual',
          initialEstado: 'pendiente_pago_manual',
          initialPagoEstado: 'pendiente',
          requirePaymentSchema: true,
        }));
        await registerMembresiaUsoIncluidaIfNeeded({ quote, user, reservaId: pending.reserva_id, sedeId: resolvedSedeId });
        return res.status(201).json({
          reserva_id: pending.reserva_id,
          estado: 'pendiente_pago_manual',
          payment_provider: 'manual',
          checkout_type: 'manual',
          manual_payment: true,
          instrucciones: String(sedePayment.pago_manual_instrucciones || '').trim() || 'El pago se realiza en la sede.',
        });
      } catch (manualErr) {
        logCrearPreferenciaError('reserva_manual', manualErr, ctx);
        return res.status(manualErr.status || 500).json({ error: manualErr.message || 'No se pudo registrar la reserva para pago en sede' });
      }
    }

    assertOutboundDeliveryEnabled(runtime);
    if (!RESERVA_RELEASE_TOKEN_SECRET) {
      return res.status(503).json({ error: 'Liberación segura de reservas no configurada' });
    }

    let client = mpClient;
    mpRoute = mpRoute || await resolvePaymentRouteForCheckout({
      pgPool,
      sedeId: resolvedSedeId,
      provider: 'mercadopago',
      runtime,
      env: process.env,
    });
    if (mpRoute.mode === 'oauth' && !String(process.env.MERCADOPAGO_WEBHOOK_SECRET || '').trim()) {
      return res.status(503).json({ error: 'Webhook de Mercado Pago no configurado para la cuenta OAuth (MERCADOPAGO_WEBHOOK_SECRET)' });
    }
    if (mpRoute.mode === 'oauth') {
      const expiry = Date.parse(String(mpRoute.tokenExpiresAt || ''));
      if (!Number.isFinite(expiry) || expiry <= Date.now() + 60000) {
        await refreshPaymentConnection(pgPool, {
          provider: 'mercadopago',
          sedeId: resolvedSedeId,
          accountId: mpRoute.accountId,
          environment: mpRoute.environment,
          runtime,
          env: process.env,
        });
        mpRoute = await resolvePaymentRouteForCheckout({
          pgPool,
          sedeId: resolvedSedeId,
          provider: 'mercadopago',
          runtime,
          env: process.env,
        });
      }
      client = new MercadoPagoConfig({ accessToken: mpRoute.accessToken });
    } else if (resolvedSedeId) {
      let sedeRow;
      try {
        sedeRow = await fetchSedeMpCredentialsPg(resolvedSedeId);
      } catch (sedeTokErr) {
        logCrearPreferenciaError('sede_mp_token', sedeTokErr, ctx);
        throw sedeTokErr;
      }
      if (sedeRow?.mp_access_token) {
        client = new MercadoPagoConfig({ accessToken: sedeRow.mp_access_token });
      } else if (!process.env.MP_ACCESS_TOKEN) {
        return res.status(400).json({
          error:
            'Esta sede no tiene configurado Mercado Pago. Configura el Access Token en Admin → Mi sede → Pagos.',
        });
      }
    } else if (!process.env.MP_ACCESS_TOKEN) {
      return res.status(503).json({ error: 'Mercado Pago no configurado en el servidor (MP_ACCESS_TOKEN)' });
    }

    console.log('[POST /api/crear-preferencia] sede MP credentials loaded from pg');

    let reservaIdParaMp;
    let reservaRelease;
    try {
      const pending = await ensureReservaPendienteParaMpPg(pgPool, req.body, {
        authUser: user,
        quote,
        paymentProvider: 'mercadopago',
      });
      reservaIdParaMp = pending.reserva_id;
      console.log(`[POST /api/crear-preferencia] reserva pendiente id=${reservaIdParaMp} (created=${pending.created})`);
      const pendingRow = await pgPool.query(
        `SELECT id, sede, fecha::text AS fecha, hora::text AS hora, cancha::text AS cancha, estado
           FROM reservas WHERE id = $1 LIMIT 1`,
        [reservaIdParaMp],
      );
      if (!pendingRow.rows[0]) {
        const err = new Error('No se pudo recuperar la reserva pendiente');
        err.status = 500;
        throw err;
      }
      reservaRelease = createReservaReleaseToken({
        reserva: pendingRow.rows[0],
        secret: RESERVA_RELEASE_TOKEN_SECRET,
        ttlSeconds: RESERVA_RELEASE_TOKEN_TTL_SECONDS,
      });
      await registerMembresiaUsoIncluidaIfNeeded({
        quote,
        user,
        reservaId: reservaIdParaMp,
        sedeId: resolvedSedeId,
      });
    } catch (pendingErr) {
      logCrearPreferenciaError('reserva_pendiente', pendingErr, ctx);
      return res.status(pendingErr.status || 500).json({ error: pendingErr.message || 'No se pudo crear la reserva pendiente' });
    }

    const paymentExtras = quote.extras.map((e) => ({
      id: e.id,
      nombre: e.nombre,
      precio: e.precio,
      moneda: e.moneda,
      cantidad: e.cantidad,
    }));
    const paymentPricing = quote.pricing;
    const items = buildMercadoPagoItems({
      titulo,
      moneda: quote.moneda,
      pricing: paymentPricing,
      extras: paymentExtras,
    });

    const externalReference = String(reservaIdParaMp);

    const preference = new Preference(client);
    const response = await preference.create({
      body: {
        items,
        back_urls: {
          success: `${FRONTEND_URL}/pago-exitoso`,
          failure: `${FRONTEND_URL}/pago-fallido`,
          pending: `${FRONTEND_URL}/pago-fallido`,
        },
        auto_return: 'approved',
        external_reference: externalReference,
        statement_descriptor: sedeNombre || 'Padbol Match',
        notification_url: `${process.env.BACKEND_URL || 'https://padbol-backend.onrender.com'}/api/webhooks/mercadopago`,
      },
    });

    await persistMercadoPagoPreferencePg(pgPool, reservaIdParaMp, response.id);

    console.log(`✓ MP preferencia creada: ${response.id} | reserva_id: ${reservaIdParaMp} | total: ${quote.total} | sede: ${sedeNombre || '—'}`);
    res.json({
      init_point: response.init_point,
      preference_id: response.id,
      reserva_id: reservaIdParaMp,
      release_token: reservaRelease.token,
      release_token_expires_at: reservaRelease.expiresAt,
      precio_esperado: quote.total,
      moneda: quote.moneda,
      pricing: quote.pricing,
    });
  } catch (err) {
    logCrearPreferenciaError('handler', err, ctx);
    const bookingError = classifyReservaWriteError(err);
    if (bookingError && !res.headersSent) return res.status(bookingError.status).json({ error: bookingError.error });
    if (!res.headersSent) {
      console.error('[MP ERROR DETALLADO]', summarizeError(err));
      res.status(Number.isFinite(Number(err?.status)) ? Number(err.status) : 500).json({
        error: err?.message ?? serializeRawErrorForLog(err)?.message ?? String(err),
      });
    }
  } finally {
    crearPreferenciaSupabaseLogActive = false;
  }
});

// POST /api/crear-pago-stripe — Stripe Checkout Session (quote server-side + reserva pendiente)
app.post('/api/crear-pago-stripe', paymentsRateLimit, async (req, res) => {
  try {
    if (!stripeClient && !stripeConnectTestClient) {
      return res.status(503).json({ error: 'Stripe no configurado en el servidor' });
    }

    const user = await requireAuthenticatedUser(req, res, getAuthenticatedUser);
    if (!user) return;

    if (!supabaseAdmin) {
      return res.status(503).json({ error: 'Configuración del servidor incompleta (Supabase no disponible)' });
    }
    if (!SUPABASE_SERVICE_ROLE_KEY) {
      return res.status(503).json({
        error: 'Configuración del servidor incompleta (SUPABASE_SERVICE_ROLE_KEY). Contactá soporte.',
      });
    }
    if (!pgPool) {
      return res.status(503).json({ error: 'DATABASE_URL no configurada — no se puede crear reserva pendiente' });
    }

    const {
      titulo,
      precio,
      moneda,
      sedeNombre,
      reservaData,
      sedeId,
      extras,
      return_url: returnUrl,
      cancel_url: cancelUrl,
    } = req.body;

    if (!titulo) {
      return res.status(400).json({ error: 'Falta campo requerido: titulo' });
    }

    const quoteInput = normalizeCrearPreferenciaReservaInput(req.body);
    await assertReservaNotClassOccurrencePg(pgPool, quoteInput.reserva_id);
    const resolvedSedeId = parsePositiveInt(sedeId ?? quoteInput.sede_id);
    if (resolvedSedeId == null) {
      return res.status(400).json({ error: 'sedeId o sede_id es requerido' });
    }

    let stripeRoute;
    try {
      stripeRoute = await resolvePaymentRouteForCheckout({
        pgPool,
        sedeId: resolvedSedeId,
        provider: 'stripe',
        runtime,
        env: process.env,
      });
      if (stripeRoute.mode === 'oauth') assertStripeConnectWebhookSecret(process.env);
    } catch (routeErr) {
      return res.status(Number.isFinite(Number(routeErr?.status)) ? Number(routeErr.status) : 503).json({
        error: routeErr?.message || 'No se pudo resolver la cuenta Stripe de la sede',
      });
    }

    let checkoutStripeClient = stripeClient;
    if (stripeRoute.mode === 'oauth') {
      if (runtime.staging === true) {
        if (!stripeConnectTestClient) {
          return res.status(503).json({ error: 'Stripe Connect QA test secret no configurado (STRIPE_CONNECT_TEST_SECRET_KEY)' });
        }
        checkoutStripeClient = stripeConnectTestClient;
      } else if (!stripeClient) {
        return res.status(503).json({ error: 'Stripe no configurado en el servidor' });
      }
    } else if (!stripeClient) {
      return res.status(503).json({ error: 'Stripe no configurado en el servidor' });
    }

    const { rows: sedePaymentRows } = await pgPool.query(
      'SELECT metodo_pago, moneda FROM sedes WHERE id = $1 LIMIT 1',
      [resolvedSedeId],
    );
    const sedePaymentRow = sedePaymentRows[0];
    const metodoPago = String(sedePaymentRow?.metodo_pago || '').toLowerCase();
    if (stripeRoute.mode !== 'oauth' && metodoPago && !metodoPago.includes('stripe')) {
      return res.status(400).json({
        error: 'Esta sede no tiene configurado Stripe. Configurá metodo_pago con stripe en Admin → Mi sede → Pagos.',
      });
    }

    let quote;
    try {
      quote = await quoteReservaPrice(supabaseAdmin, checkoutQuoteParameters(req.body,user,{provider:'stripe',sedeId:resolvedSedeId,input:quoteInput,readOnly:hasCheckoutQuote(req.body)}));
    } catch (quoteErr) {
      return res.status(quoteErr.status || 500).json({ error: quoteErr.message || 'No se pudo calcular el precio' });
    }

    if(hasCheckoutQuote(req.body)){try{await assertOptionalCheckoutPriceQuote(pgPool,req.body,user,quote,'stripe',supabaseAdmin);}catch(error){return res.status(error.status||503).json(checkoutQuoteRejection(error));}}

    try {
      assertClientPrecioMatchesQuote(
        precio ?? reservaData?.precio ?? req.body?.pricing?.total,
        quote.total,
        undefined,
        { strict: req.body?.price_confirmation_strict === true },
      );
    } catch (priceErr) {
      return res.status(priceErr.status || 400).json({
        error: priceErr.message,
        serverTotal: priceErr.serverTotal ?? quote.total,
        clientPrecio: priceErr.clientPrecio ?? precio,
      });
    }

    let reservaIdParaStripe;
    try {
      const pending = await ensureReservaPendienteParaMpPg(pgPool, req.body, {
        authUser: user,
        quote,
        paymentProvider: 'stripe',
      });
      reservaIdParaStripe = pending.reserva_id;
      await registerMembresiaUsoIncluidaIfNeeded({
        quote,
        user,
        reservaId: reservaIdParaStripe,
        sedeId: resolvedSedeId,
      });
    } catch (pendingErr) {
      return res.status(pendingErr.status || 500).json({
        error: pendingErr.message || 'No se pudo crear la reserva pendiente',
      });
    }

    const paymentExtras = quote.extras.map((e) => ({
      id: e.id,
      nombre: e.nombre,
      precio: e.precio,
      moneda: e.moneda,
      cantidad: e.cantidad,
    }));
    const line_items = buildStripeLineItems({
      titulo,
      moneda: quote.moneda,
      pricing: quote.pricing,
      extras: paymentExtras,
    });

    const backendBase = process.env.BACKEND_URL || 'https://padbol-backend.onrender.com';
    const defaultSuccessUrl = `${backendBase}/api/pago-exitoso-stripe?session_id={CHECKOUT_SESSION_ID}`;
    const defaultCancelUrl = cancelUrl || `${FRONTEND_URL}/pago-fallido`;

    const sessionOptions = stripeAccountRequestOptions(stripeRoute);
    const session = await checkoutStripeClient.checkout.sessions.create({
      mode: 'payment',
      line_items,
      success_url: returnUrl || defaultSuccessUrl,
      cancel_url: defaultCancelUrl,
      client_reference_id: String(reservaIdParaStripe),
      metadata: {
        reserva_id: String(reservaIdParaStripe),
        user_id: String(user.id),
        sede_id: String(resolvedSedeId),
        sede_nombre: sedeNombre || quoteInput.sede || '',
        ...(stripeRoute.mode === 'oauth' ? { stripe_account_id: stripeRoute.accountId, stripe_connect: 'true' } : {}),
      },
    }, sessionOptions);

    await persistStripeCheckoutSessionPg(pgPool, reservaIdParaStripe, session.id, {
      payment_provider: 'stripe',
    });

    console.log(
      `✓ Stripe session creada: ${session.id} | reserva_id: ${reservaIdParaStripe} | total: ${quote.total} ${quote.moneda} | sede: ${sedeNombre || '—'}`,
    );

    res.json({
      url: session.url,
      session_url: session.url,
      checkout_url: session.url,
      session_id: session.id,
      reserva_id: reservaIdParaStripe,
      precio_esperado: quote.total,
      moneda: quote.moneda,
      pricing: quote.pricing,
    });
  } catch (err) {
    console.error('❌ Error POST /api/crear-pago-stripe:', err.message);
    res.status(Number.isFinite(Number(err?.status)) ? Number(err.status) : 500).json({
      error: err.message,
    });
  }
});

// ─── Cron: WhatsApp reminder 1 hour before reservation ──────────────────────
cron.schedule('*/5 * * * *', async () => {
  try {
    // Current time in Argentina (UTC-3)
    const now = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Argentina/Buenos_Aires' }));

    // Target: exactly 1 hour from now
    const target = new Date(now.getTime() + 60 * 60 * 1000);
    const targetFecha = target.toISOString().slice(0, 10); // YYYY-MM-DD
    const targetHora  = target.toTimeString().slice(0, 5);  // HH:MM

    const { data: allDay, error } = await supabase
      .from('reservas')
      .select('*')
      .eq('fecha', targetFecha)
      .eq('estado', 'confirmada')
      .eq('recordatorio_enviado', false);

    if (error) {
      console.error('❌ Cron recordatorio - error Supabase:', error.message);
      return;
    }

    const reservas = (allDay || []).filter(
      (r) => reservaHoraInicioFromRow(r) === targetHora,
    );

    if (!reservas || reservas.length === 0) return;

    console.log(`⏰ Cron: ${reservas.length} recordatorio(s) para ${targetFecha} ${targetHora}`);

    for (const r of reservas) {
      try {
        // Fetch sede address
        const { data: sedeRow } = await supabase
          .from('sedes')
          .select('direccion')
          .eq('nombre', r.sede)
          .maybeSingle();

        const horaDisplay = reservaHoraInicioFromRow(r);
        const body =
`🎾 *¡Te esperamos en ${r.sede}!*

Tu reserva es en 1 hora:
⏰ ${horaDisplay}hs${sedeRow?.direccion ? `\n📍 ${sedeRow.direccion}` : ''}

Recordá llegar 10 minutos antes.
💬 Ante cualquier consulta escribinos por WhatsApp.

*PADBOL MATCH*`;

        const digits = String(r.whatsapp).replace(/\D/g, '');
        const to     = `whatsapp:+${digits}`;
        await twilioClient.messages.create({ from: TWILIO_WHATSAPP_FROM, to, body });
        console.log(`✓ Recordatorio enviado reserva ${r.id} dest ${maskPhone(digits)}`);

        // Mark as sent
        await supabase
          .from('reservas')
          .update({ recordatorio_enviado: true })
          .eq('id', r.id);

      } catch (err) {
        console.warn(`⚠️ Recordatorio reserva ${r.id} fallido:`, err.message);
      }
    }
  } catch (err) {
    console.error('❌ Cron recordatorio - error inesperado:', err.message);
  }
}, { timezone: 'America/Argentina/Buenos_Aires' });

// ─── Cron: reservas completadas → XP + push post-partido ─────────────────────
initReservasCron({
  supabaseAdmin,
  cron,
  timezone: 'America/Argentina/Buenos_Aires',
});

// ─── Cron: partidos abiertos incompletos → liberar prereserva sin cobro ─────
// La prereserva sólo se cobra cuando el cuarto jugador completa el equipo.
// Si llegan las 8 h previas sin completarse, el turno vuelve a estar disponible.
cron.schedule(
  '*/5 * * * *',
  async () => {
    try {
      const cancelled = await cancelExpiredPartidos(supabaseAdmin);
      if (cancelled > 0) {
        console.log(`✓ Cron partidos abiertos: ${cancelled} prereserva(s) liberada(s) sin cobro`);
      }
    } catch (err) {
      console.error('❌ Cron partidos abiertos - error:', err.message);
    }
  },
  { timezone: 'America/Argentina/Buenos_Aires' },
);

initReservasHoldCleanupCron({
  supabaseAdmin,
  pgPool,
  cron,
  timezone: 'America/Argentina/Buenos_Aires',
});

initPadcoinsAlertasCron({
  supabaseAdmin,
  cron,
  twilioClient,
  twilioFrom: TWILIO_WHATSAPP_FROM,
  legacySuperAdminEmails: LEGACY_SUPER_ADMIN_EMAILS_API,
  timezone: 'America/Argentina/Buenos_Aires',
});

initPadcoinsCanjesExpiryCron({
  supabaseAdmin,
  cron,
  timezone: 'America/Argentina/Buenos_Aires',
});

initMatchAttendanceCron({
  supabaseAdmin,
  cron,
  timezone: 'America/Argentina/Buenos_Aires',
});

initMatchAttendanceReminderCron({
  supabaseAdmin,
  cron,
  timezone: 'America/Argentina/Buenos_Aires',
});

// ─── Auto-cancel incomplete partidos past deadline (every 15 min) ───────────
const PARTIDO_AUTO_CANCEL_MS = 15 * 60 * 1000;

async function runPartidoAutoCancelCron() {
  try {
    const now = new Date().toISOString();
    const { data: partidos, error } = await supabaseAdmin
      .from('partidos_abiertos')
      .select('id, reserva_id, jugadores_confirmados, jugadores_requeridos')
      .eq('estado', 'abierto')
      .lte('deadline_cancel', now);

    if (error) throw error;
    if (!partidos?.length) return;

    for (const partido of partidos) {
      const needed = partido.jugadores_requeridos ?? partido.jugadores_necesarios ?? 4;
      const current = partido.jugadores_confirmados ?? partido.jugadores_actuales ?? 0;
      if (current >= needed) continue;

      if (partido.reserva_id) {
        await supabaseAdmin
          .from('reservas')
          .update({ estado: 'cancelada', pago_estado: 'no_aplica' })
          .eq('id', partido.reserva_id);
      }

      await supabaseAdmin
        .from('partidos_abiertos')
        .update({ estado: 'cancelado' })
        .eq('id', partido.id);

      console.log(`[CRON] Partido ${partido.id} auto-cancelado por tiempo`);
    }
  } catch (err) {
    console.error('❌ [CRON] partidos auto-cancel error:', err.message);
  }
}

if (runtime.backgroundJobsEnabled) {
  setInterval(runPartidoAutoCancelCron, PARTIDO_AUTO_CANCEL_MS);
  runPartidoAutoCancelCron();
}

// ===== USUARIOS =====

async function countPartidosJugados({ email, supabaseUserId }) {
  const filters = [];
  if (email) filters.push(`email.eq."${String(email).replace(/"/g, '\\"')}"`);
  if (supabaseUserId) filters.push(`user_id.eq.${supabaseUserId}`);

  if (filters.length === 0) return 0;

  const { count, error } = await supabaseAdmin
    .from('partidos_abiertos_jugadores')
    .select('*', { count: 'exact', head: true })
    .or(filters.join(','));

  if (error) throw error;
  return count ?? 0;
}

async function countPartidosArmados(supabaseUserId) {
  if (!supabaseUserId) return 0;

  const { count, error } = await supabaseAdmin
    .from('partidos_abiertos')
    .select('*', { count: 'exact', head: true })
    .eq('capitan_user_id', supabaseUserId);

  if (error) throw error;
  return count ?? 0;
}

async function computeTasaCompletados(supabaseUserId) {
  if (!supabaseUserId) return 0;

  const { data, error } = await supabaseAdmin
    .from('partidos_abiertos')
    .select('estado')
    .eq('capitan_user_id', supabaseUserId);

  if (error) throw error;

  const rows = data ?? [];
  if (rows.length === 0) return 0;

  const completos = rows.filter((row) => row.estado === 'completo').length;
  return Math.round((completos / rows.length) * 100);
}

async function fetchUltimosPartidosUsuario({ email, supabaseUserId }, limit = 5) {
  const filters = [];
  if (email) filters.push(`email.eq."${String(email).replace(/"/g, '\\"')}"`);
  if (supabaseUserId) filters.push(`user_id.eq.${supabaseUserId}`);

  if (filters.length === 0) return [];

  const { data: joins, error: joinErr } = await supabaseAdmin
    .from('partidos_abiertos_jugadores')
    .select('partido_id, joined_at')
    .or(filters.join(','))
    .order('joined_at', { ascending: false })
    .limit(30);

  if (joinErr) throw joinErr;

  const partidoIds = [...new Set((joins ?? []).map((row) => row.partido_id).filter(Boolean))];
  if (partidoIds.length === 0) return [];

  const { data: partidos, error: partidosErr } = await supabaseAdmin
    .from('partidos_abiertos')
    .select('id, sede_nombre, fecha, hora, estado, deporte')
    .in('id', partidoIds);

  if (partidosErr) throw partidosErr;

  const joinOrder = new Map(partidoIds.map((id, index) => [id, index]));

  return (partidos ?? [])
    .sort((a, b) => (joinOrder.get(a.id) ?? 99) - (joinOrder.get(b.id) ?? 99))
    .slice(0, limit)
    .map((partido) => ({
      partido_id: partido.id,
      sede_nombre: partido.sede_nombre ?? 'Sede',
      fecha: partido.fecha,
      hora: partido.hora ? String(partido.hora).slice(0, 5) : null,
      estado: partido.estado ?? 'abierto',
      deporte: partido.deporte ?? 'padbol',
    }));
}

const DEPORTE_LABEL_TO_KEY = {
  padbol: 'padbol',
  padel: 'padel',
  pádel: 'padel',
  pickleball: 'pickleball',
  tenis: 'tenis',
  futbol: 'futbol',
  fútbol: 'futbol',
  squash: 'squash',
};

function deporteValueToKey(value) {
  const trimmed = String(value ?? '').trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  return DEPORTE_LABEL_TO_KEY[lower] ?? DEPORTE_LABEL_TO_KEY[trimmed] ?? lower;
}

async function syncJugadorDeportesForUser(userId, deportesRaw) {
  const keys = [...new Set(parsePerfilDeportes(deportesRaw).map(deporteValueToKey).filter(Boolean))];
  if (!userId || keys.length === 0) return keys;

  await supabaseAdmin.from('jugador_deportes').delete().eq('user_id', userId);

  const rows = keys.map((deporte) => ({ user_id: userId, deporte }));
  const { error } = await supabaseAdmin.from('jugador_deportes').insert(rows);
  if (error) {
    console.warn('⚠️ syncJugadorDeportesForUser:', error.message);
  }

  return keys;
}

function formatTournamentPlayerName(perfil) {
  const nombre = String(perfil?.nombre ?? '').trim();
  const apellido = String(perfil?.apellido ?? '').trim();
  const full = [nombre, apellido].filter(Boolean).join(' ');
  return full || nombre || String(perfil?.apodo ?? '').trim() || 'Jugador';
}

function parsePerfilDeportes(raw) {
  if (raw == null) return [];
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.map((item) => String(item).trim()).filter(Boolean);
      }
    } catch {
      return raw.split(',').map((item) => item.trim()).filter(Boolean);
    }
  }
  return [];
}

async function resolvePerfilDeportes(perfil, supabaseUserId) {
  const fromPerfil = parsePerfilDeportes(perfil?.deportes);
  if (fromPerfil.length > 0) return fromPerfil;

  if (supabaseUserId) {
    const { data: jugadorDeportes, error } = await supabaseAdmin
      .from('jugador_deportes')
      .select('deporte')
      .eq('user_id', supabaseUserId);

    if (!error && (jugadorDeportes ?? []).length > 0) {
      return [...new Set(jugadorDeportes.map((row) => row.deporte).filter(Boolean))];
    }
  }

  const ultimos = await fetchUltimosPartidosUsuario({
    email: perfil?.email,
    supabaseUserId,
  }, 10);

  const fromPartidos = [...new Set(ultimos.map((row) => row.deporte).filter(Boolean))];
  if (fromPartidos.length > 0) return fromPartidos;

  return ['padbol'];
}

async function resolvePerfilCreatedAt(perfil) {
  if (perfil?.created_at) return perfil.created_at;

  if (!perfil?.user_id) return null;

  const { data, error } = await supabaseAdmin.auth.admin.getUserById(perfil.user_id);
  if (error || !data?.user) return null;
  return data.user.created_at ?? null;
}

async function countReservasForUser({ email, supabaseUserId }) {
  const filters = [];
  if (email) filters.push(`email.eq."${String(email).replace(/"/g, '\\"')}"`);
  if (supabaseUserId) filters.push(`user_id.eq.${supabaseUserId}`);

  if (filters.length === 0) return 0;

  const { count, error } = await supabaseAdmin
    .from('reservas')
    .select('*', { count: 'exact', head: true })
    .or(filters.join(','));

  if (error) throw error;
  return count ?? 0;
}

async function getRankingEntryForEmail(email) {
  if (!email) return null;

  const SCOPE_NIVELES = {
    internacional: ['internacional', 'mundial'],
  };
  const nivelesPermitidos = SCOPE_NIVELES.internacional;

  const { data: torneos, error: errT } = await supabase
    .from('torneos')
    .select('id, sede_id, nivel_torneo, nombre, es_prueba')
    .eq('estado', 'finalizado')
    .in('nivel_torneo', nivelesPermitidos);

  if (errT) throw errT;
  if (!torneos?.length) return null;

  const torneoIds = torneos.filter(rankingTournamentEligible).map((t) => t.id);
  if (!torneoIds.length) return null;

  const { data: puntos, error: errP } = await supabase
    .from('tabla_puntos')
    .select('torneo_id, equipo_id, posicion, puntos')
    .in('torneo_id', torneoIds);

  if (errP) throw errP;
  if (!puntos?.length) return null;

  const equipoIds = [...new Set(puntos.map((p) => p.equipo_id))];
  const { data: equipos, error: errE } = await supabase
    .from('equipos')
    .select('id, torneo_id, nombre, jugadores,modalidad_plantel,participantes_ranking')
    .in('id', equipoIds);

  if (errE) throw errE;

  const equipoMap = {};
  (await projectVerifiedTournamentRankingTeams(supabaseAdmin, equipos || [])).forEach((e) => { equipoMap[e.id] = e; });

  const playerMap = {};
  puntos.forEach((p) => {
    const equipo = equipoMap[p.equipo_id];
    if (!equipo) return;
    const jugadores = rankingPlayersForTeam(equipo);

    if (jugadores.length === 0 && !isNationalRoster(equipo) && !equipo.registry_ranking_verified) {
      const key = `equipo:${equipo.id}`;
      if (!playerMap[key]) {
        playerMap[key] = {
          nombre: equipo.nombre,
          email: null,
          nivel: null,
          puntos_total: 0,
          torneos_count: 0,
        };
      }
      playerMap[key].puntos_total += p.puntos;
      playerMap[key].torneos_count += 1;
      return;
    }

    jugadores.forEach((j) => {
      const key = rankingPlayerKey(equipo,j);
      if (!key) return;
      if (!playerMap[key]) {
        playerMap[key] = {
          nombre: j.nombre || key,
          email: j.email || null,
          nivel: null,
          puntos_total: 0,
          torneos_count: 0,
        };
      }
      playerMap[key].puntos_total += p.puntos;
      playerMap[key].torneos_count += 1;
    });
  });

  const emails = Object.values(playerMap).map((p) => p.email).filter(Boolean);
  if (emails.length > 0) {
    const { data: perfiles } = await supabase
      .from('jugadores_perfil')
      .select('email, nombre, nivel')
      .in('email', emails);

    (perfiles || []).forEach((perfil) => {
      const entry = playerMap[perfil.email] ?? Object.values(playerMap).find(p=>p.email===perfil.email);
      if (!entry) return;
      entry.nombre = perfil.nombre || entry.nombre;
      entry.nivel = perfil.nivel || entry.nivel;
    });
  }

  const result = Object.values(playerMap)
    .sort((a, b) => b.puntos_total - a.puntos_total || b.torneos_count - a.torneos_count);

  const normalizedEmail = email.toLowerCase();
  const index = result.findIndex(
    (entry) => entry.email?.toLowerCase() === normalizedEmail,
  );

  if (index === -1) return null;

  return {
    ranking_position: index + 1,
    torneos: result[index].torneos_count ?? 0,
    categoria_ranking: result[index].nivel ?? null,
    puntos_total: result[index].puntos_total ?? 0,
  };
}

async function getSedesHabituales({ email, supabaseUserId, primarySedeId }) {
  const sedeCounts = {};

  function addSede(sedeId, weight = 1) {
    if (sedeId == null) return;
    const key = String(sedeId);
    sedeCounts[key] = (sedeCounts[key] || 0) + weight;
  }

  if (primarySedeId != null) {
    addSede(primarySedeId, 3);
  }

  if (email) {
    const { data: reservas } = await supabaseAdmin
      .from('reservas')
      .select('sede, sede_id')
      .eq('email', email);

    for (const reserva of reservas || []) {
      if (reserva.sede_id != null) {
        addSede(reserva.sede_id);
      } else if (reserva.sede) {
        const { data: sedeRow } = await supabaseAdmin
          .from('sedes')
          .select('id')
          .eq('nombre', reserva.sede)
          .maybeSingle();
        addSede(sedeRow?.id);
      }
    }
  }

  const joinFilters = [];
  if (email) joinFilters.push(`email.eq."${String(email).replace(/"/g, '\\"')}"`);
  if (supabaseUserId) joinFilters.push(`user_id.eq.${supabaseUserId}`);

  if (joinFilters.length > 0) {
    const { data: joins } = await supabaseAdmin
      .from('partidos_abiertos_jugadores')
      .select('partido_id, partidos_abiertos ( sede_id )')
      .or(joinFilters.join(','));

    (joins || []).forEach((join) => {
      addSede(join.partidos_abiertos?.sede_id);
    });
  }

  const topSedeIds = Object.entries(sedeCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([sedeId]) => parseInt(sedeId, 10))
    .filter((id) => !Number.isNaN(id));

  if (topSedeIds.length === 0) return [];

  const { data: sedes, error } = await supabaseAdmin
    .from('sedes')
    .select('id, nombre, ciudad, provincia, pais')
    .in('id', topSedeIds);

  if (error) throw error;

  const sedeMap = Object.fromEntries((sedes || []).map((sede) => [sede.id, sede]));
  return topSedeIds
    .map((id) => sedeMap[id])
    .filter(Boolean);
}

const JUGADOR_RANKING_TIPOS = new Set(['club', 'nacional', 'fipa']);

function isMissingJugadorRankingsTable(error) {
  const message = String(error?.message ?? '').toLowerCase();
  return (
    error?.code === '42P01'
    || error?.code === 'PGRST205'
    || message.includes('jugador_rankings')
    || message.includes('does not exist')
    || message.includes('could not find the table')
  );
}

function normalizeJugadorRankingRow(row) {
  const tipo = String(row?.tipo ?? '').trim().toLowerCase();
  const posicion = Number(row?.posicion);
  if (!JUGADOR_RANKING_TIPOS.has(tipo) || !Number.isFinite(posicion) || posicion <= 0) {
    return null;
  }

  return {
    tipo,
    deporte: String(row?.deporte ?? '').trim(),
    categoria: String(row?.categoria ?? '').trim(),
    posicion: Math.floor(posicion),
  };
}

async function fetchJugadorRankingsForUserId(userId) {
  if (!userId) return [];

  const { data, error } = await supabaseAdmin
    .from('jugador_rankings')
    .select('tipo, deporte, categoria, posicion')
    .eq('user_id', userId)
    .gt('posicion', 0);

  if (error) {
    if (isMissingJugadorRankingsTable(error)) return [];
    throw error;
  }

  const tipoOrder = { club: 0, nacional: 1, fipa: 2 };
  return (data ?? [])
    .map(normalizeJugadorRankingRow)
    .filter(Boolean)
    .sort((a, b) => {
      const orderDiff = (tipoOrder[a.tipo] ?? 99) - (tipoOrder[b.tipo] ?? 99);
      if (orderDiff !== 0) return orderDiff;
      return a.deporte.localeCompare(b.deporte) || a.categoria.localeCompare(b.categoria);
    });
}

function mapCompaneroHabitualResponse(row) {
  if (!row?.user_id) return null;
  return {
    user_id: row.user_id,
    nombre: row.nombre ?? '',
    apodo: row.apodo ?? null,
    foto_url: row.foto_url ?? null,
    username: row.username ?? null,
  };
}

async function fetchCompaneroHabitualById(companeroId) {
  if (!companeroId) return null;

  const { data, error } = await supabaseAdmin
    .from('jugadores_perfil')
    .select('user_id, nombre, apodo, username, foto_url')
    .eq('user_id', companeroId)
    .maybeSingle();

  if (error) {
    const message = String(error.message ?? '').toLowerCase();
    if (error.code === '42703' || message.includes('companero_habitual')) return null;
    throw error;
  }

  return data ? mapCompaneroHabitualResponse(data) : null;
}

async function countVictoriasForUser({ email, supabaseUserId }) {
  // Placeholder until tournament/partido win aggregation is defined.
  void email;
  void supabaseUserId;
  return 0;
}

async function buildAuthenticatedPerfilPayload(perfil, user, deportes, identidadFicha = null) {
  const userId = perfil.user_id ?? user.id;
  const companero = await fetchCompaneroHabitualById(perfil.companero_habitual_id ?? null);
  const fichaIdentidad = identidadFicha ?? await fetchIdentidadForPerfil(supabaseAdmin, userId);

  return {
    id: perfil.id,
    user_id: perfil.user_id ?? null,
    authenticated_user_id: user.id,
    alias: perfil.alias ?? null,
    whatsapp: perfil.whatsapp ?? null,
    nombre: perfil.nombre ?? '',
    nombre_saludo: perfil.nombre_saludo ?? null,
    apellido: perfil.apellido ?? '',
    telefono: perfil.telefono ?? '',
    nivel: perfil.nivel ?? '',
    lateralidad: perfil.lateralidad ?? '',
    pierna_habil: perfil.pierna_habil ?? '',
    posicion_cancha: perfil.posicion_cancha ?? null,
    pais: perfil.pais ?? '',
    ciudad: perfil.ciudad ?? null,
    email: perfil.email ?? user.email ?? '',
    foto_url: perfil.foto_url ?? null,
    username: perfil.username ?? null,
    apodo: perfil.apodo ?? null,
    tipo_documento: fichaIdentidad.tipo_documento ?? null,
    numero_documento: fichaIdentidad.numero_documento ?? null,
    fecha_nacimiento: fichaIdentidad.fecha_nacimiento ?? null,
    nacionalidad: fichaIdentidad.nacionalidad ?? null,
    genero: fichaIdentidad.genero ?? null,
    companero_habitual_id: perfil.companero_habitual_id ?? null,
    companero_habitual: companero,
    deporte_principal: deportes[0] ?? null,
    deportes,
    xp: perfil.xp ?? 0,
    liga: perfil.liga ?? 'INIT',
  };
}

const jugadorRouter = express.Router();

async function handleGetAuthenticatedPerfil(req, res) {
  try {
    const { user, status, error: authError } = await getAuthenticatedUser(req);
    if (!user) {
      return res.status(status).json({ error: authError });
    }

    const data = await readAuthenticatedPlayerProfile(supabaseAdmin, user);
    if (!data) {
      return res.status(404).json({ error: 'Perfil de jugador no encontrado' });
    }

    const deportes = await resolvePerfilDeportes(data, data.user_id ?? user.id);
    const identidadFicha = await fetchIdentidadForPerfil(supabaseAdmin, data.user_id ?? user.id);
    res.json(await buildAuthenticatedPerfilPayload(data, user, deportes, identidadFicha));
  } catch (err) {
    console.error('❌ Error GET jugador perfil:', err.message);
    sendHttpError(res, err);
  }
}

async function handlePutAuthenticatedPerfil(req, res) {
  try {
    const { user, status, error: authError } = await getAuthenticatedUser(req);
    if (!user) {
      return res.status(status).json({ error: authError });
    }

    const currentPerfil = await readAuthenticatedPlayerProfile(supabaseAdmin, user);
    if (!currentPerfil) {
      return res.status(404).json({ error: 'Perfil de jugador no encontrado' });
    }

    const body = req.body ?? {};
    const {
      nombre,
      apellido,
      telefono,
      nivel,
      lateralidad,
      pierna_habil: piernaHabil,
      posicion_cancha: posicionCancha,
      pais,
      username,
      apodo,
      deportes,
      companero_habitual_id: companeroHabitualId,
    } = body;

    const rawUsername = username ?? null;
    const normalizedUsername =
      rawUsername != null ? String(rawUsername).replace(/^@+/, '').trim() : null;

    const updatePayload = {};

    if (nombre != null) updatePayload.nombre = String(nombre).trim();
    if (apellido != null) updatePayload.apellido = String(apellido).trim();
    if (telefono != null) updatePayload.telefono = telefono;
    if (nivel != null) updatePayload.nivel = nivel;
    if (lateralidad != null) updatePayload.lateralidad = lateralidad;
    if (piernaHabil !== undefined) {
      const foot = String(piernaHabil ?? '').trim().toLowerCase();
      if (foot && !['derecha','izquierda','ambas'].includes(foot)) return res.status(400).json({error:'pierna_habil inválida'});
      updatePayload.pierna_habil = foot || null;
    }
    if (posicionCancha != null) {
      const trimmed = String(posicionCancha).trim();
      updatePayload.posicion_cancha = trimmed || null;
    }
    if (pais != null) updatePayload.pais = pais;
    if (Object.prototype.hasOwnProperty.call(body, 'ciudad')) {
      updatePayload.ciudad = validateCiudad(body.ciudad);
    }
    if (apodo !== undefined && apodo !== '') {
      const trimmedApodo = String(apodo).trim();
      if (trimmedApodo) {
        updatePayload.apodo = trimmedApodo;
      }
    }
    if (normalizedUsername) {
      updatePayload.username = normalizedUsername;
    }
    if (Array.isArray(deportes)) {
      updatePayload.deportes = deportes;
    }
    if (companeroHabitualId !== undefined) {
      if (companeroHabitualId == null || companeroHabitualId === '') {
        updatePayload.companero_habitual_id = null;
      } else if (UUID_REGEX.test(String(companeroHabitualId))) {
        updatePayload.companero_habitual_id = String(companeroHabitualId);
      } else {
        return res.status(400).json({ error: 'companero_habitual_id inválido' });
      }
    }

    let identidadFicha = null;
    if (perfilBodyHasIdentidadFields(body)) {
      const identidadPayload = buildIdentidadUpsertPayloadFromPerfilBody(body);
      if (
        Object.prototype.hasOwnProperty.call(identidadPayload, 'numero_documento')
        && !Object.prototype.hasOwnProperty.call(identidadPayload, 'pais_documento')
      ) {
        const paisDocumentoFallback = resolvePaisDocumentoFallback(body, currentPerfil.pais ?? null);
        if (paisDocumentoFallback != null && paisDocumentoFallback !== '') {
          identidadPayload.pais_documento = paisDocumentoFallback;
        }
      }

      try {
        await upsertIdentidadPropia(supabaseAdmin, user.id, identidadPayload);
      } catch (identidadErr) {
        if (identidadErr.status) {
          return res.status(identidadErr.status).json({
            error: identidadErr.message,
            code: identidadErr.code ?? undefined,
          });
        }
        throw identidadErr;
      }

      identidadFicha = await fetchIdentidadForPerfil(supabaseAdmin, user.id);
    }

    const perfil = Object.keys(updatePayload).length > 0
      ? await updateAuthenticatedPlayerProfile(supabaseAdmin, user, currentPerfil, updatePayload)
      : currentPerfil;

    if (Array.isArray(deportes) && perfil.user_id) {
      await syncJugadorDeportesForUser(perfil.user_id, deportes);
    }

    const resolvedDeportes = await resolvePerfilDeportes(perfil, perfil.user_id ?? user.id);
    if (!identidadFicha) {
      identidadFicha = await fetchIdentidadForPerfil(supabaseAdmin, perfil.user_id ?? user.id);
    }

    console.log(`✓ PUT jugador perfil — user ${user.id}`);
    res.json(await buildAuthenticatedPerfilPayload(perfil, user, resolvedDeportes, identidadFicha));
  } catch (err) {
    console.error('❌ Error PUT jugador perfil:', err.message);
    sendHttpError(res, err);
  }
}

// GET /api/jugador/perfil — Authenticated player profile
jugadorRouter.get('/perfil', handleGetAuthenticatedPerfil);

// PUT /api/jugador/perfil — Update authenticated player profile
jugadorRouter.put('/perfil', handlePutAuthenticatedPerfil);

// GET /api/jugador/nivel-externo?deporte=padel — Player's declared external level.
jugadorRouter.get('/nivel-externo', async (req, res) => {
  try {
    const { user, status, error: authError } = await getAuthenticatedUser(req);
    if (!user) return res.status(status).json({ error: authError });

    const deporte = String(req.query?.deporte ?? 'padel').trim().toLowerCase();
    const { data, error } = await supabaseAdmin
      .from('jugador_nivel_externo')
      .select('deporte, plataforma, puntuacion, categoria_inicial, estado, evidencia_storage_path, created_at, updated_at')
      .eq('user_id', user.id)
      .eq('deporte', deporte)
      .maybeSingle();

    if (error) throw error;
    return res.json({
      declaracion: data
        ? { ...data, evidencia_cargada: Boolean(data.evidencia_storage_path), evidencia_storage_path: undefined }
        : null,
    });
  } catch (err) {
    console.error('❌ Error GET jugador nivel externo:', err.message);
    return sendHttpError(res, err);
  }
});

// PUT /api/jugador/nivel-externo — Save a self-declared starting level.
// It never changes the player's chosen Padbol Match category or blocks enrollment.
jugadorRouter.put('/nivel-externo', async (req, res) => {
  try {
    const { user, status, error: authError } = await getAuthenticatedUser(req);
    if (!user) return res.status(status).json({ error: authError });

    const body = req.body ?? {};
    const deporte = String(body.deporte ?? 'padel').trim().toLowerCase();
    const plataforma = String(body.plataforma ?? '').trim().toLowerCase();
    const puntuacion = String(body.puntuacion ?? '').trim();
    const categoriaInicial = String(body.categoria_inicial ?? '').trim();
    const allowedPlatforms = new Set(['playtomic', 'otra']);

    if (deporte !== 'padel') return res.status(400).json({ error: 'Solo se admite acreditación externa para pádel.' });
    if (!allowedPlatforms.has(plataforma)) return res.status(400).json({ error: 'Plataforma de nivel inválida.' });
    if (!puntuacion || puntuacion.length > 40) return res.status(400).json({ error: 'Ingresá una puntuación o nivel válido.' });
    if (!categoriaInicial || categoriaInicial.length > 40) return res.status(400).json({ error: 'Categoría inicial inválida.' });

    const { data: previous, error: previousError } = await supabaseAdmin
      .from('jugador_nivel_externo')
      .select('evidencia_storage_path')
      .eq('user_id', user.id)
      .eq('deporte', deporte)
      .maybeSingle();
    if (previousError) throw previousError;

    let evidenciaStoragePath = previous?.evidencia_storage_path ?? null;
    if (body.evidencia_base64) {
      const mimeType = String(body.evidencia_mime_type ?? 'image/jpeg').toLowerCase();
      const allowedMimeTypes = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
      if (!allowedMimeTypes.has(mimeType)) return res.status(400).json({ error: 'Formato de captura no soportado.' });

      const imageBuffer = Buffer.from(
        String(body.evidencia_base64).replace(/^data:image\/[\w.+-]+;base64,/, ''),
        'base64',
      );
      if (!imageBuffer.length) return res.status(400).json({ error: 'La captura es inválida.' });
      if (imageBuffer.length > 5 * 1024 * 1024) return res.status(400).json({ error: 'La captura supera el máximo de 5 MB.' });

      const extensionByMimeType = {
        'image/jpeg': 'jpg',
        'image/jpg': 'jpg',
        'image/png': 'png',
        'image/webp': 'webp',
      };
      const normalizedMimeType = mimeType === 'image/jpg' ? 'image/jpeg' : mimeType;
      evidenciaStoragePath = `${user.id}/${deporte}/${Date.now()}.${extensionByMimeType[mimeType]}`;
      const { error: uploadError } = await supabaseAdmin.storage
        .from('nivel-externo-evidencias')
        .upload(evidenciaStoragePath, imageBuffer, {
          contentType: normalizedMimeType,
          upsert: false,
        });
      if (uploadError) throw uploadError;
    }

    const now = new Date().toISOString();
    const { data, error } = await supabaseAdmin
      .from('jugador_nivel_externo')
      .upsert({
        user_id: user.id,
        deporte,
        plataforma,
        puntuacion,
        categoria_inicial: categoriaInicial,
        estado: 'declarado',
        evidencia_storage_path: evidenciaStoragePath,
        updated_at: now,
      }, { onConflict: 'user_id,deporte' })
      .select('deporte, plataforma, puntuacion, categoria_inicial, estado, evidencia_storage_path, created_at, updated_at')
      .single();
    if (error) throw error;

    console.log(`✓ PUT jugador nivel externo — user ${user.id}`);
    return res.json({
      declaracion: { ...data, evidencia_cargada: Boolean(data.evidencia_storage_path), evidencia_storage_path: undefined },
    });
  } catch (err) {
    console.error('❌ Error PUT jugador nivel externo:', err.message);
    return sendHttpError(res, err);
  }
});

// GET /api/jugador/perfiles?user_ids=uuid1,uuid2 — Batch jugadores_perfil for partido slots
jugadorRouter.get('/perfiles', async (req, res) => {
  try {
    const { user, status, error: authError } = await getAuthenticatedUser(req);
    if (!user) {
      return res.status(status).json({ error: authError });
    }

    const userIds = String(req.query.user_ids ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean);

    if (userIds.length === 0) {
      return res.json([]);
    }

    const { data, error } = await supabaseAdmin
      .from('jugadores_perfil')
      .select('user_id, nombre, nombre_saludo, apodo, username, foto_url')
      .in('user_id', userIds);

    if (error) throw error;

    return res.json((data ?? []).map((row) => ({
      user_id: row.user_id,
      nombre: row.nombre ?? null,
      nombre_saludo: row.nombre_saludo ?? null,
      apodo: row.apodo ?? null,
      username: row.username ?? null,
      foto_url: row.foto_url ?? null,
    })));
  } catch (err) {
    console.error('❌ Error GET /api/jugador/perfiles:', err.message);
    return sendHttpError(res, err);
  }
});

// GET /api/jugador/rankings — Authenticated player's earned ranking positions
jugadorRouter.get('/rankings', async (req, res) => {
  try {
    const { user, status, error: authError } = await getAuthenticatedUser(req);
    if (!user) {
      return res.status(status).json({ error: authError });
    }

    let rankings = await fetchJugadorRankingsForUserId(user.id);
    const link=(await fipaClaimStore.links()).find(row=>row.user_id===user.id);
    if(link){const source=await loadOfficialFipaSource();const player=source.players.find(row=>row.source_key===link.source_key);if(player){rankings=rankings.filter(row=>!(row.tipo==='fipa'&&row.deporte==='padbol'));rankings.push({tipo:'fipa',deporte:'padbol',categoria:'oficial',posicion:player.posicion,puntos:player.puntos,ranking_oficial:true});}}
    res.json({ rankings });
  } catch (err) {
    console.error('❌ Error GET /api/jugador/rankings:', err.message);
    sendHttpError(res, err);
  }
});

mountJugadorReputacionRoutes(jugadorRouter, { supabaseAdmin, getAuthenticatedUser });
mountJugadorIdentidadRoutes(jugadorRouter, { supabaseAdmin, getAuthenticatedUser });
mountJugadorHistorialRoutes(jugadorRouter, { supabaseAdmin, getAuthenticatedUser });

const usuariosRouter = express.Router();

// Legacy URL uses the same private installation registry as current clients.
usuariosRouter.post('/push-token', pushTokensRateLimit, async (req, res) => {
  try {
    const { user, status, error: authError } = await getAuthenticatedUser(req);
    if (!user) return res.status(status || 401).json({ error: authError || 'No autorizado' });
    const result = await releaseServices.pushService.registerToken({
      userId: user.id,
      token: req.body?.token ?? req.body?.push_token ?? req.body?.expo_push_token,
      platform: req.body?.platform,
      deviceId: req.body?.deviceId,
      language: req.body?.language,
    });
    return res.status(201).json(result);
  } catch (error) {
    return res.status(error.status || 503).json({ error: error.message, code: error.code });
  }
});

// GET /api/usuarios/check-username?username= — Username availability (case insensitive)
usuariosRouter.get('/check-username', async (req, res) => {
  try {
    const { user, status, error: authError } = await getAuthenticatedUser(req);
    if (!user) {
      return res.status(status).json({ error: authError });
    }

    const username = normalizeHandle(req.query.username);
    if (!username) {
      return res.json({ available: false });
    }

    const result = await isHandleTaken({ supabaseAdmin, handle: username, userId: user.id });
    if (result.error) throw new Error('No se pudo comprobar el alias');
    res.json({ available: !result.taken });
  } catch (err) {
    console.error('❌ Error GET /api/usuarios/check-username:', err.message);
    sendHttpError(res, err);
  }
});

// GET /api/usuarios/buscar?q=&partido_id= — legacy wrapper (shape array)
usuariosRouter.get('/buscar', (req, res) =>
  handleLegacyUsuariosBuscar(req, res, {
    supabaseAdmin,
    getAuthenticatedUser,
    isSolicitudPendienteActiva,
  }));

// GET /api/usuarios/perfil — Current user profile from jugadores_perfil
usuariosRouter.get('/perfil', handleGetAuthenticatedPerfil);

// POST /api/usuarios/perfil — Create or complete jugadores_perfil for authenticated user
usuariosRouter.post('/perfil', async (req, res) => {
  try {
    const { user, status, error: authError } = await getAuthenticatedUser(req);
    if (!user) {
      return res.status(status).json({ error: authError });
    }

    const email = user.email;
    if (!email) {
      return res.status(400).json({ error: 'Usuario sin email' });
    }

    const { nombre, apellido, nivel, username, apodo, deporte, deporte_principal } = req.body ?? {};
    const trimmedNombre = String(nombre ?? '').trim();
    const trimmedApellido = String(apellido ?? '').trim();
    const trimmedNivel = String(nivel ?? '').trim();
    const trimmedApodo = String(apodo ?? '').trim();
    const deporteKey = String(deporte_principal ?? deporte ?? '')
      .trim()
      .toLowerCase();

    const rawUsername = username ?? apodo ?? null;
    const normalizedUsername =
      rawUsername != null ? String(rawUsername).replace(/^@+/, '').trim() : null;

    if (trimmedNombre.length < 2) {
      return res.status(400).json({ error: 'nombre es requerido (mínimo 2 caracteres)' });
    }
    if (!normalizedUsername || normalizedUsername.length < 2) {
      return res.status(400).json({ error: 'username es requerido (mínimo 2 caracteres)' });
    }
    if (normalizedUsername.length > 20) {
      return res.status(400).json({ error: 'username no puede superar 20 caracteres' });
    }
    if (!trimmedNivel) {
      return res.status(400).json({ error: 'nivel es requerido' });
    }
    if (!deporteKey) {
      return res.status(400).json({ error: 'deporte_principal es requerido' });
    }

    const filters = buildUserEmailOrIdFilters(user, {
      emailField: 'email',
      userIdFields: ['user_id'],
    });

    if (filters.length === 0) {
      return res.status(400).json({ error: 'Usuario sin identificador válido' });
    }

    const { data: existingRows, error: existingError } = await supabaseAdmin
      .from('jugadores_perfil')
      .select('id, email, user_id')
      .or(filters.join(','))
      .limit(1);

    if (existingError) throw existingError;

    const profilePayload = {
      nombre: trimmedNombre,
      apellido: trimmedApellido || null,
      nivel: trimmedNivel,
      email,
      user_id: user.id,
    };

    if (normalizedUsername) {
      profilePayload.username = normalizedUsername;
    }
    if (trimmedApodo) {
      profilePayload.apodo = trimmedApodo;
    }

    let perfil = null;

    if (existingRows?.length) {
      const { data, error } = await supabaseAdmin
        .from('jugadores_perfil')
        .update(profilePayload)
        .eq('id', existingRows[0].id)
        .select('nombre, apellido, telefono, nivel, lateralidad, pais, email, foto_url, username, apodo, user_id, deportes');

      if (error) throw error;
      perfil = data?.[0] ?? null;
    } else {
      const { data, error } = await supabaseAdmin
        .from('jugadores_perfil')
        .insert(profilePayload)
        .select('nombre, apellido, telefono, nivel, lateralidad, pais, email, foto_url, username, apodo, user_id, deportes');

      if (error) throw error;
      perfil = data?.[0] ?? null;
    }

    if (!perfil) {
      return res.status(500).json({ error: 'No se pudo guardar el perfil' });
    }

    await supabaseAdmin.from('jugador_deportes').delete().eq('user_id', user.id);
    const { error: deporteError } = await supabaseAdmin
      .from('jugador_deportes')
      .insert({ user_id: user.id, deporte: deporteKey });

    if (deporteError) {
      console.warn('⚠️ jugador_deportes insert:', deporteError.message);
    }

    const deportes = [deporteKey];

    console.log(`✓ POST /api/usuarios/perfil — user ${user.id}`);
    res.status(existingRows?.length ? 200 : 201).json({
      nombre: perfil.nombre ?? '',
      telefono: perfil.telefono ?? '',
      nivel: perfil.nivel ?? '',
      apellido: perfil.apellido ?? '',
      lateralidad: perfil.lateralidad ?? '',
      pais: perfil.pais ?? '',
      email: perfil.email ?? email,
      foto_url: perfil.foto_url ?? null,
      username: perfil.username ?? null,
      apodo: perfil.apodo ?? null,
      deporte_principal: deportes[0] ?? null,
      deportes,
    });
  } catch (err) {
    console.error('❌ Error POST /api/usuarios/perfil:', err.message);
    sendHttpError(res, err);
  }
});

// PUT /api/usuarios/perfil — Update jugadores_perfil for authenticated user
usuariosRouter.put('/perfil', handlePutAuthenticatedPerfil);

mountAccountDeletionRoutes(usuariosRouter, {
  requestDeletion: releaseServices.accountDeletionHandler,
  supabaseAdmin,
  getAuthenticatedUser,
});

// POST /api/usuarios/foto-perfil — Upload profile photo to Supabase Storage
usuariosRouter.post('/foto-perfil', async (req, res) => {
  try {
    const { user, status, error: authError } = req.profilePhotoUser ? { user: req.profilePhotoUser } : await getAuthenticatedUser(req);
    if (!user) {
      return res.status(status).json({ error: authError });
    }

    const currentPerfil = await readAuthenticatedPlayerProfile(supabaseAdmin, user);
    if (!currentPerfil) {
      return res.status(404).json({ error: 'Perfil de jugador no encontrado' });
    }

    const parsed = decodeProfilePhoto(req.body || {});
    if (parsed.error) return res.status(parsed.error.status).json({ error: parsed.error.error, code: parsed.error.code });
    const { mime: normalizedMime, buffer } = parsed;

    const filePath = `${user.id}/${randomUUID()}.jpg`;
    const { error: uploadError } = await supabaseAdmin.storage
      .from('fotos-perfil')
      .upload(filePath, buffer, {
        contentType: 'image/jpeg',
        upsert: false,
      });

    if (uploadError) throw uploadError;

    const { data: publicUrlData } = supabaseAdmin.storage
      .from('fotos-perfil')
      .getPublicUrl(filePath);

    const foto_url = publicUrlData?.publicUrl;
    if (!foto_url) throw Object.assign(new Error('PROFILE_PHOTO_URL_UNAVAILABLE'), { status: 502 });

    const updated = await updateAuthenticatedPlayerProfile(supabaseAdmin, user, currentPerfil, { foto_url });
    if (updated.foto_url !== foto_url) {
      throw Object.assign(new Error('PROFILE_PHOTO_WRITE_CONFLICT'), { status: 409 });
    }

    console.log(`✓ POST /api/usuarios/foto-perfil — user ${user.id}`);
    res.json({ foto_url });
  } catch (err) {
    console.error('❌ Error POST /api/usuarios/foto-perfil:', err.message);
    sendHttpError(res, err);
  }
});

// GET /api/usuarios/perfil-publico/:identifier — alias público (ver mountJugadorPerfilPublicoRoutes)

mountJugadorPerfilPublicoRoutes(app, { pgPool, jugadorRouter, usuariosRouter });

app.use('/api/usuarios', usuariosRouter);
app.use('/api/jugador', jugadorRouter);

// ===== CHECKIN =====
const checkinRouter = express.Router();

// POST /api/checkin/verificar — Verify QR and mark reservation check-in
checkinRouter.post('/verificar', async (req, res) => {
  try {
    if(qaCheckinLegacyDisabled(runtime,process.env))return res.status(410).json({code:'CHECKIN_QA_LEGACY_DISABLED'});
    const { user, status, error: authError } = await getAuthenticatedUser(req);
    if (!user) {
      return res.status(status).json({ error: authError });
    }

    const { qr_code, sede_id } = req.body;
    if (!qr_code || sede_id == null) {
      return res.status(400).json({ error: 'qr_code y sede_id son requeridos' });
    }

    const qrData = parseCheckinQrCode(qr_code);
    if (!qrData) {
      return res.status(400).json({ error: 'QR inválido: no se pudo interpretar el código' });
    }

    const { reserva_id, user_id: qrUserId, sede_id: qrSedeId, fecha: qrFecha } = qrData;

    if (!reserva_id) {
      return res.status(400).json({ error: 'QR inválido: falta reserva_id' });
    }

    if (qrSedeId != null && Number(qrSedeId) !== Number(sede_id)) {
      return res.status(400).json({ error: 'El QR no corresponde a la sede indicada' });
    }

    const { data: reserva, error: fetchErr } = await supabaseAdmin
      .from('reservas')
      .select('*')
      .eq('id', reserva_id)
      .maybeSingle();

    if (fetchErr) throw fetchErr;
    if (!reserva) {
      return res.status(404).json({ error: 'Reserva no encontrada' });
    }

    const sedeMatches = await reservaMatchesSedeId(reserva, sede_id);
    if (!sedeMatches) {
      return res.status(400).json({ error: 'La reserva no pertenece a esta sede' });
    }

    if (!reservaBelongsToUser(reserva, user, qrUserId)) {
      return res.status(403).json({ error: 'La reserva no pertenece al usuario autenticado' });
    }

    const today = getTodayArgentinaDate();
    const reservaFecha = String(reserva.fecha).slice(0, 10);
    if (reservaFecha !== today) {
      return res.status(400).json({ error: 'El check-in solo está disponible el día de la reserva' });
    }

    if (qrFecha && String(qrFecha).slice(0, 10) !== reservaFecha) {
      return res.status(400).json({ error: 'La fecha del QR no coincide con la reserva' });
    }

    const allowedStates = ['confirmada'];
    if (!allowedStates.includes(reserva.estado)) {
      return res.status(400).json({
        error: `Estado de reserva no válido para check-in: ${reserva.estado ?? 'desconocido'}`,
      });
    }

    if (reserva.checkin_realizado) {
      return res.status(409).json({ error: 'El check-in ya fue realizado para esta reserva' });
    }

    const checkinAt = new Date().toISOString();
    const { error: updateErr } = await supabaseAdmin
      .from('reservas')
      .update({
        checkin_realizado: true,
        checkin_at: checkinAt,
      })
      .eq('id', reserva_id);

    if (updateErr) throw updateErr;

    const sedeNombre = await getSedeNombre(reserva, sede_id);

    console.log(`✓ POST /api/checkin/verificar — reserva ${reserva_id} check-in OK`);
    res.json({
      success: true,
      cancha: reserva.cancha,
      cancha_asignada: reserva.cancha,
      hora: reserva.hora,
      sede: sedeNombre,
    });
  } catch (err) {
    console.error('❌ Error POST /api/checkin/verificar:', err.message);
    sendHttpError(res, err);
  }
});

app.use('/api/checkin', checkinRouter);

await registerJefe26QaModules({ app, pool: pgPool, supabaseAdmin, authUserFromBearer,
  numberCourts: clasesCanchasConNumeroReserva,
  serviceRoleConfigured: Boolean(SUPABASE_SERVICE_ROLE_KEY), runtime });

app.use((_req, res) => {
  res.status(404).json({ ok: false, error: 'Ruta no encontrada' });
});

app.use((err, _req, res, _next) => {
  logServerError('Error no capturado', err);
  if (!res.headersSent) {
    const { status, body } = buildClientErrorPayload(err);
    res.status(status).json(body);
  }
});

(async () => {
  await verifyPgPoolConnection();
  httpServer.listen(PORT, () => {
    void runWhatsappMetaQaStartupCheck();
    console.log(`🚀 Padbol Match API running on port ${PORT}`);
    console.log('✅ Rutas rol: GET /api/auth/mi-rol');
    console.log('✅ Rutas rol: GET /api/usuarios/mi-rol');
    console.log(`📊 Supabase: ${SUPABASE_URL}`);
    console.log('🔑 Supabase env:', {
      SUPABASE_KEY: envConfigured('SUPABASE_KEY'),
      SUPABASE_SERVICE_ROLE_KEY: envConfigured('SUPABASE_SERVICE_ROLE_KEY'),
    });
    console.log(`🛡️ Rate limits: ${isRateLimitDisabled() ? 'disabled' : 'enabled'} (webhooks sin límite)`);
    console.log(`💬 Twilio WhatsApp: whatsapp:+14155238886`);
    console.log('Hub endpoint ready: GET /api/hub/imagenes');
    console.log('✅ Webhook MP: POST/GET /api/webhooks/mercadopago');
    console.log('✅ Webhook Stripe: POST/GET /api/webhooks/stripe');
    console.log('✅ Retorno Stripe (solo lectura): GET/POST /api/pago-exitoso-stripe');
    console.log('✅ Retorno MP JSON: GET/POST /api/pago-exitoso');
    console.log('✅ QR reserva: POST /api/reservas/:id/generar-qr');
    console.log('✅ Perfil público: GET /api/jugador/perfil-publico/:userId');
    console.log('✅ Historial unificado: GET /api/jugador/historial');
    console.log('✅ Torneos: GET /api/torneos/finalizados');
    console.log('✅ Ranking FIPA: GET /api/fipa/rankings/oficial');
    console.log('✅ Push: POST /api/push-tokens, POST /api/push/send');
    console.log('✅ XP ARENA: GET /api/xp/mi-xp, GET /api/xp/historial');
    console.log('✅ Partidos: POST /api/partidos/:id/resultado');
    console.log('✅ Arena: POST /api/arena/logros');
    console.log('✅ Logros premios: GET /api/logros-premios/:sede_id, POST/DELETE /api/admin/logros-premios');
    console.log('✅ Ligas premios: GET /api/ligas-premios/:sede_id, POST/DELETE /api/admin/ligas-premios');
    console.log('✅ Rangos ARENA: GET /api/rangos/mi-rango');
    console.log('✅ PadCoins V1: GET /api/padcoins/mi-saldo, GET /api/padcoins/historial, GET /api/padcoins/mis-canjes');
    console.log('✅ PadCoins admin: POST /api/admin/padcoins/ajuste');
    console.log('✅ PadCoins reportes: GET /api/admin/padcoins-reportes/{resumen,movimientos,canjes,jugadores}(+.csv)');
    console.log('✅ PadCoins super admin: GET/PUT /api/admin/padcoins-config');
    console.log('✅ PadCoins sedes: GET/PUT /api/admin/padcoins-sedes-config');
    console.log('✅ Premios canjeables: GET /api/premios-canjeables, POST /api/premios-canjeables/:id/canjear, admin CRUD /api/admin/premios-canjeables');
    console.log('✅ PadCoins canjes admin: GET /api/admin/padcoins-canjes, POST entregar/cancelar');
    console.log('✅ Admin: GET /api/admin/reservas-diagnostico');
    console.log('✅ Admin/cron: POST /api/reservas/cleanup-expired-holds');
    console.log('✅ Extras sede: GET /api/sedes/:id/extras-admin + CRUD /api/sedes/:id/extras');
    console.log('✅ Torneo interés: POST/DELETE /api/sedes/:id/torneo-interes, GET /api/admin/sedes/:id/torneo-interes');
    console.log('✅ Lista espera general: POST/DELETE/GET check /api/lista-espera-general, GET /api/admin/lista-espera-general/:sede_id');
    console.log(`✅ Fotos sede: POST /api/sedes/:id/fotos (máx. ${20} por sede)`);
    console.log('✅ Scoreboard: POST/GET /api/scoreboard/partidos, WebSocket scoreboard:update');
    console.log('✅ Torneos: POST /api/torneos/:id/generar-scoreboards');
    console.log('✅ Torneos: POST /api/torneos/:torneoId/partidos/:partidoId/resultado');
    console.log('✅ Torneos: GET /api/torneos/:torneoId/permisos');
  });
})();
