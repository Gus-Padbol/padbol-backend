import {canAdministerSedeAlta} from '../sedeAltaLifecycle.js';
const fail=(status,code)=>Object.assign(new Error(code),{status,code});
/** Only called by strict QA lightning routes/atomic create. Mandatory even when legacy ALTA flag is off.
 * NO KEY UPDATE preserves lifecycle against writers while allowing reservation FK KEY SHARE.
 * Caller owns the same transaction for this lock and every ensuing operation.
 */
export async function assertQaLightningVenueWrite(client,sedeId){
 if(!/^[1-9]\d*$/.test(String(sedeId))||!Number.isSafeInteger(Number(sedeId)))throw fail(400,'SEDE_ID_INVALID');
 const venue=(await client.query('SELECT id,alta_estado,provisoria_hasta,tipo_sede,licencia_activa FROM public.sedes WHERE id=$1 FOR NO KEY UPDATE',[sedeId])).rows[0];if(!venue)throw fail(404,'SEDE_NOT_FOUND');
 const value=(await client.query('SELECT clock_timestamp() AS now')).rows[0]?.now;const now=value instanceof Date?value:new Date(value||NaN);if(!Number.isFinite(now.getTime()))throw fail(503,'SEDE_CLOCK_UNAVAILABLE');if(!canAdministerSedeAlta(venue,{now}))throw fail(409,'VENUE_OWNED_ALTA_UNAVAILABLE');return venue;
}
