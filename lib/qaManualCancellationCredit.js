// Applies only through the already attested QA agenda runtime.
// Preserve historical non-manual cancellation policy and its >24h threshold.
const lower=value=>typeof value==='string'?value.trim().toLowerCase():'';
const money=value=>['number','string'].includes(typeof value)&&String(value).trim()!==''&&Number.isFinite(Number(value))&&Number(value)>=0?Number(value):null;
export function isQaManualCancellation(row){
 return lower(row?.payment_provider)==='manual'||['pendiente_pago_manual','pendiente_pago_efectivo'].includes(lower(row?.estado))
  ||Boolean(row?.pricing_snapshot&&typeof row.pricing_snapshot==='object'&&row.pricing_snapshot.pago_en_sede)
  ||(!row?.payment_provider&&!row?.mp_payment_id&&!row?.stripe_payment_intent_id&&!row?.stripe_checkout_session_id&&['pendiente','pendiente_cobro'].includes(lower(row?.pago_estado)));
}
export function qaManualCancellationCreditAmount(row){
 const price=money(row?.precio);if(price===null||price===0)return 0;
 if(!isQaManualCancellation(row))return price;
 const paid=money(row.monto_pagado);
 // A booking price is a debt, not proof of payment. Never mint its unpaid balance.
 return paid===null?0:Math.min(price,paid);
}
