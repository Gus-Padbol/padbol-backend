import {buildSedeCourtCatalog} from './sedeCourtCatalog.js';
const fail=(code)=>{throw Object.assign(new Error(code==='CANCHA_REQUERIDA'?'Elegí una cancha disponible.':'No pudimos verificar la cancha seleccionada para esta sede.'),{code,status:400})};
const positive=v=>/^[1-9][0-9]*$/.test(String(v??''))&&Number.isSafeInteger(Number(v))?Number(v):null;
function number(v){const m=String(v??'').trim().match(/^(?:cancha\s*)?([1-9][0-9]*)$/i);return m?positive(m[1]):null}
/** Keep physical FK separate from the visible reservation number. No fallback to court1. */
export async function resolveReservaCourtIdentity(db,{sede,body={}}){
 if(!sede||!positive(sede.id))fail('SEDE_INVALIDA');
 const rawId=body.cancha_id, id=rawId==null||rawId===''?null:positive(rawId);
 if(rawId!=null&&rawId!==''&&!id)fail('CANCHA_ID_INVALIDO');
 const label=String(body.cancha??body.cancha_nombre??body.canchaSeleccionada??'').trim();
 const num=number(label);
 if(!label&&!id)fail('CANCHA_REQUERIDA');
 const{data,error}=await db.from('canchas').select('*').eq('sede_id',sede.id);
 if(error)throw error;
 const rows=data??[];
 if(!rows.length){
  // Preserve explicit numeric legacy courts in venues with no configured catalog.
  if(id||!num||!buildSedeCourtCatalog(sede,[]).canchas_activas.some(c=>c.numero===num))fail('CANCHA_NO_VERIFICADA');
  return{numero:num,id:null,nombre:`Cancha ${num}`};
 }
 const courts=buildSedeCourtCatalog(sede,rows).canchas_activas.filter(c=>!['inactivo','cerrada','mantenimiento'].includes(String(c.estado??'').trim().toLowerCase()));
 const byId=id?courts.find(c=>Number(c.id)===id):null;
 const matches=label?courts.filter(c=>num!=null?c.numero===num:String(c.nombre||'').trim().toLowerCase()===label.toLowerCase()):[];
 if(id&&!byId)fail('CANCHA_NO_DISPONIBLE');
 if(label&&matches.length!==1)fail('CANCHA_NO_VERIFICADA');
 const selected=byId??matches[0];
 if(!selected||(byId&&label&&Number(matches[0].id)!==Number(byId.id)))fail('CANCHA_IDENTIDAD_INCONSISTENTE');
 return{numero:selected.numero,id:selected.id??null,nombre:selected.nombre||`Cancha ${selected.numero}`};
}
