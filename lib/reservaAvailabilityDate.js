const DAY=86400000;
function utcDay(raw){
 const s=String(raw??'').slice(0,10);if(!/^\d{4}-\d{2}-\d{2}$/.test(s))throw Object.assign(new Error('Fecha inválida'),{status:400});
 const d=Date.parse(s+'T00:00:00Z');if(!Number.isFinite(d)||new Date(d).toISOString().slice(0,10)!==s)throw Object.assign(new Error('Fecha inválida'),{status:400});return d;
}
/** Calendar-day offsets, matching existing local-wall-clock tsrange SQL semantics. */
export function reservaAvailabilityDates(fecha){const d=utcDay(fecha);return[-1,0,1].map(n=>new Date(d+n*DAY).toISOString().slice(0,10))}
export function withAvailabilityDateOffset(row,fecha){
 if(!row)return row;
 const offset=row.fecha==null?0:(utcDay(row.fecha)-utcDay(fecha))/DAY*1440;
 return{...row,_availability_day_offset_min:offset};
}
