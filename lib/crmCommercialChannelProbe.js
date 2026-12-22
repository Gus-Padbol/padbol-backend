// Existing Meta QA preflight snapshot is the only real channel probe available without
// adding a provider. Startup owns the runner; channels/reconnect only read its completed
// safe result. Never treat configure, callback existence or a fresh timestamp as verified.
export function createCommercialChannelProbe({readSnapshot}={}){
  if(typeof readSnapshot!=='function')throw Error('COMMERCIAL_CHANNEL_PROBE_CONFIG_INVALID');
  const evidenceKeys=Object.freeze(['wabaAppSubscribed','sandboxPhoneMatches','phoneBelongsToWaba','webhookCallbackMatches','messagesFieldSubscribed','webhookSubscriptionActive','phoneConnected','phoneVerified']);
  return async function channelProbe({key=null,reconnect=false}={}){
    if(reconnect)return {channel:key,connected:false,verified:false,reconnectAttempted:false,sent:false,reason:'CHANNEL_RECONNECT_UNSUPPORTED'};
    if(key!==null&&key!=='whatsapp')return {channels:[],verified:false,reason:'CHANNEL_PROBE_UNSUPPORTED'};
    let snapshot;
    try{snapshot=await readSnapshot();}catch{return {channels:[],verified:false,reason:'CHANNEL_PROBE_UNAVAILABLE'};}
    if(!snapshot||!snapshot.result||typeof snapshot.checkedAt!=='string')return {channels:[],verified:false,reason:'CHANNEL_PROBE_PENDING'};
    const checkedAt=snapshot.checkedAt;
    const validCheckedAt=Number.isFinite(Date.parse(checkedAt))&&new Date(checkedAt).toISOString()===checkedAt;
    if(!validCheckedAt)return {channels:[],verified:false,reason:'CHANNEL_PROBE_SNAPSHOT_INVALID'};
    const safe=snapshot.result;
    const complete=evidenceKeys.every(name=>typeof safe[name]==='boolean')&&typeof safe.metaPreflightPassed==='boolean'&&typeof safe.code==='string'&&safe.code.length>0;
    if(!complete)return {channels:[],verified:false,reason:'CHANNEL_PROBE_SNAPSHOT_INCOMPLETE',checkedAt};
    const connected=safe.metaPreflightPassed===true&&evidenceKeys.every(name=>safe[name]===true);
    return {channels:[{key:'whatsapp',connected,verified:true,reason:connected?'ready':String(safe.code),checkedAt}],verified:true,checkedAt};
  };
}
