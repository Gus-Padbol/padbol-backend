import { altaSedeDto } from '../lib/altaSedeDto.js';
const statusMessage={400:'Datos inválidos',401:'Autenticación requerida',403:'Sin permiso',404:'Alta no encontrada',409:'El alta no permite esta operación',429:'Demasiados intentos',503:'Alta no disponible'};
const safe=(res,status)=>res.status(status).json({ok:false,error:statusMessage[status]||'Alta no disponible'});
/** Production public alta-sede surface (GET own / POST create). Admin routes are intentionally not mounted here. */
export function registerAltaSedePublicRoutes({app,authenticate,service}={}){
 if(typeof app?.get!=='function'||typeof app?.post!=='function'||typeof authenticate!=='function'||typeof service?.crear!=='function'||typeof service?.getOwn!=='function')throw new TypeError('Explicit alta public bindings required');
 const wrap=(operation,created=false)=>async(req,res)=>{res.set('Cache-Control','no-store');if(typeof req.user?.id!=='string'||!req.user.id.trim())return safe(res,401);try{const result=await operation(req);if(result?.ok!==true)return safe(res,Object.hasOwn(statusMessage,result?.status)?result.status:503);const alta=result.alta;if(!alta||alta.id==null)return safe(res,503);return res.status(created&&!result.idempotente?201:200).json({ok:true,alta:altaSedeDto(alta),...(created?{idempotente:result.idempotente===true}:{})});}catch(e){return safe(res,Object.hasOwn(statusMessage,e?.status)?e.status:503);}};
 app.post('/api/alta-sede',authenticate,wrap(req=>service.crear({principal:req.user,clave:req.headers?.['idempotency-key'],payload:req.body}),true));
 app.get('/api/alta-sede/mia',authenticate,wrap(req=>service.getOwn({principal:req.user})));
}
