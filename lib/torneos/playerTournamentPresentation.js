import {portEnvironment} from '../playerSedePortRuntime.js';
/** Read-only presentation metadata for IDs whose existing visibility/own scope was checked. */
export async function decoratePlayerTournamentPresentation(rows,{pool,runtime,env=process.env}={}) {
 const environment=portEnvironment(runtime,env);
 if(!Array.isArray(rows)||!rows.length||!pool||(environment!=='production'&&environment!=='qa'))return rows;
 const ids=[...new Set(rows.map(r=>Number(r.id)).filter(id=>Number.isSafeInteger(id)&&id>0))];if(!ids.length)return rows;
 try{
  const {rows:meta}=await pool.query(`select t.id,c.hora_primer_partido::text as hora_inicio,
   coalesce(to_jsonb(t)->>'foto_url',to_jsonb(t)->>'imagen_url',to_jsonb(t)->>'portada_url') as foto_url,
   coalesce(to_jsonb(s)->>'foto_url',to_jsonb(s)->>'imagen_url') as sede_foto_url,
   (select count(*)::int from public.partidos p where p.torneo_id=t.id and p.estado in ('finalizado','finalizada','terminado')) as matches_completed
   from public.torneos t left join public.sedes s on s.id=t.sede_id
   left join public.torneo_calendar_qa c on c.torneo_id=t.id where t.id=any($1::bigint[])`,[ids]);
  const byId=new Map(meta.map(r=>[Number(r.id),r]));
  return rows.map(row=>{const m=byId.get(Number(row.id));return m?{...row,hora_inicio:m.hora_inicio?String(m.hora_inicio).slice(0,5):null,foto_url:m.foto_url||null,sede_foto_url:m.sede_foto_url||null,matches_completed:Number.isSafeInteger(m.matches_completed)&&m.matches_completed>=0?m.matches_completed:null}:row;});
 }catch{return rows;}
}
