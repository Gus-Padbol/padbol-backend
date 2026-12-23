import { altaSedeDto } from '../lib/altaSedeDto.js';
/** Registration only: host must inject verified-user middleware and authorized service.
 * Never imported by server.js until QA binding and persistence are verified.
 */
export function registerAltaSedeRoutes({ app, authenticate, requireSuperAdmin, service, review } = {}) {
  if (typeof app?.post !== 'function' || typeof app?.get !== 'function' || typeof authenticate !== 'function' || typeof requireSuperAdmin !== 'function' ||
      !['crear', 'getOwn', 'approve', 'revoke'].every(name => typeof service?.[name] === 'function')) {
    throw new TypeError('Explicit alta host bindings required');
  }
  const statusMessage = {400:'Datos inválidos',401:'Autenticación requerida',403:'Sin permiso',404:'Alta no encontrada',409:'El alta no permite esta operación',429:'Demasiados intentos',503:'Alta no disponible'};
  const safeFailure = (res, status) => res.status(status).json({ok:false,error:statusMessage[status] || 'Alta no disponible'});
  const wrap = (operation, created = false) => async (req,res) => {
    res.set('Cache-Control','no-store');
    if (typeof req.user?.id !== 'string' || !req.user.id.trim()) return safeFailure(res,401);
    try {
      const result = await operation(req);
      if (result?.ok !== true) {
        const status = Object.hasOwn(statusMessage,result?.status) ? result.status : 503;
        return safeFailure(res,status);
      }
      const alta = result.alta;
      if (!alta || alta.id == null) return safeFailure(res,503);
      // No raw repository rows, titular contact, idempotency material or audit internals.
      const publicAlta = altaSedeDto(alta);
      return res.status(created && !result.idempotente ? 201 : 200).json({ok:true,alta:publicAlta,...(created ? {idempotente:result.idempotente===true} : {})});
    } catch (error) {
      return safeFailure(res,Object.hasOwn(statusMessage,error?.status) ? error.status : 503);
    }
  };
  app.post('/api/alta-sede',authenticate,wrap(req=>service.crear({principal:req.user,clave:req.headers?.['idempotency-key'],payload:req.body}),true));
  app.get('/api/alta-sede/mia',authenticate,wrap(req=>service.getOwn({principal:req.user})));
  app.post('/api/admin/alta-sede/:id/aprobar',authenticate,requireSuperAdmin,wrap(req=>service.approve({principal:req.user,id:req.params?.id})));
  app.post('/api/admin/alta-sede/:id/revocar',authenticate,requireSuperAdmin,wrap(req=>service.revoke({principal:req.user,id:req.params?.id,motivo:req.body?.motivo})));
  if (review) {
    if(typeof review.list!=='function'||typeof review.detail!=='function')throw new TypeError('Explicit CRM review bindings required');
    const read=operation=>async(req,res)=>{
      res.set('Cache-Control','no-store');
      if(!req.user?.id)return safeFailure(res,401);
      try {
        const result=await operation(req);
        if(result?.ok!==true)return safeFailure(res,Object.hasOwn(statusMessage,result?.status)?result.status:503);
        return res.json(result);
      } catch {return safeFailure(res,503);}
    };
    app.get('/api/admin/alta-sede',authenticate,requireSuperAdmin,read(req=>review.list({principal:req.user,...{estado:req.query?.estado||'provisoria',before:req.query?.before,limit:req.query?.limit==null?25:Number(req.query.limit)}})));
    app.get('/api/admin/alta-sede/:id',authenticate,requireSuperAdmin,read(req=>review.detail({principal:req.user,id:req.params?.id})));
  }

}
