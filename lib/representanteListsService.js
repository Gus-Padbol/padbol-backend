// Read-only Representante (admin_nacional) list service.
// Parameterized SQL over pgPool only; no nested PostgREST embeds, no writes,
// no personal contacts/identity docs/payments in any DTO. Dedup players by the
// actual user UUID BEFORE total + pagination; deterministic profile pick.
'use strict';

export const REPRESENTANTE_SECTIONS = Object.freeze(['sedes', 'altas', 'torneos', 'jugadores']);

const DECIMAL = /^[0-9]+$/;

function parseUnsignedDecimal(raw, name, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (raw === undefined) return null;
  if (typeof raw !== 'string') throw Object.assign(new Error('invalid_' + name), { status: 400 });
  if (!DECIMAL.test(raw)) throw Object.assign(new Error('invalid_' + name), { status: 400 });
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw Object.assign(new Error('invalid_' + name), { status: 400 });
  }
  return value;
}

export function parseSection(raw) {
  if (raw === undefined) return 'sedes';
  if (typeof raw !== 'string' || !REPRESENTANTE_SECTIONS.includes(raw)) {
    throw Object.assign(new Error('invalid_section'), { status: 400 });
  }
  return raw;
}

export function parsePageParams(query = {}) {
  const limit = parseUnsignedDecimal(query.limit, 'limit', { min: 1, max: 100 }) ?? 50;
  const offset = parseUnsignedDecimal(query.offset, 'offset', { min: 0 }) ?? 0;
  if (!Number.isSafeInteger(offset + limit)) throw Object.assign(new Error('invalid_offset_limit'), { status: 400 });
  return { limit, offset };
}

/** Validate a provider scope's venue catalog: unique positive safe-integer IDs only. */
export function validateVenueCatalog(rows) {
  if (!Array.isArray(rows)) throw Object.assign(new Error('invalid_venue_catalog'), { status: 502 });
  const ids = [];
  for (const row of rows) {
    const raw = row?.id;
    const text = typeof raw === 'number' || typeof raw === 'string' ? String(raw).trim() : '';
    if (!/^[1-9]\d*$/.test(text)) throw Object.assign(new Error('invalid_venue_catalog'), { status: 502 });
    const value = Number(text);
    if (!Number.isSafeInteger(value) || value <= 0) throw Object.assign(new Error('invalid_venue_catalog'), { status: 502 });
    ids.push(value);
  }
  if (new Set(ids).size !== ids.length) throw Object.assign(new Error('duplicate_venue_catalog'), { status: 502 });
  return ids;
}

export function mapSedePublic(sede) {
  return {
    id: Number(sede.id),
    nombre: sede.nombre ?? null,
    pais: sede.pais ?? null,
    ciudad: sede.ciudad ?? null,
    numero_licencia: sede.numero_licencia ?? null,
    licencia_activa: sede.licencia_activa === true ? true : sede.licencia_activa === false ? false : null,
    alta_estado: sede.alta_estado ?? sede.estado ?? null,
    provisoria_hasta: sede.provisoria_hasta ?? null,
    alta_en: sede.alta_en ?? null,
    estado: sede.estado ?? null,
    tipo_sede: sede.tipo_sede ?? null,
  };
}

// Each count and page shares one SQL statement/snapshot, including empty pages.
const TORNEOS_SQL = `
  with scoped as materialized (
    select id, nombre, sede_id, fecha_inicio, fecha_fin, estado, deporte, formato_equipo
    from public.torneos where sede_id = any($1::bigint[])
  ), page as (
    select * from scoped order by fecha_inicio desc nulls last, id desc limit $2 offset $3
  )
  select (select count(*)::text from scoped) as total,
    coalesce((select jsonb_agg(to_jsonb(p)||jsonb_build_object('id',p.id::text) order by p.fecha_inicio desc nulls last,p.id desc) from page p),'[]'::jsonb) as items`;

const JUGADORES_SQL = `
  with scoped as materialized (
    select distinct on (p.user_id)
      p.id, p.nombre, p.apellido, p.nombre_saludo, p.username, p.apodo, p.alias
    from public.jugadores_perfil p
    where p.user_id is not null and exists (
      select 1 from public.sede_jugadores sj
      where sj.user_id=p.user_id and sj.sede_id=any($1::bigint[])
        and sj.estado='activo' and sj.desvinculado_at is null
    )
    order by p.user_id,p.id asc
  ), page as (select * from scoped order by id asc limit $2 offset $3)
  select (select count(*)::text from scoped) as total,
    coalesce((select jsonb_agg(to_jsonb(p)||jsonb_build_object('id',p.id::text) order by p.id asc) from page p),'[]'::jsonb) as items`;

function unavailable(){return Object.assign(new Error('representante_data_unavailable'),{status:503});}
function publicId(value){
  if(!['string','number'].includes(typeof value)||!String(value).match(/^[1-9]\d*$/))throw unavailable();
  const id=Number(value);return Number.isSafeInteger(id)?id:String(value);
}
async function readPage(pool,sql,{ids,limit,offset}){
  if(!ids.length)return {rows:[],total:0};
  const result=await pool.query(sql,[ids,limit,offset]),row=result?.rows?.[0];
  if(result?.rows?.length!==1||!row||!['string','number'].includes(typeof row.total)||!/^\d+$/.test(String(row.total))||!Array.isArray(row.items))throw unavailable();
  const total=Number(row.total);
  if(!Number.isSafeInteger(total)||total<0||row.items.length>limit||row.items.length>total||row.items.length!==Math.min(limit,Math.max(0,total-offset)))throw unavailable();
  const seen=new Set();
  for(const item of row.items){if(!item||typeof item!=='object'||Array.isArray(item))throw unavailable();const id=publicId(item.id);if(seen.has(String(id)))throw unavailable();seen.add(String(id));}
  return {rows:row.items,total};
}
export async function listTorneos(pgPool,options){
  const page=await readPage(pgPool,TORNEOS_SQL,options),ids=new Set(options.ids);
  for(const row of page.rows)if(!Number.isSafeInteger(Number(row.sede_id))||!ids.has(Number(row.sede_id)))throw unavailable();
  return page;
}
export async function listJugadores(pgPool,options){
  const page=await readPage(pgPool,JUGADORES_SQL,options);
  return {...page,rows:page.rows.map(row=>({id:publicId(row.id),nombre:row.nombre??null,apellido:row.apellido??null,nombre_saludo:row.nombre_saludo??null,username:row.username??null,apodo:row.apodo??null,alias:row.alias??null}))};
}

export function mapTorneoPublic(row, venuesById) {
  const sedeId = row.sede_id != null ? Number(row.sede_id) : null;
  return {
    id: publicId(row.id),
    nombre: row.nombre ?? null,
    sede_id: sedeId,
    sede_nombre: venuesById?.get(sedeId)?.nombre ?? null,
    fecha_inicio: row.fecha_inicio ?? null,
    fecha_fin: row.fecha_fin ?? null,
    estado: row.estado ?? null,
    deporte: row.deporte ?? null,
    formato_equipo: row.formato_equipo ?? null,
  };
}
