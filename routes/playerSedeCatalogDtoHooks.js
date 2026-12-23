import { portEnvironment } from '../lib/playerSedePortRuntime.js';
import { wrapPortResponse } from '../lib/playerSedePortDto.js';
import { decoratePlayerTournamentPresentation } from '../lib/torneos/playerTournamentPresentation.js';
import { decorateTournamentCardSummaries } from '../lib/torneos/tournamentCardSummary.js';
import { readOwnTournamentCatalogIds } from '../lib/torneos/playerOwnedTournamentCatalog.js';
import { TORNEO_PUBLIC_SELECT, mapTorneoPublicRow } from '../lib/dto/legacyPublic.js';
import { canReadQaCatalogRow } from '../lib/qaCatalogVisibility.js';
import { canReadPublicTournamentCatalogRow } from '../lib/torneos/tournamentCatalogVisibility.js';

const LIST_PATH = /^\/api\/torneos\/?$/;
const DETAIL_PATH = /^\/api\/torneos\/[1-9][0-9]*\/?$/;
const MINE_PATH = /^\/api\/torneos\/mis-inscripciones\/?$/;
const ADMIN_PATH = /^\/api\/admin\/sedes\/[1-9][0-9]*\/torneos\/?$/;
const WRITE_POST_PATH = /^\/api\/torneos\/?$/;
const WRITE_PUT_PATH = /^\/api\/torneos\/[1-9][0-9]*\/?$/;

function classify(req) {
  const method = String(req?.method || '').toUpperCase();
  const path = String(req?.path || (req?.url || '').split('?')[0] || '');
  if (method === 'POST' && WRITE_POST_PATH.test(path)) return 'write';
  if (method === 'PUT' && WRITE_PUT_PATH.test(path)) return 'write';
  if (method !== 'GET') return null;
  if (LIST_PATH.test(path)) return 'list';
  if (DETAIL_PATH.test(path)) return 'detail';
  if (MINE_PATH.test(path)) return 'mine';
  if (ADMIN_PATH.test(path)) return 'admin';
  return null;
}

/** Neutral catalogue/detail DTO with QA-3f97 decoration and real own-catalog scope. */
export function mountPlayerSedeCatalogDtoHooks(app, {
  env = process.env, runtime, pool, supabaseAdmin, getAuthenticatedUser,
  qaCatalogAudience, registrationWindowService = null,
} = {}) {
  const environment = portEnvironment(runtime, env);
  if (environment !== 'production' && environment !== 'qa') return false;
  const project = body => Array.isArray(body)
    ? body.map(item => wrapPortResponse(environment, item))
    : wrapPortResponse(environment, body);
  const decorateRows = async rows => {
    const presented = await decoratePlayerTournamentPresentation(rows, { pool, runtime, env });
    const summarized = await decorateTournamentCardSummaries(presented, { pool });
    return registrationWindowService ? await registrationWindowService.decorate(summarized) : summarized;
  };
  const decorateSummaryRows = async rows => {
    const summarized = await decorateTournamentCardSummaries(rows, { pool });
    return registrationWindowService ? await registrationWindowService.decorate(summarized) : summarized;
  };
  const decorateMine = async (req, rows) => {
    let combined = Array.isArray(rows) ? rows : [];
    try {
      const auth = await getAuthenticatedUser(req);
      if (auth?.user?.id) {
        const audience = await qaCatalogAudience(req);
        const ownIds = await readOwnTournamentCatalogIds(pool, auth.user);
        if (ownIds.length) {
          const owned = await supabaseAdmin.from('torneos').select(`${TORNEO_PUBLIC_SELECT},es_prueba`).in('id', ownIds);
          if (owned.error) throw owned.error;
          const ownRows = (owned.data || [])
            .filter(row => canReadQaCatalogRow(row, audience))
            .filter(row => canReadPublicTournamentCatalogRow(row, audience))
            .map(mapTorneoPublicRow);
          const merged = new Map(combined.map(row => [Number(row.id), row]));
          for (const row of ownRows) merged.set(Number(row.id), row);
          combined = [...merged.values()];
        }
      }
    } catch { /* Keep the already-authorized legacy readback; decoration is best-effort. */ }
    return decorateSummaryRows(combined);
  };
  app.use((req, res, next) => {
    const kind = classify(req);
    if (!kind) return next();
    const originalJson = res.json.bind(res);
    res.json = body => {
      const run = async () => {
        let value = body;
        if (res.statusCode < 400) {
          if (kind === 'list') value = await decorateRows(Array.isArray(value) ? value : []);
          else if (kind === 'detail') value = Array.isArray(value) ? value : (await decorateRows([value]))[0];
          else if (kind === 'mine') value = await decorateMine(req, value);
          else if (kind === 'admin') value = await decorateSummaryRows(Array.isArray(value) ? value : []);
          value = project(value);
        }
        originalJson(value);
      };
      run().catch(() => originalJson(project(body)));
      return res;
    };
    next();
  });
  return true;
}
export { classify as isCatalogRead };
