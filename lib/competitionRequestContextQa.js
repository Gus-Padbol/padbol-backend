/** Read-only operational context. Exact source binding, public fields only. No license inference. */
export async function readCompetitionRequestContextQa(db,row){
 const sede=(await db.query(`select jsonb_build_object('id',s.id,'nombre',to_jsonb(s)->>'nombre','ciudad',to_jsonb(s)->>'ciudad','pais',to_jsonb(s)->>'pais') as value from public.sedes s where s.id=$1`,[row.sede_id])).rows[0]?.value||null;
 if(row.tipo!=='fipa'||!row.torneo_id)return {sede,torneo:null};
 const torneo=(await db.query(`select jsonb_build_object('id',t.id,'sede_id',t.sede_id,'nombre',to_jsonb(t)->>'nombre','deporte',to_jsonb(t)->>'deporte','tipo_torneo',to_jsonb(t)->>'tipo_torneo','genero_competencia',to_jsonb(t)->>'genero_competencia','categoria_edad',to_jsonb(t)->>'categoria_edad','categoria',to_jsonb(t)->>'categoria','estado',to_jsonb(t)->>'estado','fecha_inicio',to_jsonb(t)->>'fecha_inicio','fecha_fin',to_jsonb(t)->>'fecha_fin','equipos_count',(select count(*) from public.equipos e where e.torneo_id=t.id),'partidos_count',(select count(*) from public.partidos p where p.torneo_id=t.id)) as value from public.torneos t where t.id=$1 and t.sede_id=$2`,[row.torneo_id,row.sede_id])).rows[0]?.value||null;
 return {sede,torneo};
}
