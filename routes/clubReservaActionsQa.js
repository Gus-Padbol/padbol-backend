import{boundedPublicName}from'../lib/sedeOperationAudit.js';
export function mountClubReservaActionsQaRoutes(app,{store,getAuthenticatedUser}){
 if(!store)return false;
 const path='/api/admin/sedes/:sedeId/reservas-acciones-qa/:reservaId';
 const run=method=>async(req,res)=>{res.set?.('Cache-Control','no-store');try{const auth=await getAuthenticatedUser(req);if(!auth?.user)return res.status(401).json({code:'UNAUTHORIZED'});const ids=[req.params.sedeId,req.params.reservaId].map(v=>/^[1-9]\d*$/.test(String(v))?Number(v):NaN);if(ids.some(v=>!Number.isSafeInteger(v)))return res.status(400).json({code:'RESERVATION_SCOPE_INVALID'});return res.json(await store[method]({actorId:auth.user.id,sedeId:ids[0],reservaId:ids[1],...(method==='mutate'?{body:req.body,actorName:boundedPublicName(auth.user)}:{})}));}catch(e){return res.status([400,403,404,409].includes(e.status)?e.status:503).json({code:e.status?e.code:'RESERVATION_ACTION_UNAVAILABLE'});}};
 app.get(path,run('read'));app.post(path,run('mutate'));return true;
}
