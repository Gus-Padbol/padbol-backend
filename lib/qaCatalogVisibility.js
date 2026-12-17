import { resolveTorneoAdminAccess } from './torneos/torneoAdminAccessService.js';
import { isSedeAltaPubliclyVisible } from './sedeAltaLifecycle.js';
import { altaLifecycleEnabled } from './jefe26SedeLifecycle.js';

// Explicit fixture viewers may read a QA venue's public player catalog only.
// This grants no venue/tournament administration or access outside the named QA host.
export function canReadAssignedQaVenue(row,audience,env=process.env) {
  if(row?.es_prueba!==true || !audience?.user?.id) return false;
  if(env.BACKEND_RUNTIME_MODE!=='staging' || env.STAGING_SUPABASE_PROJECT_REF!=='vxikhdulhuvghfqeutnp' || env.SUPABASE_URL!=='https://vxikhdulhuvghfqeutnp.supabase.co' || env.RENDER_SERVICE_ID!=='srv-dahbs0dbedkc73a0kf4g') return false;
  try {const scopes=JSON.parse(env.QA_PLAYER_CATALOG_SCOPES||'{}');const venues=scopes[audience.user.id];return Array.isArray(venues)&&venues.some(id=>Number.isSafeInteger(id)&&id>0&&id===Number(Object.hasOwn(row,'sede_id')?row.sede_id:row.id));} catch {return false;}
}

export function canReadQaCatalogRow(row, audience, {env=process.env,now=new Date()} = {}) {
  if(altaLifecycleEnabled(env) && !isSedeAltaPubliclyVisible(row,{now})) return false;
  return row?.es_prueba !== true || canReadAssignedQaVenue(row,audience,env) || resolveTorneoAdminAccess(audience, Object.hasOwn(row, 'sede_id') ? row.sede_id : row.id).allowed;
}

/** Operational configuration remains in authenticated administrative endpoints. */
export function pickPlayerSedeSummary(row) {
  const { mercadopago_configurado, stripe_configurado, surge_precio_minimo, surge_precio_maximo, pago_manual_instrucciones, es_prueba, ...visible } = row;
  return visible;
}
