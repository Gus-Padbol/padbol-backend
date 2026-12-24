/** Read-only presentation metadata for IDs whose existing visibility was checked. */
export async function decoratePlayerTournamentPresentation(rows,{pool,runtime}={}) {
 if(!Array.isArray(rows)||!rows.length||!pool||runtime?.staging!==true)return rows;
 const ids=[...new Set(rows.map(r=>Number(r.id)).filter(id=>Number.isSafeInteger(id)&&id>0))];if(!ids.length)return rows;
 try{
  const {rows:meta}=await pool.query(`select t.id,t.sede_id,to_jsonb(s)->>'nombre' as sede_nombre,to_jsonb(s)->>'ciudad' as sede_ciudad,c.hora_primer_partido::text as hora_inicio,
   coalesce(to_jsonb(t)->>'foto_url',to_jsonb(t)->>'imagen_url',to_jsonb(t)->>'portada_url') as foto_url,
   coalesce(to_jsonb(s)->>'foto_url',to_jsonb(s)->>'imagen_url') as sede_foto_url,
   (select count(*)::int from public.partidos p where p.torneo_id=t.id and p.estado in ('finalizado','finalizada','terminado')) as matches_completed
   from public.torneos t left join public.sedes s on s.id=t.sede_id
   left join public.torneo_calendar_qa c on c.torneo_id=t.id where t.id=any($1::bigint[])`,[ids]);
  const byId=new Map(meta.map(r=>[Number(r.id),r]));
  return rows.map(row=>{
   const m=byId.get(Number(row.id));if(!m)return row;
   const sameVenue=Number.isSafeInteger(Number(row.sede_id))&&Number(row.sede_id)>0&&Number(m.sede_id)===Number(row.sede_id);
   // Only display metadata from this already-visible tournament's exact venue.
   const venue=sameVenue?{sede_nombre:typeof m.sede_nombre==='string'&&m.sede_nombre.trim()?m.sede_nombre:row.sede_nombre??null,sede_ciudad:typeof m.sede_ciudad==='string'&&m.sede_ciudad.trim()?m.sede_ciudad:row.sede_ciudad??null}:{};
   return {...row,...venue,hora_inicio:m.hora_inicio?String(m.hora_inicio).slice(0,5):null,foto_url:m.foto_url||null,sede_foto_url:m.sede_foto_url||null,matches_completed:Number.isSafeInteger(m.matches_completed)&&m.matches_completed>=0?m.matches_completed:null};
  });
 }catch{return rows;}
}
