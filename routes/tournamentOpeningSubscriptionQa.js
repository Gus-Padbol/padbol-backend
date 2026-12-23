import {torneosPlayerEnvironment, wrapTorneosPlayerResponse} from '../lib/torneos/torneosPlayerProductionPort.js';
import {assertOpeningSubscriptionQa,createTournamentOpeningSubscriptionQaStore} from '../lib/torneos/tournamentOpeningSubscriptionQa.js';

const OWN = 'No pudimos verificar tu suscripción a la apertura.';
const fail = (res, error) => {
  const status = Number(error?.status) === 400 || Number(error?.status) === 401 || Number(error?.status) === 404 || Number(error?.status) === 409
    ? Number(error.status) : 503;
  return res.status(status).json({ok: false, code: error?.code || 'OPENING_SUBSCRIPTION_UNAVAILABLE', error: error?.status ? OWN : 'No se pudo consultar la apertura del torneo.'});
};

export function mountTournamentOpeningSubscriptionQa(app, {pool, runtime, getAuthenticatedUser, getAudience, env = process.env}) {
  const portEnvironment = torneosPlayerEnvironment(runtime, env);
  const store = createTournamentOpeningSubscriptionQaStore({pool, runtime, env});
  if (!store) return false;
  const auth = async req => {
    const result = await getAuthenticatedUser(req);
    if (!result?.user?.id) throw Object.assign(new Error('AUTH_REQUIRED'), {status: 401, code: 'AUTH_REQUIRED'});
    return result.user;
  };
  const handler = method => async (req, res) => {
    try {
      assertOpeningSubscriptionQa(runtime, env);
      const user = await auth(req);
      const audience = getAudience ? await getAudience(req) : {user};
      const output = method === 'GET'
        ? await store.read({torneoId: req.params?.id, user, audience})
        : await store.update({torneoId: req.params?.id, user, audience, body: req.body});
      res.set('Cache-Control', 'private, no-store');
      return res.json(wrapTorneosPlayerResponse(portEnvironment, output));
    } catch (error) {
      return fail(res, error);
    }
  };
  app.get('/api/torneos/:id/apertura-qa/suscripcion', handler('GET'));
  app.put('/api/torneos/:id/apertura-qa/suscripcion', handler('PUT'));
  return true;
}
