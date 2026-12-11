/** Optional reservation metadata, never a fee/inventory/payment instruction.
 * NULL means not recorded; historical/omitted clients must not become 'propio'.
 */
export function parseReservaBalon(value) {
  if(value===undefined||value===null||value==='propio'||value==='prestado')return value;
  throw Object.assign(new Error('Balón inválido: usa propio o prestado'),{status:400,code:'RESERVA_BALON_INVALIDO'});
}
export const reservaBalonDto=value=>value==='propio'||value==='prestado'?value:null;
export function parseIncluirBalon(value) {
  if(value===undefined||value==='0')return false;
  if(value==='1')return true;
  throw Object.assign(new Error('incluir_balon debe ser 0 o 1'),{status:400,code:'RESERVA_BALON_QUERY_INVALIDA'});
}
export function reservaBalonSchemaError(error) {
  if(['42703','PGRST204'].includes(error?.code)&&/\bbalon\b/i.test(String(error?.message||'')))
    return Object.assign(new Error('Campo balón no disponible; migración pendiente'),{status:503,code:'RESERVA_BALON_SCHEMA_PENDIENTE'});
  return null;
}
