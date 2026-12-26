const allowed=new Set(['lista','banda','velocidad','cierre','cierreSec','pausa','idle','club','mascara']);
const invalid=()=>Object.assign(new Error('Revisa la configuración de pantalla y sponsors.'),{status:400});
export function normalizeScreenConfig(raw){
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).some(k=>!allowed.has(k)))throw invalid();
 for(const k of ['banda','cierre','idle','club'])if(typeof raw[k]!=='boolean')throw invalid();
 if(!['lenta','normal','rapida'].includes(raw.velocidad)||!['now','30','off'].includes(raw.pausa)||![10,20,30].includes(raw.cierreSec)||!Array.isArray(raw.lista)||raw.lista.length>12)throw invalid();
 if(raw.mascara!==undefined&&!['inicial','actual','hibrida','arena','modotv','led'].includes(raw.mascara))throw invalid();
 const ids=new Set();let closing=0;
 const lista=raw.lista.map(s=>{
  if(!s||Object.keys(s).some(k=>!['id','nombre','frase','logo','banda','cierre'].includes(k)))throw invalid();
  const id=String(s.id??'');if(!/^[a-zA-Z0-9_-]{1,80}$/.test(id)||ids.has(id))throw invalid();ids.add(id);
  if(typeof s.nombre!=='string'||!s.nombre.trim()||s.nombre.trim().length>80||typeof s.frase!=='string'||s.frase.length>160||typeof s.logo!=='string'||s.logo.length>90000||typeof s.banda!=='boolean'||typeof s.cierre!=='boolean')throw invalid();
  if(s.logo&&!/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(s.logo)){let url;try{url=new URL(s.logo)}catch{throw invalid()}if(url.protocol!=='https:'||url.username||url.password)throw invalid();}
  if(s.cierre)closing++;return{id,nombre:s.nombre.trim(),frase:s.frase.trim(),logo:s.logo,banda:s.banda,cierre:s.cierre};
 });if(closing>1||JSON.stringify(raw).length>750000)throw invalid();return{...raw,lista};
}
