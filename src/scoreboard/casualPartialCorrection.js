import {casualRules,validateCasualPartialState} from './casualScoringPolicy.js';
const bad = () => {throw Object.assign(new Error('Revisa el parcial, los puntos, el saque y el motivo.'),{status:400});};
const int = n => Number.isSafeInteger(n)&&n>=0&&n<=2147483647;
/** Partial in-progress correction only. Final correction/reopening is a separate scope gate. */
export function validateCasualPartialCorrection(marker,body) {
  if(!casualRules(marker)) bad();
  const allowed=['updated_at','confirm','reason','completed_sets','games_a','games_b','score_a','score_b','saque_actual','es_tiebreak'];
  if(!body||Object.keys(body).some(k=>!allowed.includes(k))||body.confirm!==true||typeof body.reason!=='string'||!body.reason.trim()||body.reason.trim().length>500||typeof body.updated_at!=='string'||!Number.isFinite(Date.parse(body.updated_at))) bad();
  if(!Array.isArray(body.completed_sets)||body.completed_sets.length>2) bad();
  let aw=0,bw=0;
  const history=body.completed_sets.map((s,i)=>{if(!s||Object.keys(s).some(k=>!['a','b'].includes(k))||!int(s.a)||!int(s.b))bad();if(s.a>s.b)aw++;else bw++;return{set:i+1,a:s.a,b:s.b}});
  const state={historial_sets:history,sets_a:aw,sets_b:bw,games_a:body.games_a,games_b:body.games_b,score_a:body.score_a,score_b:body.score_b,saque_actual:body.saque_actual,es_tiebreak:body.es_tiebreak};
  if(!['games_a','games_b','score_a','score_b'].every(k=>int(state[k])))bad();
  validateCasualPartialState(marker,state);
  return{updatedAt:body.updated_at,reason:body.reason.trim(),state};
}
