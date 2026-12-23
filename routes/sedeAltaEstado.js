import {requireSedeAdminForId} from '../lib/authAccess.js';

const messages={400:'Sede inválida',401:'Autenticación requerida',403:'Sin permiso',404:'Sede no encontrada',503:'Estado de sede no disponible'};
const deny=(res,status)=>res.status(status).json({ok:false,error:messages[status]});
const timestamp=value=>value instanceof Date?value.getTime():typeof value==='string'&&value.trim()?new Date(value).getTime():NaN;
const states=new Set(['provisoria','habilitada','revocada','suspendida']);

/** Authenticated diagnostic read only, mounted by the existing ALTA QA gate.
 * It must remain readable to the exact venue admin after expiry/revocation.
 * No titular join, role claim, mutation or lifecycle write-availability gate.
 */
export function registerSedeAltaEstadoRoute({app,pool,authUserFromBearer,supabaseAdmin}={}) {
 if(typeof app?.get!=='function'||typeof pool?.query!=='function'||typeof authUserFromBearer!=='function'||typeof supabaseAdmin?.from!=='function')throw new TypeError('Explicit selected venue status bindings required');
 const getAuthenticatedUser=async req=>{
  const user=await authUserFromBearer(req);
  return {user:typeof user?.id==='string'&&user.id.trim()?user:null,status:401};
 };
 // Unlike the existing email-claim identity flow, this GET is UUID-only and
 // cannot bind an unclaimed assignment. Duplicate UUID roles fail closed.
 const fetchUserRoleRowForAuthUser=async user=>{
  const {data,error}=await supabaseAdmin.from('user_roles').select('role,sede_id').eq('user_id',user.id).limit(2);
  if(error||!Array.isArray(data)||data.length>1)throw Error('ALTA_STATUS_ROLE_UNAVAILABLE');
  return data[0]||null;
 };
 app.get('/api/sedes/:id/alta-estado',async(req,res)=>{
  res.set('Cache-Control','no-store');
  const raw=String(req.params.id||'');const sedeId=Number(raw);
  if(!/^[1-9]\d*$/.test(raw)||!Number.isSafeInteger(sedeId))return deny(res,400);
  try{
   // Normalize the existing helper's auth failures; never forward role errors.
   const authResponse={status(status){return{json(){return deny(res,status===401?401:403);}};}};
   const auth=await requireSedeAdminForId(req,authResponse,sedeId,{getAuthenticatedUser,fetchUserRoleRowForAuthUser});
   if(!auth)return;
   const result=await pool.query('SELECT id,alta_estado,provisoria_hasta,clock_timestamp() AS server_time FROM public.sedes WHERE id=$1',[sedeId]);
   if(!Array.isArray(result?.rows)||result.rows.length>1)throw Error('Invalid status result');
   const row=result.rows[0];if(!row)return deny(res,404);
   if(Number(row.id)!==sedeId||row.alta_estado!=null&&!states.has(row.alta_estado))throw Error('Invalid status row');
   const clock=timestamp(row.server_time);if(!Number.isFinite(clock))throw Error('Invalid database clock');
   const historical=row.alta_estado==null;const deadline=historical?NaN:timestamp(row.provisoria_hasta);
   return res.json({sede_id:sedeId,estado:row.alta_estado??null,provisoria_hasta:Number.isFinite(deadline)?new Date(deadline).toISOString():null,vencida:row.alta_estado==='provisoria'&&(!Number.isFinite(deadline)||deadline<=clock)});
  }catch{return deny(res,503);}
 });
}
