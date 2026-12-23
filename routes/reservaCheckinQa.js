import{boundedPublicName}from'../lib/sedeOperationAudit.js';
export function mountReservaCheckinQaRoutes(app,{store,getAuthenticatedUser}){
 if(!store)return false;
 const run=method=>async(req,res)=>{res.set?.('Cache-Control','private, no-store');try{const auth=await getAuthenticatedUser(req);if(!auth?.user?.id)return res.status(401).json({code:'UNAUTHORIZED'});return res.json(await store[method]({actorId:auth.user.id,token:req.params.token,...(method==='confirm'?{body:req.body,actorName:boundedPublicName(auth.user)}:{})}));}catch(error){const status=[400,401,403,404,409].includes(error.status)?error.status:503;return res.status(status).json({code:error.status?error.code:'CHECKIN_UNAVAILABLE'});}};
 app.get('/api/checkin/qa/:token',run('read'));app.post('/api/checkin/qa/:token',run('confirm'));return true;
}
