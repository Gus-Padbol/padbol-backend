import {playerScoreboardPolicyRequired,readPlayerScoreboardPolicyQa,upsertPlayerScoreboardConfigQa} from '../lib/playerScoreboardPolicyQa.js';
import {releasePreparedReservaScoreboard,releaseCompletedReservaScoreboard} from '../lib/reservaScoreboardPreparedRelease.js';
import {assertReservaScoreboardDue} from '../lib/reservaScoreboardTime.js';
import {sedeOperationAuditEnabled,boundedPublicName} from '../lib/sedeOperationAudit.js';
export const COLORES = Object.freeze(['#4f7cff','#ff4d4d','#2fc58a','#f5c24b','#9b7bff','#f97a3d','#e8e8ea','#5b5b63']);
const TEAM_KEYS = new Set(['nombre','jugadores','color']);
const RULE_KEYS = new Set(['sets','games','dif2','tb','third']);
const CONFIG_KEYS = new Set(['version','equipos','reglas','fallback_ab']);
const BAD = (code, status = 400) => Object.assign(new Error(code), { code, status });

function text(value, max, label) {
  if (typeof value !== 'string') throw BAD(`CONFIG_${label}_INVALIDO`);
  const out = value.normalize('NFC').replace(/\s+/gu, ' ').trim();
  if (out.length > max) throw BAD(`CONFIG_${label}_INVALIDO`);
  return out;
}

/** Valida y normaliza; el owner y el scope NUNCA salen del body. */
export function normalizarConfigReserva(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw BAD('CONFIG_INVALIDA');
  for (const key of Object.keys(raw)) if (!CONFIG_KEYS.has(key)) throw BAD('CONFIG_CLAVE_INVALIDA');
  if (raw.version != null && raw.version !== 1) throw BAD('CONFIG_VERSION_INVALIDA');
  if (!Array.isArray(raw.equipos) || raw.equipos.length !== 2) throw BAD('CONFIG_EQUIPOS_INVALIDOS');
  if (raw.fallback_ab != null && typeof raw.fallback_ab !== 'boolean') throw BAD('CONFIG_FALLBACK_INVALIDO');
  let fallback = raw.fallback_ab === true;
  const equipos = raw.equipos.map((team, i) => {
    if (!team || typeof team !== 'object' || Array.isArray(team)) throw BAD('CONFIG_EQUIPO_INVALIDO');
    for (const key of Object.keys(team)) if (!TEAM_KEYS.has(key)) throw BAD('CONFIG_EQUIPO_CLAVE_INVALIDA');
    let nombre = text(team.nombre ?? '', 40, 'EQUIPO');
    if (!nombre) { nombre = i === 0 ? 'Equipo A' : 'Equipo B'; fallback = true; }
    if (!Array.isArray(team.jugadores) || team.jugadores.length !== 2) throw BAD('CONFIG_JUGADORES_INVALIDOS');
    const jugadores = team.jugadores.map((name, j) => {
      const n = text(name ?? '', 40, 'JUGADOR');
      if (!n) { fallback = true; return `Jugador ${j + 1}`; }
      return n;
    });
    const color = String(team.color ?? '').trim().toLowerCase();
    if (!COLORES.includes(color)) throw BAD('CONFIG_COLOR_INVALIDO');
    return { nombre, jugadores, color };
  });
  const rules = raw.reglas;
  if (!rules || typeof rules !== 'object' || Array.isArray(rules)) throw BAD('CONFIG_REGLAS_INVALIDAS');
  for (const key of Object.keys(rules)) if (!RULE_KEYS.has(key)) throw BAD('CONFIG_REGLA_CLAVE_INVALIDA');
  if (![1, 3].includes(rules.sets)) throw BAD('CONFIG_SETS_INVALIDO');
  if (rules.games !== 6) throw BAD('CONFIG_GAMES_INVALIDO');
  if (typeof rules.dif2 !== 'boolean' || typeof rules.tb !== 'boolean') throw BAD('CONFIG_BOOLEANOS_INVALIDOS');
  if (!rules.dif2 && rules.tb) throw BAD('CONFIG_TIEBREAK_INVALIDO');
  if (!['stb', 'set'].includes(rules.third)) throw BAD('CONFIG_TERCER_SET_INVALIDO');
  return { version: 1, equipos, reglas: { sets: rules.sets, games: 6, dif2: rules.dif2, tb: rules.tb, third: rules.third }, fallback_ab: fallback };
}

const json = (res, status, body) => res.status(status).json(body);
const noStore = res => { res.set?.('Cache-Control', 'no-store'); };

export function mountReservaScoreboardConfigRoutes({ app, getAuthenticatedUser, supabaseAdmin, resolveAdminRole, pool, now = () => new Date(), env = process.env } = {}) {
  if (!app || typeof getAuthenticatedUser !== 'function' || !supabaseAdmin) throw new TypeError('dependencias requeridas');
  const adminFor = async (user, sedeId) => {
    if (typeof resolveAdminRole !== 'function') return false;
    try { const role = await resolveAdminRole(user); return role?.rol === 'super_admin' || ((role?.rol === 'admin_club' || role?.rol === 'admin_sede') && Number(role.sede_id) === Number(sedeId)); } catch { return false; }
  };
  const loadReserva = async id => {
    const { data, error } = await supabaseAdmin.from('reservas').select('id,user_id,sede_id,cancha,estado,fecha,hora,hora_inicio').eq('id', id).maybeSingle();
    if (error) throw error;
    return data || null;
  };
  const loadConfig = async id => {
    const { data, error } = await supabaseAdmin.from('reserva_scoreboard_config').select('reserva_id,owner_user_id,config,revision,fallback_ab,frozen_at,opened_scoreboard_id,updated_at').eq('reserva_id', id).maybeSingle();
    if (error) throw error;
    return data || null;
  };
  // Optional attribution only; missing/ambiguous profile never invents an author.
  const configuredBy = async (row, reserva) => {
    const uid = String(row?.owner_user_id || '').trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uid)
        || uid.toLowerCase() !== String(reserva?.user_id || '').toLowerCase()
        || String(row?.reserva_id) !== String(reserva?.id)
        || !Number.isSafeInteger(row?.revision) || row.revision < 1
        || row.fallback_ab !== false || row.config?.fallback_ab === true) return null;
    try {
      // Same canonical user_id relation and duplicate guard as authenticatedPlayerProfile.
      const result = await supabaseAdmin.from('jugadores_perfil')
        .select('user_id,nombre,apellido').eq('user_id', uid).limit(2);
      if (result.error || !Array.isArray(result.data) || result.data.length !== 1) return null;
      const profile = result.data[0];
      if (String(profile?.user_id || '').toLowerCase() !== uid.toLowerCase()
          || typeof profile.nombre !== 'string' || (profile.apellido != null && typeof profile.apellido !== 'string')) return null;
      const nombre = profile.nombre.normalize('NFC').replace(/\s+/gu, ' ').trim();
      const apellido = String(profile.apellido || '').normalize('NFC').replace(/\s+/gu, ' ').trim();
      const displayName = [nombre, apellido].filter(Boolean).join(' ');
      if (!nombre || displayName.length > 120) return null;
      return { display_name: displayName };
    } catch { return null; }
  };
  const policyProjection=async sedeId=>{
    if(!playerScoreboardPolicyRequired(env))return {};
    try{const policy=await readPlayerScoreboardPolicyQa(pool,sedeId,{env});return {player_configuration_enabled:policy.enabled,player_configuration_policy_available:true};}
    catch{return {player_configuration_enabled:false,player_configuration_policy_available:false};}
  };
  const fallback = () => ({ version: 1, fallback_ab: true, equipos: [{ nombre: 'Equipo A', jugadores: ['Jugador 1', 'Jugador 2'], color: COLORES[0] }, { nombre: 'Equipo B', jugadores: ['Jugador 1', 'Jugador 2'], color: COLORES[1] }], reglas: { sets: 3, games: 6, dif2: true, tb: true, third: 'stb' } });

  app.get('/api/reservas/:id/scoreboard-config', async (req, res) => {
    noStore(res);
    try {
      const auth = await getAuthenticatedUser(req);
      if (!auth?.user) return json(res, 401, { error: 'No autorizado' });
      const id = Number(req.params.id);
      if (!Number.isSafeInteger(id) || id < 1) return json(res, 404, { error: 'No encontrada' });
      const reserva = await loadReserva(id);
      if (!reserva) return json(res, 404, { error: 'No encontrada' });
      const owner = String(reserva.user_id || '') === String(auth.user.id || '');
      const admin = !owner && await adminFor(auth.user, reserva.sede_id);
      if (!owner && !admin) return json(res, 404, { error: 'No encontrada' });
      const row = await loadConfig(id);
      const policy=await policyProjection(reserva.sede_id);
      if (!row) return json(res, 200, { ...policy, reserva_id: id, config: fallback(), revision: 0, fallback_ab: true, frozen: false, opened_scoreboard_id: null, configured_by: null });
      const configured_by = await configuredBy(row, reserva);
      return json(res, 200, { ...policy, reserva_id: id, config: row.config, revision: row.revision, owner_user_id: row.owner_user_id, fallback_ab: row.fallback_ab, frozen: Boolean(row.frozen_at || row.opened_scoreboard_id), opened_scoreboard_id: row.opened_scoreboard_id || null, configured_by });
    } catch { return json(res, 503, { error: 'No disponible' }); }
  });

  app.put('/api/reservas/:id/scoreboard-config', async (req, res) => {
    noStore(res);
    try {
      const auth = await getAuthenticatedUser(req);
      if (!auth?.user) return json(res, 401, { error: 'No autorizado' });
      const id = Number(req.params.id);
      if (!Number.isSafeInteger(id) || id < 1) return json(res, 404, { error: 'No encontrada' });
      const reserva = await loadReserva(id);
      if (!reserva || String(reserva.user_id || '') !== String(auth.user.id || '')) return json(res, 404, { error: 'No encontrada' });
      const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : null;
      if (!body || Object.keys(body).some(k => !['config', 'expected_revision'].includes(k))) return json(res, 400, { error: 'Solicitud inválida' });
      if (!Number.isSafeInteger(body.expected_revision) || body.expected_revision < 0) return json(res, 400, { error: 'expected_revision inválido' });
      const config = normalizarConfigReserva(body.config);
      const {data,error}=playerScoreboardPolicyRequired(env)
        ? {data:await upsertPlayerScoreboardConfigQa(pool,{reservaId:id,ownerId:auth.user.id,config,expectedRevision:body.expected_revision,env}),error:null}
        : await supabaseAdmin.rpc('reserva_scoreboard_config_upsert', { p_reserva_id: id, p_owner_user_id: auth.user.id, p_config: config, p_expected_revision: body.expected_revision });
      if (error) throw error;
      if (data?.status === 'not_found') return json(res, 404, { error: 'No encontrada' });
      if (data?.status === 'conflict') return json(res, 409, { error: 'Revisión desactualizada', revision: data.revision });
      if (data?.status === 'blocked') return json(res, 409, { error: data.code });
      if (data?.status === 'invalid') return json(res, 400, { error: data.code });
      if (data?.status !== 'ok') return json(res, 503, { error: 'No disponible' });
      return json(res, 200, { ...data, reserva_id: id });
    } catch (error) {
      if (error?.status) return json(res, error.status, { error: error.code || 'Solicitud inválida', ...(error.code==='PLAYER_SCOREBOARD_DISABLED'?{code:error.code}:{}) });
      return json(res, 503, { error: 'No disponible' });
    }
  });

  app.post('/api/reservas/:id/scoreboard-release-completed',async(req,res)=>{
    noStore(res);
    try{
      const auth=await getAuthenticatedUser(req);if(!auth?.user)return json(res,401,{error:'No autorizado'});
      const id=Number(req.params.id);if(!Number.isSafeInteger(id)||id<1)return json(res,404,{error:'No encontrada'});
      const r=await loadReserva(id);if(!r||!await adminFor(auth.user,r.sede_id))return json(res,404,{error:'No encontrada'});
      const b=req.body;
      if(!b||Object.keys(b).some(k=>!['scoreboard_id','expected_updated_at'].includes(k))||!/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(b.scoreboard_id||'')||typeof b.expected_updated_at!=='string'||!Number.isFinite(Date.parse(b.expected_updated_at)))return json(res,400,{error:'Solicitud inválida'});
      return json(res,200,await releaseCompletedReservaScoreboard(pool,{reservaId:id,actorId:auth.user.id,scoreboardId:b.scoreboard_id,expectedUpdatedAt:b.expected_updated_at}));
    }catch(e){return json(res,[403,404,409].includes(e?.status)?e.status:503,{error:e?.status?e.message:'No disponible'});}
  });

  app.post('/api/reservas/:id/scoreboard-release-prepared',async(req,res)=>{
    noStore(res);
    try{
      const auth=await getAuthenticatedUser(req);if(!auth?.user)return json(res,401,{error:'No autorizado'});
      const id=Number(req.params.id);if(!Number.isSafeInteger(id)||id<1)return json(res,404,{error:'No encontrada'});
      const row=await loadReserva(id);if(!row||!await adminFor(auth.user,row.sede_id))return json(res,404,{error:'No encontrada'});
      const body=req.body;if(!body||Object.keys(body).some(k=>k!=='expected_revision')||!Number.isSafeInteger(body.expected_revision)||body.expected_revision<0)return json(res,400,{error:'Solicitud inválida'});
      return json(res,200,await releasePreparedReservaScoreboard(pool,{reservaId:id,actorId:auth.user.id,expectedRevision:body.expected_revision}));
    }catch(e){return json(res,e.status||503,{error:e.status?e.message:'No disponible'});}
  });

  app.post('/api/reservas/:id/scoreboard-open', async (req, res) => {
    noStore(res);
    try {
      const auth = await getAuthenticatedUser(req);
      if (!auth?.user) return json(res, 401, { error: 'No autorizado' });
      const id = Number(req.params.id);
      if (!Number.isSafeInteger(id) || id < 1) return json(res, 404, { error: 'No encontrada' });
      const reserva = await loadReserva(id);
      if (!reserva) return json(res, 404, { error: 'No encontrada' });
      if (!await adminFor(auth.user, reserva.sede_id)) return json(res, 404, { error: 'No encontrada' });
      const expected = req.body?.expected_revision;
      if (!Number.isSafeInteger(expected) || expected < 0) return json(res, 400, { error: 'expected_revision inválido' });
      await assertReservaScoreboardDue(supabaseAdmin,reserva,{reservation:true,now:now()});
      const auditEnabled=sedeOperationAuditEnabled(env);
      const role = auditEnabled && typeof resolveAdminRole === 'function' ? await resolveAdminRole(auth.user) : null;
      if(auditEnabled&&!role?.rol)throw Object.assign(new Error('AUDIT_AUTH_CONTEXT_UNAVAILABLE'),{status:503});
      const auditContext = ['admin_club','super_admin'].includes(role?.rol) && sedeOperationAuditEnabled(env)
        ? { actor_id: auth.user.id, actor_name: boundedPublicName(auth.user), accion: 'scoreboard:reserva:open' }
        : null;
      const rpcName = auditContext ? 'reserva_scoreboard_open_audited' : 'reserva_scoreboard_open';
      const { data, error } = await supabaseAdmin.rpc(rpcName, { p_reserva_id: id, p_actor_user_id: auth.user.id, p_expected_revision: expected, ...(auditContext ? { p_audit_context: auditContext } : {}) });
      if(error){if(auditContext){const mapped={'PGRST202':503,'42883':503,'42P01':503,'42501':403,'22023':400,'22P02':400,'40001':409,'P0002':404}[error.code];if(mapped){error.status=mapped;if(mapped===503)error.message='El registro de cambios no está disponible. Volvé a intentar.';if(mapped===403)error.message='No tenés permiso para modificar esta sede.';}}throw error;}
      if (data?.status === 'not_found') return json(res, 404, { error: 'No encontrada' });
      if (data?.status === 'conflict') return json(res, 409, { error: data.code || 'Conflicto', scoreboard_id: data.scoreboard_id || null });
      if (data?.status === 'blocked') return json(res, 409, { error: data.code });
      if (data?.status === 'already_opened' || data?.status === 'legacy_frozen') return json(res, 200, data);
      if (data?.status !== 'opened') return json(res, 503, { error: 'No disponible' });
      return json(res, 201, data);
    } catch (error) { return json(res,error?.status||503,{error:error?.status?error.message:'No disponible',...(error?.code?{code:error.code}:{})}); }
  });
}
