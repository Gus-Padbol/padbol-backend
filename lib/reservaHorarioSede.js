/** One civil-calendar schedule resolver for availability/create/checkout. */
const DAY_MIN=1440;
const HHMM=/^([01]\d|2[0-3]):[0-5]\d$/;
function minutes(value){
  const s=String(value??'').trim();
  if(!HHMM.test(s))return null;
  return Number(s.slice(0,2))*60+Number(s.slice(3,5));
}
function calendar(fecha){
  if(typeof fecha!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(fecha))return null;
  const [y,m,d]=fecha.split('-').map(Number);const dt=new Date(0);
  dt.setUTCFullYear(y,m-1,d);dt.setUTCHours(0,0,0,0);
  return dt.getUTCFullYear()===y&&dt.getUTCMonth()===m-1&&dt.getUTCDate()===d?dt:null;
}
function shift(fecha,days){const d=calendar(fecha);d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);}
function shape(raw){
  return raw&&typeof raw==='object'&&!Array.isArray(raw)&&raw.version===1?
    {schedule:Array.isArray(raw.schedule)?raw.schedule:[],specialDays:Array.isArray(raw.specialDays)?raw.specialDays:[]}:null;
}
function fromFranjas(franjas=[]){
  const out=[];
  for(const f of franjas){const a=minutes(f?.desde),b=minutes(f?.hasta);if(a!=null&&b!=null&&a!==b)out.push({startMin:a,endMin:b<a?b+DAY_MIN:b});}
  return out;
}
function legacy(sede){
  // Scalar legacy values may include seconds; retain their historical HH:MM projection.
  const a=minutes(String(sede?.horario_apertura??'').slice(0,5))??600;
  const b=minutes(String(sede?.horario_cierre??'').slice(0,5))??1380;
  return [{startMin:a,endMin:b<=a?b+DAY_MIN:b}];
}
function specialFor(parsed,date){return parsed?.specialDays.find(d=>d?.fecha===date);}
function ownWindows(sede,parsed,date){
  const special=specialFor(parsed,date);
  if(special)return special.cerrado===true?[]:fromFranjas(special.franjas);
  // Retain V3 special-only/empty-weekly inheritance contract.
  if(!parsed||parsed.schedule.length===0)return legacy(sede);
  const day=calendar(date).getUTCDay();
  return parsed.schedule.filter(g=>Array.isArray(g?.dias)&&g.dias.includes(day)).flatMap(g=>fromFranjas(g.franjas));
}
function merge(windows){
  const out=[];
  for(const w of windows.filter(w=>w.endMin>w.startMin).sort((a,b)=>a.startMin-b.startMin)){
    const last=out.at(-1);if(last&&w.startMin<=last.endMin)last.endMin=Math.max(last.endMin,w.endMin);else out.push({...w});
  }
  return out;
}
function civilWindows(sede,parsed,date){
  const own=ownWindows(sede,parsed,date).map(w=>({startMin:w.startMin,endMin:Math.min(w.endMin,DAY_MIN)}));
  // An explicit special day overrides the entire civil date, including incoming tails.
  if(!specialFor(parsed,date))for(const w of ownWindows(sede,parsed,shift(date,-1))){
    if(w.endMin>DAY_MIN)own.push({startMin:0,endMin:w.endMin-DAY_MIN});
  }
  return merge(own);
}
export function ventanasHorarioSede(sede,fechaISO){
  // Strict date before EVERY branch, including scalar legacy.
  if(!calendar(fechaISO))return [];
  const parsed=shape(sede?.franjas_horarias);
  const out=civilWindows(sede,parsed,fechaISO);
  const next=civilWindows(sede,parsed,shift(fechaISO,1));
  const midnight=next.find(w=>w.startMin===0);
  // Extend only where the next civil date is actually open continuously from00:00.
  if(midnight)for(const w of out)if(w.endMin===DAY_MIN)w.endMin+=midnight.endMin;
  return out.map(w=>({...w,cruzaMedianoche:w.endMin>DAY_MIN}));
}
export function estaAbiertoParaReserva(sede,fechaISO,hora,duracionMinutos){
  const start=minutes(hora),dur=Number(duracionMinutos);
  if(start==null||!Number.isFinite(dur)||dur<15)return false;
  return ventanasHorarioSede(sede,fechaISO).some(w=>start>=w.startMin&&start+dur<=w.endMin);
}
export {DAY_MIN};
