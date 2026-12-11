/** Explicit API projection, shared by player and strict-admin review routes. */
export function altaSedeDto(row) {
  if (!row || row.id == null) return null;
  const result = {};
  for (const key of ['id','estado','alta_en','provisoria_hasta','dias_restantes','vencida']) {
    if (Object.hasOwn(row,key)) result[key] = row[key];
  }
  const aliases = {nombreSede:'nombre',canchasPadbol:'cantidad_canchas',pais:'pais',ciudad:'ciudad',direccion:'direccion'};
  for (const [key,dbKey] of Object.entries(aliases)) {
    if (Object.hasOwn(row,key)) result[key]=row[key];
    else if (Object.hasOwn(row,dbKey)) result[key]=row[dbKey];
  }
  return result;
}
export function altaSedeReviewDto(row) {
  const result=altaSedeDto(row);
  if (!result) return null;
  for (const key of ['titular_nombre','titular_email','titular_telefono','numero_licencia','horario_apertura','horario_cierre','precio_por_reserva','precio_60min','precio_90min','precio_120min','whatsapp_contacto','habilitada_en','revocada_en','motivo_revocacion']) {
    if(Object.hasOwn(row,key)) result[key]=row[key];
  }
  return result;
}
