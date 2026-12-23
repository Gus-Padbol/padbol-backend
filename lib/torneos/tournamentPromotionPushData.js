const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const fail=()=>Object.assign(new Error('Contrato de aviso de torneo inválido'),{status:400,code:'PUSH_TOURNAMENT_CONTRACT_INVALID'});
const id=value=>{if(!/^[1-9]\d*$/.test(String(value))||!Number.isSafeInteger(Number(value)))throw fail();return Number(value);};
/** Explicit v1 wire projection. Legacy tournament push data uses its existing path. */
export function sanitizeTournamentPromotionPushData(input){
 if(input?.type!=='torneo_nuevo'||input.contract_version!==1||!UUID.test(String(input.recipient_user_id||'')))throw fail();
 const tid=id(input.torneo_id),sede=id(input.sede_id),notification=id(input.notification_id),recipient=input.recipient_user_id.toLowerCase();
 if(input.route!=null&&input.route!=='TorneoDetalle'||input.params?.torneoId!=null&&id(input.params.torneoId)!==tid||input.notificationId!=null&&id(input.notificationId)!==notification)throw fail();
 const native=input.deepLink??`padbolmatch://torneo/${tid}`,web=`/torneos/${tid}`;
 if(![`padbolmatch://torneo/${tid}`,`padbolmatchqa://torneo/${tid}`].includes(native)||input.webDeepLink!=null&&input.webDeepLink!==web)throw fail();
 return {type:'torneo_nuevo',contract_version:1,torneo_id:tid,sede_id:sede,notification_id:notification,recipient_user_id:recipient,route:'TorneoDetalle',params:{torneoId:tid},notificationId:notification,deepLink:native,webDeepLink:web};
}
/** Queue/inbox receipt -> existing transport data, without claiming/sending a job.
 * QA application scheme is explicit; no token, phone, profile or arbitrary URL. */
export function buildQaTournamentPromotionPushData(job){
 const p=job?.payload;
 if(job?.source!=='qa_tournament_notice_queue_v1'||job.category!=='marketing'||job.event_type!=='torneo_nuevo'||p?.contract_version!==1||p.inbox?.state!=='created')throw fail();
 const data=sanitizeTournamentPromotionPushData({type:'torneo_nuevo',contract_version:1,torneo_id:p.torneo_id,sede_id:p.sede_id,notification_id:p.inbox.notification_id,recipient_user_id:p.user_id,deepLink:`padbolmatchqa://torneo/${id(p.torneo_id)}`});
 if(job.idempotency_key!==`j38:v1:${data.torneo_id}:${data.recipient_user_id}`)throw fail();
 return data;
}
export function qaTournamentPromotionTransportKey(job){const data=buildQaTournamentPromotionPushData(job);return `j38:os:v1:${data.torneo_id}:${data.recipient_user_id}`;}
