import {casualRules} from './casualScoringPolicy.js';
const installations = new WeakMap();
const proofs = new WeakMap();
const clone = value => JSON.parse(JSON.stringify(value));
const fail = (code,status=409) => { throw Object.assign(new Error(code),{code,status}); };
/** Disabled until schema + guarded RPCs have been reviewed and installed. */
export function installCasualPolicyAdapter(db,{enabled=false,pool=null}={}) {
  installations.set(db,{enabled:enabled===true,pool});
}
export function stripCasualVirtuals(row) {
  const out={...row}; delete out.casual_scoring_policy; delete out._casual_policy_proof; return out;
}
export async function hydrateCasualPolicy(db,row) {
  if (!row) return row;
  const clean=stripCasualVirtuals(row), setup=installations.get(db);
  if (!setup?.enabled || clean.torneo_id!=null || clean.partido_torneo_id!=null) return clean;
  if (setup.pool) {
    const tracked=await setup.pool.query('SELECT match_id FROM nations_marker_private.nations_marker_match WHERE match_id=$1',[clean.id]);
    if(tracked.rows.length) return clean;
  }
  const {data,error}=await db.from('scoreboard_match_config')
    .select('partido_id,reserva_id,revision,rules,casual_scoring_policy')
    .eq('partido_id',clean.id).maybeSingle();
  if(error) throw error; // Never silently downgrade on missing schema or failed snapshot read.
  if(!data) return clean; // Legacy linked reservation with no snapshot remains legacy.
  if(String(data.partido_id)!==String(clean.id)||String(data.reserva_id)!==String(clean.reserva_id)||!Number.isSafeInteger(Number(data.revision))||Number(data.revision)<0) fail('CASUAL_POLICY_SCOPE_MISMATCH');
  const policy=clone(data.casual_scoring_policy);
  if(clean.reserva_id!=null) {if(policy?.id!=='casual_reserva_v1'||String(policy.reserva_id)!==String(clean.reserva_id))fail('CASUAL_POLICY_SCOPE_MISMATCH');}
  else if(policy?.id!=='casual_free_v1'||String(policy.partido_id)!==String(clean.id))fail('CASUAL_POLICY_SCOPE_MISMATCH');
  clean.casual_scoring_policy=policy;
  const rules=casualRules(clean); if(!rules) fail('CASUAL_POLICY_INVALID');
  if(JSON.stringify(Object.entries(rules).sort())!==JSON.stringify(Object.entries(data.rules??{}).sort())) fail('CASUAL_POLICY_RULES_MISMATCH');
  proofs.set(clean,{revision:Number(data.revision),reserva_id:clean.reserva_id,policy:clone(policy)});
  return clean;
}
function expectedPolicy(row) {
  const proof=proofs.get(row);
  if(row?.casual_scoring_policy && !proof) fail('CASUAL_POLICY_UNTRUSTED',403);
  if(proof && JSON.stringify(row.casual_scoring_policy)!==JSON.stringify(proof.policy)) fail('CASUAL_POLICY_CHANGED_IN_MEMORY');
  return proof?clone(proof):null;
}
/** Guarded SQL locks global occupancy -> marker -> immutable snapshot and compares proof.
 * Read-time hydration alone is intentionally insufficient for a successful commit. */
export async function commitScoreboardMutation(db,row,args) {
  const proof=expectedPolicy(row);
  const { p_audit_context, ...rest } = args;
  const audited=Boolean(p_audit_context);
  const rpc=audited
    ? (proof?'scoreboard_commit_casual_mutation_audited':'scoreboard_commit_mutation_audited')
    : (proof?'scoreboard_commit_casual_mutation':'scoreboard_commit_mutation');
  const input={...rest,p_next:stripCasualVirtuals(rest.p_next)};
  if(proof) input.p_policy_expected=proof;
  if(audited) input.p_audit_context=p_audit_context;
  const result=await db.rpc(rpc,input);
  if(result.error?.code==='40001') result.error.status=409;
  if((proof || audited) && ['42883','PGRST202','42P01'].includes(result.error?.code)) result.error.status=503;
  if(audited && result.error?.code==='42501') result.error.status=403;
  if(audited && result.error?.code==='22023') result.error.status=400;
  if(audited && result.error?.code==='P0002') result.error.status=404;
  return result;
}
export async function commitWatchMutation(db,row,args) {
  const proof=expectedPolicy(row);
  const input={...args,p_next:stripCasualVirtuals(args.p_next)};
  if(proof) input.p_policy_expected=proof;
  const result=await db.rpc(proof?'scoreboard_apply_watch_casual_action':'scoreboard_apply_watch_action',input);
  if(result.error?.code==='40001') result.error.status=409;
  if(proof && ['42883','PGRST202'].includes(result.error?.code)) result.error.status=503;
  return result;
}

export async function commitCasualPartialCorrection(db,row,args) {
  const proof=expectedPolicy(row);
  if(!proof) fail('CASUAL_POLICY_TRUSTED_SNAPSHOT_REQUIRED',403);
  const result=await db.rpc('scoreboard_correct_casual_partial',{...args,p_score:stripCasualVirtuals(args.p_score),p_policy_expected:proof});
  if(result.error?.code==='22023') result.error.status=400;
  if(result.error?.code==='40001') result.error.status=409;
  if(['42883','PGRST202'].includes(result.error?.code)) result.error.status=503;
  return result;
}
