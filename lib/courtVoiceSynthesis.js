import {createHash} from 'node:crypto';
import catalog from './courtVoiceCatalog.json' with {type:'json'};

export const COURT_VOICE_CATALOG_SHA256='604924eb676c8e07e5ac98e9641ad356ce3b6a2095daabf155e9ffbf4e07deff';
const catalogVersion='gus-2026-12-06-v3';
const hash=value=>createHash('sha256').update(value).digest('hex');
const canonical=value=>JSON.stringify(value);
const normalize=text=>text.normalize('NFC').replace(/\s+/gu,' ').trim();
const escape=text=>text.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
const format=Object.freeze({contentType:'audio/wav',sampleRateHz:24000,channels:1,bitsPerSample:16});
const profiles={
 tomas:{engine:'microsoft',voiceId:'es-AR-TomasNeural',locale:'es-AR',ratePercent:-4,pitchHz:0},
 tomasa:{engine:'microsoft',voiceId:'es-AR-ElenaNeural',locale:'es-AR',ratePercent:-4,pitchHz:0},
 guy:{engine:'microsoft',voiceId:'en-US-GuyNeural',locale:'en-US',ratePercent:-4,pitchHz:0},
 heart:{engine:'kokoro',voiceId:'af_heart',locale:'en-US',speed:1,phonemes:'en-us',modelVersion:'1.0',modelSha256:'04c658aec1b6008857c2ad10f8c589d4180d0ec427e7e6118ceb487e215c3cd0',voiceSha256:'d583ccff3cdca2f7fae535cb998ac07e9fcb90f09737b9a41fa2734ec44a8f0b'},
};
// Do not classify the package's Clara/Bruno examples as global fixed clips.
const fixedKeys=['puntos','tanteo_par','numeros_0_a_10','iguales_15','iguales_40','tie_break','super_tie_break','turno_15','turno_5','turno_1','fin_del_turno','balon_prestado'];
const fixed=Object.fromEntries(['es-AR','en'].map(locale=>[locale,new Set(fixedKeys.flatMap(key=>catalog[locale][key]??[]).map(normalize))]));
const result=code=>({ok:false,code});
const scopeMatch=(a,b)=>a&&a.sedeId===b.sedeId&&a.cancha===b.cancha&&a.matchId===b.matchId;
const copy=audio=>({...audio,bytes:Buffer.from(audio.bytes)});

/** In-process only. No provider, model, credentials, storage or network default.
 * Internal callers supply trusted roster text and scope, not browser payloads.
 * WAV PCM24k/mono16 is deliberately the only validated transport format.
 */
export function createCourtVoiceSynthesis({transports={},engineVersions={},fallbackProvider,clock=Date.now,limits={}}={}){
 const defaults={timeoutMs:8000,maxTextChars:500,maxAudioBytes:1048576,maxDurationSeconds:30,maxConcurrent:2,maxConcurrentPerCourt:1,maxWaiters:64,cacheMaxBytes:67108864,cacheMaxEntries:512,ttlMs:300000};
 const caps={timeoutMs:60000,maxTextChars:2000,maxAudioBytes:8388608,maxDurationSeconds:120,maxConcurrent:16,maxConcurrentPerCourt:16,maxWaiters:256,cacheMaxBytes:268435456,cacheMaxEntries:4096,ttlMs:86400000};
 if(typeof clock!=='function'||fallbackProvider!=null&&typeof fallbackProvider!=='function'||Object.keys(limits).some(k=>!(k in defaults)))throw TypeError('Invalid synthesis bindings');
 const config={...defaults,...limits};
 for(const[k,v]of Object.entries(config))if(!Number.isSafeInteger(v)||v<1||v>caps[k])throw TypeError('Invalid synthesis limit');
 for(const[k,fn]of Object.entries(transports))if(!['microsoft','kokoro'].includes(k)||typeof fn!=='function')throw TypeError('Invalid transport');
 const versions={};for(const engine of ['microsoft','kokoro']){const v=engineVersions[engine];if(v!=null&&(typeof v!=='string'||!v.trim()||v.length>100))throw TypeError('Invalid engine version');versions[engine]=v;}
 const cache=new Map(),inflight=new Map();let cacheBytes=0;
 const time=()=>{const n=clock();if(!Number.isFinite(n))throw Error('CLOCK');return n;};
 const remove=key=>{const entry=cache.get(key);if(entry){cacheBytes-=entry.audio.bytes.length;cache.delete(key);}};
 const prune=()=>{const now=time();for(const[k,v]of cache)if(v.expires<=now)remove(k);};
 function put(key,audio,scope){prune();if(audio.bytes.length>config.cacheMaxBytes)return;remove(key);while(cache.size>=config.cacheMaxEntries||cacheBytes+audio.bytes.length>config.cacheMaxBytes)remove(cache.keys().next().value);cache.set(key,{audio:copy(audio),scope,expires:time()+config.ttlMs});cacheBytes+=audio.bytes.length;}
 function audio(value){
  if(!value||value.contentType!==format.contentType||!(value.bytes instanceof Uint8Array)||value.bytes.byteLength>config.maxAudioBytes)throw Error('AUDIO');
  const bytes=Buffer.from(value.bytes);if(bytes.length<44||bytes.length>config.maxAudioBytes||bytes.toString('ascii',0,4)!=='RIFF'||bytes.toString('ascii',8,12)!=='WAVE'||bytes.readUInt32LE(4)+8!==bytes.length)throw Error('AUDIO');
  let fmt=false,data=0,offset=12;
  while(offset+8<=bytes.length){const kind=bytes.toString('ascii',offset,offset+4),length=bytes.readUInt32LE(offset+4),start=offset+8,end=start+length;if(end>bytes.length)throw Error('AUDIO');if(kind==='fmt '){if(fmt||length<16||bytes.readUInt16LE(start)!==1||bytes.readUInt16LE(start+2)!==1||bytes.readUInt32LE(start+4)!==24000||bytes.readUInt32LE(start+8)!==48000||bytes.readUInt16LE(start+12)!==2||bytes.readUInt16LE(start+14)!==16)throw Error('AUDIO');fmt=true;}if(kind==='data'){if(data||length<2||length%2)throw Error('AUDIO');data=length;}offset=end+(length%2);}
  if(offset!==bytes.length||!fmt||!data||data/48000>config.maxDurationSeconds)throw Error('AUDIO');
  if(value.sampleRateHz!=null&&value.sampleRateHz!==24000||value.channels!=null&&value.channels!==1)throw Error('AUDIO');
  return{bytes,...format,durationSeconds:data/48000};
 }
 function request(raw){
  if(!raw||typeof raw!=='object'||Object.keys(raw).some(k=>!['voice','locale','text','scope','signal'].includes(k)))throw Error('INPUT');
  const p=Object.hasOwn(profiles,raw.voice)?profiles[raw.voice]:null,locale=raw.locale==='en'?'en-US':raw.locale;
  if(!p||locale!==p.locale||typeof raw.text!=='string'||raw.text.length>config.maxTextChars||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(raw.text)||raw.signal!=null&&!(raw.signal instanceof AbortSignal))throw Error('INPUT');
  const text=normalize(raw.text);if(!text)throw Error('INPUT');
  let scope=null;
  if(raw.scope!=null){const s=raw.scope;if(typeof s!=='object'||Object.keys(s).some(k=>!['sedeId','cancha','matchId','rosterRevision'].includes(k))||![s.sedeId,s.cancha].every(n=>Number.isSafeInteger(n)&&n>0)||!['matchId','rosterRevision'].every(k=>typeof s[k]==='string'&&s[k].trim()===s[k]&&s[k].length>0&&s[k].length<=160&&!/[\x00-\x1f]/.test(s[k])))throw Error('INPUT');scope={sedeId:s.sedeId,cancha:s.cancha,matchId:s.matchId,rosterRevision:s.rosterRevision};}
  const catalogLocale=locale==='en-US'?'en':'es-AR';if(!scope&&!fixed[catalogLocale].has(text))throw Error('INPUT');
  let spokenText=text;for(const[from,to]of Object.entries(catalog[catalogLocale].pronunciacion_para_el_motor??{}).sort((a,b)=>b[0].length-a[0].length))if(text===normalize(from))spokenText=to;
  const profile={...p,adapterVersion:versions[p.engine]??null,format};
  const key=hash(canonical({catalogVersion,catalogSha256:COURT_VOICE_CATALOG_SHA256,profile,normalizedText:spokenText,locale,scope}));
  const ssml=p.engine==='microsoft'?`<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${locale}"><voice name="${p.voiceId}"><prosody rate="-4%" pitch="+0Hz">${escape(spokenText)}</prosody></voice></speak>`:null;
  return{key,scope,profile,text:spokenText,ssml,signal:raw.signal};
 }
 async function bounded(fn,signal){
  const child=new AbortController();let timer,abort;
  const stopped=new Promise((_,reject)=>{abort=()=>{child.abort();reject(Error('ABORTED'));};signal.addEventListener('abort',abort,{once:true});timer=setTimeout(()=>{child.abort();reject(Error('TIMEOUT'));},config.timeoutMs);if(signal.aborted)abort();});
  try{return await Promise.race([Promise.resolve().then(()=>{if(child.signal.aborted)throw Error('ABORTED');return fn(child.signal);}),stopped]);}
  finally{clearTimeout(timer);signal.removeEventListener('abort',abort);}
 }
 async function execute(job){
  const {req,controller}=job;
  try{
   if(!versions[req.profile.engine]||typeof transports[req.profile.engine]!=='function')throw Error('UNAVAILABLE');
   const payload={profile:structuredClone(req.profile),text:req.text,ssml:req.ssml,scope:req.scope?{...req.scope}:null};
   const clip=audio(await bounded(signal=>transports[req.profile.engine]({...payload,signal}),controller.signal));
   if(controller.signal.aborted)return result('ABORTED');put(req.key,clip,req.scope);return{ok:true,source:'synthesis',audio:clip};
  }catch{
   if(controller.signal.aborted)return result('ABORTED');
   if(!fallbackProvider)return result('UNAVAILABLE');
   try{
    const supplied=await bounded(signal=>fallbackProvider({voiceId:req.profile.voiceId,locale:req.profile.locale,signal}),controller.signal);
    const clip=audio(supplied);
    if(supplied.generic!==true||supplied.voiceId!==req.profile.voiceId||supplied.locale!==req.profile.locale||typeof supplied.reference!=='string'||!supplied.reference.trim()||supplied.reference.length>300||supplied.sha256!==hash(clip.bytes))throw Error('FALLBACK');
    if(controller.signal.aborted)return result('ABORTED');return{ok:true,source:'fallback',audio:clip};
   }catch{return result(controller.signal.aborted?'ABORTED':'UNAVAILABLE');}
  }
 }
 function subscribe(job,signal){
  if(signal?.aborted)return Promise.resolve(result('ABORTED'));
  if(job.waiters.size>=config.maxWaiters)return Promise.resolve(result('BUSY'));
  return new Promise(resolve=>{
   let settled=false;const finish=value=>{if(settled)return;settled=true;signal?.removeEventListener('abort',abort);job.waiters.delete(finish);if(job.done&&inflight.get(job.req.key)===job&&job.waiters.size===0)inflight.delete(job.req.key);resolve(value.ok?{...value,cacheKey:job.req.key,audio:copy(value.audio)}:value);};
   const abort=()=>{finish(result('ABORTED'));if(job.waiters.size===0)job.controller.abort();};
   job.waiters.add(finish);signal?.addEventListener('abort',abort,{once:true});job.promise.then(value=>finish(job.controller.signal.aborted?result('ABORTED'):value));if(signal?.aborted)abort();
  });
 }
 return Object.freeze({
  async synthesize(raw){
   let req;try{req=request(raw);}catch{return result('INVALID_REQUEST');}try{prune();}catch{return result('UNAVAILABLE');}
   if(req.signal?.aborted)return result('ABORTED');
   const hit=cache.get(req.key);if(hit){cache.delete(req.key);cache.set(req.key,hit);return{ok:true,source:'cache',cacheKey:req.key,audio:copy(hit.audio)};}
   let job=inflight.get(req.key);
   if(job?.controller.signal.aborted)job=null;
   if(!job){if(inflight.size>=config.maxConcurrent||req.scope&&[...inflight.values()].filter(j=>j.req.scope?.sedeId===req.scope.sedeId&&j.req.scope?.cancha===req.scope.cancha).length>=config.maxConcurrentPerCourt)return result('BUSY');job={req,controller:new AbortController(),waiters:new Set()};inflight.set(req.key,job);job.promise=execute(job).catch(()=>result('UNAVAILABLE')).finally(()=>{job.done=true;if(job.waiters.size===0&&inflight.get(req.key)===job)inflight.delete(req.key);});}
   return subscribe(job,req.signal);
  },
  invalidateScope(scope){for(const[k,v]of cache)if(scopeMatch(v.scope,scope))remove(k);for(const job of inflight.values())if(scopeMatch(job.req.scope,scope))job.controller.abort();},
  clear(){cache.clear();cacheBytes=0;for(const job of inflight.values())job.controller.abort();},
  stats(){prune();return{cacheEntries:cache.size,cacheBytes,inflight:inflight.size,waiters:[...inflight.values()].reduce((n,j)=>n+j.waiters.size,0)};},
 });
}
