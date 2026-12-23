import { canAdministerSedeAlta } from './sedeAltaLifecycle.js';
import { resolvePlayerSedeProductionGate } from './playerSedeProductionGate.js';

export const altaLifecycleEnabled = (env = process.env) =>
  (String(env.BACKEND_RUNTIME_MODE || '').trim().toLowerCase() === 'staging' && env.ALTA_SEDE_ENABLED === 'true')
  || resolvePlayerSedeProductionGate(env).enabled;
const COLUMNS = ['alta_estado','provisoria_hasta','tipo_sede','licencia_activa'];
export function selectWithAltaLifecycle(select, env = process.env) {
  if (!altaLifecycleEnabled(env)) return select;
  const columns=select.split(',').map(value=>value.trim());
  return [...columns,...COLUMNS.filter(value=>!columns.includes(value))].join(', ');
}
export async function canEditSedeAlta({ supabaseAdmin, sedeId, env = process.env, now = new Date() }) {
  if (!altaLifecycleEnabled(env)) return true;
  const {data,error}=await supabaseAdmin.from('sedes').select('id,alta_estado,provisoria_hasta,tipo_sede,licencia_activa').eq('id',sedeId).maybeSingle();
  if(error)throw new Error('SEDE_ALTA_LOOKUP_UNAVAILABLE');
  return canAdministerSedeAlta(data,{now});
}
