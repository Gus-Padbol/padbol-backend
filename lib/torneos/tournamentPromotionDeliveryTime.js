import {DateTime} from 'luxon';

const unavailable=()=>Object.assign(new Error('No se pudo comprobar la hora local del jugador.'),{status:409,code:'PROMOTION_PLAYER_CLOCK_UNKNOWN'});

/** Pure delivery plan. The caller supplies an authoritative server instant and
 * the player's actual IANA zone, never a guessed country/venue/process zone.
 * This does not enqueue, send or change a notification/preference. */
export function tournamentPromotionDeliveryTime({timeZone,now=new Date()}={}){
 const timestamp=now instanceof Date?now.getTime():typeof now==='number'?now:NaN;
 if(!Number.isFinite(timestamp)||typeof timeZone!=='string'||!timeZone.trim())throw unavailable();
 const zone=timeZone.trim();
 try{new Intl.DateTimeFormat('en',{timeZone:zone}).format(new Date(timestamp));}catch{throw unavailable();}
 const local=DateTime.fromMillis(timestamp,{zone});
 if(!local.isValid)throw unavailable();
 const quiet=local.hour<9||local.hour>=22;
 const delivery=quiet?(local.hour>=22?local.plus({days:1}):local).startOf('day').set({hour:9,minute:0,second:0,millisecond:0}):local;
 if(!delivery.isValid||delivery.toMillis()<timestamp||(quiet&&delivery.hour!==9))throw unavailable();
 return {quiet,timeZone:zone,localDate:local.toISODate(),notBefore:delivery.toUTC().toISO()};
}
