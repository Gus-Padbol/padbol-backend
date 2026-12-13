import{TORNEO_PUBLIC_SELECT,mapTorneoPublicRow}from'../lib/dto/legacyPublic.js';
export function mountOwnedTournamentCatalog(app,{db,authorize}){
 app.get('/api/admin/sedes/:sedeId/torneos',async(req,res)=>{try{
 const id=Number(req.params.sedeId);if(!Number.isSafeInteger(id)||id<=0)return res.status(400).json({error:'Sede inválida.'});
 const auth=await authorize(req,res,id);if(!auth)return;
 const{data,error}=await db.from('torneos').select(TORNEO_PUBLIC_SELECT).eq('sede_id',id).order('created_at',{ascending:false});if(error)throw error;
 return res.json((data||[]).filter(row=>Number(row.sede_id)===id).map(mapTorneoPublicRow));
 }catch{return res.status(500).json({error:'No pudimos consultar los torneos de tu sede.'})}});
}
