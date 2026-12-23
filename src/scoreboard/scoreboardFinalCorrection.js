import {casualRules} from './casualScoringPolicy.js';

const invalid = () => {throw Object.assign(new Error('Revisa los sets finales y el motivo de la corrección.'), {status:400});};
const integer = n => Number.isSafeInteger(n) && n >= 0 && n <= 2147483647;

/** Linked results require their existing competition/reward finalization workflow. */
export function canCorrectFinalScore(marker) {
  return Boolean(marker && !marker.reserva_id && !marker.partido_abierto_id && !marker.torneo_id &&
    !marker.partido_torneo_id && !marker.synced_to_torneo_at &&
    String(marker.sync_torneo_status || '').trim().toLowerCase() !== 'synced');
}

/** Validate a complete result, independently of the in-progress partial endpoint. */
export function validateFinalCorrection(marker, body) {
  if (!canCorrectFinalScore(marker)) throw Object.assign(new Error('Este resultado vinculado requiere su flujo de cierre específico.'), {status:409});
  if (!['pendiente','en_curso'].includes(marker.estado)) throw Object.assign(new Error('El partido no permite corregir el resultado en su estado actual.'), {status:409});
  const allowed = ['updated_at','confirm','finish','reason','completed_sets','games_a','games_b','score_a','score_b','saque_actual','es_tiebreak'];
  if (!body || Object.keys(body).some(k => !allowed.includes(k)) || body.confirm !== true || body.finish !== true ||
    typeof body.updated_at !== 'string' || !Number.isFinite(Date.parse(body.updated_at)) ||
    typeof body.reason !== 'string' || !body.reason.trim() || body.reason.trim().length > 500 ||
    !['A','B'].includes(body.saque_actual) || body.es_tiebreak !== false ||
    !['games_a','games_b','score_a','score_b'].every(k => body[k] === 0)) invalid();
  const rules = marker.casual_scoring_policy ? casualRules(marker) : {sets:3,games:6,dif2:true,tb:true,third:'set'};
  if (!rules || !Array.isArray(body.completed_sets) || body.completed_sets.length < 1 || body.completed_sets.length > rules.sets) invalid();
  let aWins = 0, bWins = 0;
  const needed = rules.sets === 1 ? 1 : 2;
  const history = body.completed_sets.map((set, index) => {
    if (aWins >= needed || bWins >= needed || !set || Object.keys(set).some(k => !['a','b'].includes(k)) || !integer(set.a) || !integer(set.b)) invalid();
    const hi = Math.max(set.a,set.b), lo = Math.min(set.a,set.b);
    const stb = index === 2 && rules.third === 'stb';
    const valid = stb ? hi >= 10 && hi-lo >= 2 && (hi === 10 || hi-lo === 2) :
      !rules.dif2 ? hi === 6 && lo < 6 : (hi === 6 && lo <= 4) ||
      (rules.tb && hi === 7 && (lo === 5 || lo === 6)) || (!rules.tb && lo >= 5 && hi-lo === 2);
    if (!valid) invalid();
    if (set.a > set.b) aWins++; else bWins++;
    return {set:index+1,a:set.a,b:set.b};
  });
  if (Math.max(aWins,bWins) !== needed) invalid();
  return {updatedAt:body.updated_at, reason:body.reason.trim(), winner:aWins > bWins ? 'A':'B',
    state:{historial_sets:history,sets_a:aWins,sets_b:bWins,games_a:0,games_b:0,score_a:0,score_b:0,saque_actual:body.saque_actual,es_tiebreak:false}};
}
