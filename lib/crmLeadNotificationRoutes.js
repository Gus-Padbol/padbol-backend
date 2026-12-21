export function registerCrmLeadNotificationRoutes(app,{authUserFromBearer,notifications}={}) {
  if(!notifications||typeof authUserFromBearer!=='function')return null;
  const auth=async(req,res)=>{const user=await authUserFromBearer(req);if(!user?.id){res.status(401).json({error:'No autorizado'});return null;}return user;};
  const failure=(res,error,{notFound='Notificación no encontrada.',fallback='No se pudo completar la acción.'}={})=>{
    const status=Number(error?.status);
    if([401,403,404].includes(status))return res.status(status).json({error:status===404?notFound:(status===401?'No autorizado':'No autorizado')});
    return res.status(503).json({error:fallback});
  };
  app.get('/api/admin/crm/lead-notifications',async(req,res)=>{const user=await auth(req,res);if(!user)return;try{res.set('Cache-Control','no-store');res.json(await notifications.list(user.id));}catch(e){res.status(503).json({error:'No se pudieron leer las notificaciones.'});}});
  app.post('/api/admin/crm/lead-notifications/read-all',async(req,res)=>{const user=await auth(req,res);if(!user)return;try{res.set('Cache-Control','no-store');res.json(await notifications.markAllRead(user.id));}catch(e){failure(res,e,{fallback:'No se pudieron marcar las notificaciones.'});}});
  app.post('/api/admin/crm/lead-notifications/:id/read',async(req,res)=>{const user=await auth(req,res);if(!user)return;try{res.set('Cache-Control','no-store');res.json(await notifications.markRead(user.id,req.params.id));}catch(e){failure(res,e,{fallback:'No se pudo marcar la notificación.'});}});
  app.post('/api/admin/crm/lead-notifications/replay/:conversationId',async(req,res)=>{const user=await auth(req,res);if(!user)return;try{res.json(await notifications.notifyExisting(req.params.conversationId,req.body?.caseType||'form'));}catch(e){res.status(e.status||400).json({error:e.message||'No se pudo generar el aviso.'});}});
  app.post('/api/admin/crm/lead-notifications/test',async(req,res)=>{const user=await auth(req,res);if(!user)return;try{res.json(await notifications.notifyTest(user.id));}catch(e){res.status(e.status||503).json({error:e.message||'No se pudo enviar la prueba.'});}});
  return notifications;
}
