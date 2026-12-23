import {createHash} from 'node:crypto';
import sharp from 'sharp';
import {canAdministerSedeAlta} from './sedeAltaLifecycle.js';
import {sedeOperationAuditEnabled,appendSedeOperationAudit,auditSummary} from './sedeOperationAudit.js';
const fail=(status,code)=>Object.assign(new Error(code),{status,code});
export async function validateCover(body){
 if(body?.portada_qa!==true||typeof body.foto_base64!=='string'||body.foto_base64.length>6990510||!Number.isSafeInteger(body.expected_revision)||body.expected_revision<0)throw fail(400,'COVER_INVALID');
 const raw=body.foto_base64;
 if(!raw.length||raw.length%4||!/^[A-Za-z0-9+/]*={0,2}$/.test(raw))throw fail(400,'COVER_INVALID');
 const bytes=Buffer.from(raw,'base64');
 if(bytes.toString('base64')!==raw||bytes.length>5*1024*1024)throw fail(400,'COVER_SIZE_INVALID');
 let meta;try{meta=await sharp(bytes,{limitInputPixels:40_000_000}).metadata();}catch{throw fail(400,'COVER_IMAGE_INVALID');}
 try{await sharp(bytes,{limitInputPixels:40_000_000}).resize(1,1).toBuffer();}catch{throw fail(400,'COVER_IMAGE_INVALID');}
 const ext={jpeg:'jpg',png:'png',webp:'webp'}[meta.format];
 if(!ext||meta.pages>1||meta.width<1600||meta.height<900||meta.width/meta.height<1.7||meta.width/meta.height>1.85)throw fail(400,'COVER_DIMENSIONS_INVALID');
 const mime=meta.format==='jpeg'?'image/jpeg':`image/${meta.format}`;
 if(body.mime_type!==mime)throw fail(400,'COVER_MIME_INVALID');
 return {bytes,ext,mime,hash:createHash('sha256').update(bytes).digest('hex')};
}
const validMeta=(value,sedeId)=>value&&Number.isSafeInteger(value.revision)&&value.revision>0&&/^[a-f0-9]{64}$/.test(value.hash)&&new RegExp(`^${sedeId}/fotos/portada_${value.hash}\\.(?:png|jpg|webp)$`).test(value.path);
export async function ensurePrivateCoverBucket(storage){
 const mime=['image/jpeg','image/png','image/webp'];
 const compatible=data=>data?.id==='sedes'&&data.public===false&&Number(data.file_size_limit)===5*1024*1024&&Array.isArray(data.allowed_mime_types)&&JSON.stringify([...data.allowed_mime_types].sort())===JSON.stringify(mime);
 let result=await storage.getBucket('sedes');
 if(result.error){
  // Storage may use HTTP400 for a structured404/NoSuchBucket response.
  // The installed SDK preserves both fields. Never classify auth/server errors
  // as absence, even when their payload contains a conflicting404 marker.
  const http=Number(result.error.status??result.error.statusCode);
  const code=String(result.error.statusCode??result.error.code??'');
  if(!([400,404].includes(http)&&(code==='404'||code==='NoSuchBucket'||http===404&&!code)))throw fail(503,'COVER_BUCKET_UNAVAILABLE');
  // Only the existing QA service-role SDK, after authenticated DB scope/CAS.
  // No policies, grants, ACL updates, conversion, credentials or other service.
  const created=await storage.createBucket('sedes',{public:false,fileSizeLimit:5*1024*1024,allowedMimeTypes:mime});
  result=await storage.getBucket('sedes');
  if(created.error&&result.error)throw fail(503,'COVER_BUCKET_CREATE_FAILED');
 }
 if(result.error||!compatible(result.data))throw fail(409,'COVER_BUCKET_CONFIG_CONFLICT');
 return true;
}
export function createSedeCoverStore({pool,storage,env=process.env}){
 const auditEnabled=()=>sedeOperationAuditEnabled(env);
 async function scope(actor,sedeId,fn){
  if(!Number.isSafeInteger(sedeId)||sedeId<1||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(actor||''))throw fail(400,'SCOPE_INVALID');
  // Exact QA admission BEFORE any database lease or storage call (save + read).
  const audit=auditEnabled();
  if(audit&&!pool?.connect)throw fail(503,'QA_AUDIT_POOL_UNAVAILABLE');
  const c=await pool.connect();
  try{
   await c.query('begin');
   const roles=(await c.query('select role,sede_id from public.user_roles where user_id=$1 for share',[actor])).rows;
   let grantedRole=null;
   if(audit){
    if(roles.length!==1)throw fail(403,'COVER_ROLE_AMBIGUOUS');
    const r=roles[0];
    if(r.role!=='super_admin'&&!(r.role==='admin_club'&&Number(r.sede_id)===sedeId))throw fail(403,'COVER_ROLE_FORBIDDEN');
    grantedRole=r.role;
   }else if(!roles.some(r=>r.role==='super_admin'||r.role==='admin_club'&&Number(r.sede_id)===sedeId)){
    throw fail(403,'FORBIDDEN');
   }
   const row=(await c.query('select id,alta_estado,provisoria_hasta,tipo_sede,licencia_activa from public.sedes where id=$1 for update',[sedeId])).rows[0];
   if(!row)throw fail(404,'SEDE_NOT_FOUND');
   const now=(await c.query('select clock_timestamp() as now')).rows[0].now;
   if(!canAdministerSedeAlta(row,{now:new Date(now)}))throw fail(409,'VENUE_UNAVAILABLE');
   const result=await fn(c,grantedRole,audit);await c.query('commit');return result;
  }catch(error){await c.query('rollback');throw error;}finally{c.release();}
 }
 async function settings(c,id){return (await c.query('select revision,settings from public.sedes_mi_sede_settings where sede_id=$1',[id])).rows[0]||{revision:0,settings:{}};}
 async function sign(meta,sedeId){
  if(!meta)return {revision:0,hash:null,url:null,expires_in:300};
  if(!validMeta(meta,sedeId))throw fail(503,'COVER_METADATA_INVALID');
  const signed=await storage.from('sedes').createSignedUrl(meta.path,300);
  if(signed.error||typeof signed.data?.signedUrl!=='string'||!signed.data.signedUrl.startsWith('https://'))throw fail(503,'COVER_SIGN_FAILED');
  return {revision:meta.revision,hash:meta.hash,url:signed.data.signedUrl,expires_in:300};
 }
 return {
  read:(actor,id)=>scope(actor,id,async c=>({qa_only:true,sede_id:id,...await sign((await settings(c,id)).settings.portada_qa,id)})),
  async save(actor,sedeId,body,actorName=null){
   const image=await validateCover(body);
   return scope(actor,sedeId,async (c,grantedRole,audit)=>{
    const current=await settings(c,sedeId),old=current.settings.portada_qa;
    if(old&&!validMeta(old,sedeId))throw fail(503,'COVER_METADATA_INVALID');
    if(old?.hash===image.hash)return {qa_only:true,sede_id:sedeId,idempotent:true,...await sign(old,sedeId)};
    if((old?.revision||0)!==body.expected_revision)throw fail(409,'COVER_VERSION_CONFLICT');
    if(current.revision>=2147483647||(old?.revision||0)>=2147483647)throw fail(409,'COVER_VERSION_EXHAUSTED');
    await ensurePrivateCoverBucket(storage);
    const path=`${sedeId}/fotos/portada_${image.hash}.${image.ext}`,bucket=storage.from('sedes');
    const uploaded=await bucket.upload(path,image.bytes,{contentType:image.mime,upsert:false});
    if(uploaded.error){
     if(!['409','Duplicate'].includes(String(uploaded.error.statusCode||uploaded.error.code)))throw fail(503,'COVER_UPLOAD_FAILED');
     const existing=await bucket.download(path);
     if(existing.error||!existing.data||createHash('sha256').update(Buffer.from(await existing.data.arrayBuffer())).digest('hex')!==image.hash)throw fail(409,'COVER_OBJECT_CONFLICT');
    }
    const meta={path,hash:image.hash,revision:(old?.revision||0)+1};
    // Reuse the existing settings row, same venue lock and revision protocol.
    // No gallery rewrite, signed token persistence, new table, policy or grant.
    await c.query(`insert into public.sedes_mi_sede_settings(sede_id,revision,settings,updated_by) values($1,$2,$3::jsonb,$4)
     on conflict(sede_id) do update set revision=excluded.revision,settings=excluded.settings,updated_by=excluded.updated_by,updated_at=clock_timestamp()`,[sedeId,current.revision+1,JSON.stringify({...current.settings,portada_qa:meta}),actor]);
    const checked=(await settings(c,sedeId)).settings.portada_qa;
    if(checked?.hash!==image.hash||checked?.revision!==meta.revision)throw fail(503,'COVER_READBACK_FAILED');
    if(audit&&grantedRole){
     await appendSedeOperationAudit(c,{sedeId,actor:{id:actor,name:typeof actorName==='string'&&actorName.trim()?actorName.trim().slice(0,200):null,rol:grantedRole},accion:'sede_cover:update',resumen:auditSummary('sede_cover:update',[]),revision:meta.revision});
    }
    return {qa_only:true,sede_id:sedeId,idempotent:false,...await sign(checked,sedeId)};
   });
  },
  // Caller MUST pass only rows already authorized by existing visibility checks.
  // No independent discovery of venues, public listing, or signing arbitrary paths.
  async decorateVisible(rows){
   if(!Array.isArray(rows)||!rows.length)return rows;
   const ids=rows.map(r=>Number(r.id));if(ids.some(id=>!Number.isSafeInteger(id)||id<1))throw fail(400,'SCOPE_INVALID');
   const configs=(await pool.query('select sede_id,settings from public.sedes_mi_sede_settings where sede_id=any($1::bigint[])',[ids])).rows;
   const byId=new Map(configs.map(r=>[Number(r.sede_id),r.settings?.portada_qa]));
   return Promise.all(rows.map(async row=>{
    const meta=byId.get(Number(row.id));if(!meta)return row;
    const cover=await sign(meta,Number(row.id));
    return {...row,foto_portada:cover.url,hero_foto_url:cover.url,cover_qa_expires_in:cover.expires_in};
   }));
  }
 };
}
