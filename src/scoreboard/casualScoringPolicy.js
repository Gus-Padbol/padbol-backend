// Server-owned immutable snapshot only. Route/DB hydration is an integration gate.
export const CASUAL_POLICY_ID = 'casual_reserva_v1';
const fail = (message = 'Reglas del marcador inválidas') => { throw Object.assign(new Error(message), {status:400}); };
export function casualRules(row) {
  if (!row || row.torneo_id != null || row.partido_torneo_id != null) return null;
  const p = row.casual_scoring_policy;
  if (p == null || (!row.reserva_id && p.id!=='casual_free_v1')) return null;
  if (p.id === 'casual_free_v1') { if(row.reserva_id!=null || String(p.partido_id)!==String(row.id)) fail(); }
  else if(p.id !== CASUAL_POLICY_ID || !row.reserva_id) fail();
  const r = p.rules;
  if (!r || Object.keys(r).some(k => !['sets','games','dif2','tb','third'].includes(k)) || ![1,3].includes(r.sets) || r.games !== 6 || typeof r.dif2 !== 'boolean' || typeof r.tb !== 'boolean' || !['stb','set'].includes(r.third) || (!r.dif2 && r.tb)) fail();
  return r;
}
export function casualMode(row, rules = casualRules(row)) {
  if (!rules) return null;
  if (rules.sets === 3 && rules.third === 'stb' && row.sets_a === 1 && row.sets_b === 1 && row.historial_sets?.length === 2) return 'stb';
  return row.es_tiebreak ? 'tb' : 'game';
}
const flip = row => { row.saque_actual = row.saque_actual === 'A' ? 'B' : 'A'; };
function finish(row, winner, a, b, rules) {
  row.historial_sets = [...(row.historial_sets || []), {set:(row.historial_sets?.length || 0)+1,a,b}];
  row[winner === 'A' ? 'sets_a' : 'sets_b']++;
  row.games_a = row.games_b = row.score_a = row.score_b = 0;
  row.es_tiebreak = false;
  if (Math.max(row.sets_a,row.sets_b) >= (rules.sets === 1 ? 1 : 2)) row.estado = 'terminado';
  else if (casualMode(row,rules) === 'stb') row.es_tiebreak = true;
}
function game(row, winner, rules) {
  row[winner === 'A' ? 'games_a' : 'games_b']++;
  row.score_a = row.score_b = 0; row.es_tiebreak = false; flip(row);
  const a = row.games_a, b = row.games_b, hi = Math.max(a,b), lo = Math.min(a,b);
  if (hi >= 6 && (!rules.dif2 || hi-lo >= 2)) return finish(row,winner,a,b,rules);
  if (rules.tb && a === 6 && b === 6) row.es_tiebreak = true;
}
/** Mutates score only; caller owns snapshots, authorization, optimistic commit, emits. */
export function applyCasualPoint(row, winner, rules = casualRules(row)) {
  if (!rules || !['A','B'].includes(winner)) fail();
  const mine = winner === 'A' ? 'score_a':'score_b', other = winner === 'A' ? 'score_b':'score_a';
  const mode = casualMode(row,rules);
  if (mode !== 'game') {
    row[mine]++;
    const total = row.score_a + row.score_b, target = mode === 'stb' ? 10:7;
    if (row[mine] >= target && row[mine]-row[other] >= 2) {
      if (mode === 'stb') finish(row,winner,row.score_a,row.score_b,rules);
      else {
        // Preserve existing server TB serving rule: receiver of first TB point serves next set.
        const toggles = Math.floor((total + 1) / 2);
        if (toggles % 2 === 0) flip(row);
        finish(row,winner,winner === 'A'?7:6,winner === 'B'?7:6,rules);
      }
    } else if (total % 2 === 1) flip(row);
    return row;
  }
  if (row[mine] === 45) game(row,winner,rules);
  else if (row[other] === 45) row[mine] = row[other] = 40;
  else if (row[mine] === 40 && row[other] === 40) row[mine] = 45;
  else if (row[mine] === 40) game(row,winner,rules);
  else row[mine] = ({0:15,15:30,30:40})[row[mine]] ?? fail();
  return row;
}
/** Shared policy-aware partial-state validation; route/SQL wiring remains required. */
export function validateCasualPartialState(row, state) {
  const r = casualRules(row); if (!r) fail();
  const sets = state.historial_sets;
  if (!Array.isArray(sets) || sets.length > r.sets) fail();
  let aw=0,bw=0;
  for (let i=0;i<sets.length;i++) {
    const {a,b}=sets[i]; if (![a,b].every(Number.isSafeInteger) || a<0 || b<0) fail();
    const hi=Math.max(a,b),lo=Math.min(a,b),stb=i===2&&r.sets===3&&r.third==='stb';
    const valid=stb ? hi>=10&&hi-lo>=2&&(hi===10||hi-lo===2) : !r.dif2 ? hi===6&&lo<6 : (hi===6&&lo<=4)||(r.tb&&hi===7&&(lo===5||lo===6))||(!r.tb&&lo>=5&&hi-lo===2);
    if (!valid) fail(); if (a>b) aw++; else bw++;
    if (aw >= (r.sets===1?1:2) || bw >= (r.sets===1?1:2)) fail('El parcial ya es un resultado final');
  }
  if (state.sets_a!==aw || state.sets_b!==bw || !['A','B'].includes(state.saque_actual)) fail();
  const a=state.games_a,b=state.games_b,pa=state.score_a,pb=state.score_b;
  if (![a,b,pa,pb].every(Number.isSafeInteger)||Math.min(a,b,pa,pb)<0||typeof state.es_tiebreak!=='boolean') fail();
  const mode=casualMode({...row,...state},r);
  if (mode==='stb') { if(a!==0||b!==0||!state.es_tiebreak||Math.max(pa,pb)>=10&&Math.abs(pa-pb)>=2) fail(); }
  else {
    if(Math.max(a,b)>=6&&(!r.dif2||Math.abs(a-b)>=2)) fail();
    const tb=r.tb&&a===6&&b===6;
    if(state.es_tiebreak!==tb||(r.tb&&Math.max(a,b)>6)) fail();
    if(tb) { if(Math.max(pa,pb)>=7&&Math.abs(pa-pb)>=2) fail(); }
    else if(![0,15,30,40,45].includes(pa)||![0,15,30,40,45].includes(pb)||(pa===45&&pb!==40)||(pb===45&&pa!==40)) fail();
  }
  return state;
}
