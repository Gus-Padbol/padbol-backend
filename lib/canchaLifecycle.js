import { canEditSedeAlta, altaLifecycleEnabled } from './jefe26SedeLifecycle.js';

// Preflight only: DB guards remain mandatory for the final atomic decision.
// Call AFTER trusted authentication and persisted venue-scope authorization.
export async function assertCanchaRequestLifecycle(req, {supabaseAdmin,sedeId,env=process.env,now=new Date()}={}) {
  const method=String(req?.method||'').toUpperCase();
  if (['GET','HEAD','OPTIONS'].includes(method) || !altaLifecycleEnabled(env) || sedeId==null) return;
  // Only status-only terminal updates may reach the DB cleanup exception.
  const body=req?.body;
  const terminal=['inactiva'];
  const cleanup=['PATCH','PUT'].includes(method) && body && typeof body==='object' && !Array.isArray(body)
    && Object.keys(body).length===1 && Object.hasOwn(body,'estado') && terminal.includes(body.estado);
  if (cleanup) return;
  let allowed;
  try{allowed=await canEditSedeAlta({supabaseAdmin,sedeId,env,now});}
  catch{throw Object.assign(new Error('VENUE_OWNED_LIFECYCLE_LOOKUP_UNAVAILABLE'),{status:503});}
  if (!allowed) throw Object.assign(new Error('VENUE_OWNED_ALTA_UNAVAILABLE'),{status:409});
}
