/** Only IDs of the authenticated actor's active team memberships; never rosters. */
export async function readOwnTournamentCatalogIds(pool,user){
 const actor=String(user?.id||'').trim();
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(actor))throw Object.assign(new Error('Authenticated actor required'),{status:401});
 const result=await pool.query(`SELECT DISTINCT e.torneo_id FROM public.equipos e
 WHERE e.cancelado_at IS NULL AND (
 EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(e.jugadores)='array' THEN e.jugadores ELSE '[]'::jsonb END) j
 WHERE lower(coalesce(nullif(j->>'user_id',''),j->>'id',''))=lower($1::text)
 OR ($2::text<>'' AND lower(coalesce(j->>'email',''))=$2::text))
 OR EXISTS(SELECT 1 FROM public.torneo_participante_equipos pe JOIN public.torneo_participantes p ON p.id=pe.participante_id AND p.torneo_id=pe.torneo_id
 WHERE pe.equipo_id=e.id AND pe.torneo_id=e.torneo_id AND (pe.cuenta_user_id=$1::uuid OR p.linked_user_id=$1::uuid)))
 ORDER BY e.torneo_id`,[actor,String(user?.email||'').trim().toLowerCase()]);
 return (result.rows||[]).map(row=>Number(row.torneo_id)).filter(id=>Number.isSafeInteger(id)&&id>0);
}
