export function mountTournamentEditRevision(app,{db,authorize,canAccess}){
 app.get('/api/torneos/:id/edicion',async(req,res)=>{
  try{
   const id=Number(req.params.id);if(!Number.isSafeInteger(id)||id<=0)return res.status(400).json({error:'Torneo inválido.'});
   const auth=await authorize(req,res,id);if(!auth)return;
   const {data,error}=await db.from('torneos').select('id,sede_id,nombre,fecha_inicio,fecha_fin,cupos_maximos,updated_at').eq('id',id).maybeSingle();
   if(error)throw error;if(!data)return res.status(404).json({error:'Torneo no encontrado.'});
   if(!canAccess(auth,data.sede_id))return res.status(403).json({error:'El torneo cambió de alcance.'});
   return res.json({id:data.id,sede_id:data.sede_id,nombre:data.nombre,fecha_inicio:data.fecha_inicio,fecha_fin:data.fecha_fin,cupos_maximos:data.cupos_maximos,updated_at:data.updated_at??null});
  }catch{return res.status(500).json({error:'No pudimos consultar los datos editables.'});}
 });
}
