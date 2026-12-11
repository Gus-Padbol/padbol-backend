import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash}from'node:crypto';
import fs from'node:fs';
import{createCourtVoiceSynthesis,COURT_VOICE_CATALOG_SHA256}from'./courtVoiceSynthesis.js';
const hash=v=>createHash('sha256').update(v).digest('hex');
function wav(size=48){const b=Buffer.alloc(size);b.write('RIFF');b.writeUInt32LE(size-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(24000,24);b.writeUInt32LE(48000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(size-44,40);return{bytes:b,contentType:'audio/wav',sampleRateHz:24000,channels:1};}
const fixed={voice:'tomasa',locale:'es-AR',text:'Iguales'};
const named={voice:'tomasa',locale:'es-AR',text:'Juego para Ana y Bruno',scope:{sedeId:1,cancha:1,matchId:'matchA',rosterRevision:'r1'}};
const factory=options=>createCourtVoiceSynthesis({engineVersions:{microsoft:'adapter1',kokoro:'onnx1'},transports:{microsoft:async()=>wav(),kokoro:async()=>wav()},...options});
const gate=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};};
const tick=()=>new Promise(r=>setImmediate(r));
test('catalog byteexact and fixed recipes/SSML escaping/locale voice allowlist authoritative',async()=>{
 assert.equal(hash(fs.readFileSync(new URL('./courtVoiceCatalog.json',import.meta.url))),COURT_VOICE_CATALOG_SHA256);
 const calls=[];const m=factory({transports:{microsoft:async p=>{calls.push(p);return wav();},kokoro:async p=>{calls.push(p);return wav();}}});
 for(const [voice,locale,id]of [['tomas','es-AR','es-AR-TomasNeural'],['tomasa','es-AR','es-AR-ElenaNeural'],['guy','en','en-US-GuyNeural'],['heart','en-US','af_heart']]){assert.equal((await m.synthesize({...named,voice,locale})).ok,true);assert.equal(calls.at(-1).profile.voiceId,id);}
 assert.equal(calls[0].profile.ratePercent,-4);assert.equal(calls[0].profile.pitchHz,0);assert.equal(calls[3].profile.speed,1);assert.equal(calls[3].profile.modelVersion,'1.0');assert.equal(calls[3].profile.format.sampleRateHz,24000);
 const escaped=await m.synthesize({...named,text:'Juego para <Ana> & "Bob"'});assert.equal(escaped.ok,true);assert.match(calls.at(-1).ssml,/&lt;Ana&gt; &amp; &quot;Bob&quot;/);assert.match(calls.at(-1).ssml,/rate="-4%" pitch="\+0Hz"/);
 await m.synthesize({...fixed,text:'Tie-break'});assert.equal(calls.at(-1).text,'Tái breik');
 for(const request of [{...fixed,voice:'heart'},{...fixed,voice:'constructor',locale:undefined},{...fixed,locale:'en'},{...fixed,parameters:{rate:1}},{...fixed,text:'Juego para Clara y Bruno'},{...named,scope:{...named.scope,rosterRevision:''}},{...fixed,text:'\0bad'}])assert.equal((await m.synthesize(request)).code,'INVALID_REQUEST');
});
test('NFC whitespace dedupe, named club/match/roster isolation and engine version keys',async()=>{
 let count=0;const m=factory({transports:{microsoft:async()=>{count++;return wav();}}});
 const first=await m.synthesize({...fixed,text:'  Iguales \n'});assert.equal((await m.synthesize(fixed)).source,'cache');assert.equal(count,1);
 const a=await m.synthesize(named);for(const scope of [{...named.scope,sedeId:2},{...named.scope,matchId:'matchB'},{...named.scope,rosterRevision:'r2'},{...named.scope,cancha:2}])assert.notEqual((await m.synthesize({...named,scope})).cacheKey,a.cacheKey);
 const changed=factory({engineVersions:{microsoft:'adapter2'}});assert.notEqual((await changed.synthesize(fixed)).cacheKey,first.cacheKey);
 const accent=await m.synthesize({...named,text:'Juego para Jose\u0301'});assert.equal((await m.synthesize({...named,text:'Juego para José'})).cacheKey,accent.cacheKey);
 first.audio.bytes.fill(0);assert.equal((await m.synthesize(fixed)).audio.bytes.toString('ascii',0,4),'RIFF');
});
test('LRU entry/byte caps and TTL bounded, oversized valid audio not cached',async()=>{
 let now=100,calls=0;const m=factory({clock:()=>now,limits:{cacheMaxEntries:2,cacheMaxBytes:96,ttlMs:10},transports:{microsoft:async()=>{calls++;return wav();}}});
 await m.synthesize({...fixed,text:'cero'});await m.synthesize({...fixed,text:'quince'});await m.synthesize({...fixed,text:'cero'});await m.synthesize({...fixed,text:'treinta'});assert.equal((await m.synthesize({...fixed,text:'cero'})).source,'cache');assert.equal((await m.synthesize({...fixed,text:'quince'})).source,'synthesis');assert.equal(m.stats().cacheBytes,96);assert.equal(m.stats().cacheEntries,2);
 now=111;assert.equal((await m.synthesize(fixed)).source,'synthesis');assert.equal(m.stats().cacheEntries,1);
 const small=factory({limits:{cacheMaxBytes:47}});await small.synthesize(fixed);assert.equal(small.stats().cacheBytes,0);
});
test('one in-flight transport shared; abort one caller does not cancel another or leak listeners',async()=>{
 const wait=gate();let calls=0,signal;const m=factory({transports:{microsoft:async p=>{calls++;signal=p.signal;return wait.promise;}}});const a=new AbortController(),b=new AbortController();const pa=m.synthesize({...fixed,signal:a.signal}),pb=m.synthesize({...fixed,signal:b.signal});await tick();assert.equal(calls,1);a.abort();assert.equal((await pa).code,'ABORTED');assert.equal(signal.aborted,false);wait.resolve(wav());assert.equal((await pb).ok,true);await tick();assert.deepEqual(m.stats(),{cacheEntries:1,cacheBytes:48,inflight:0,waiters:0});
});
test('all caller abort cancels transport and late completion never warms cache',async()=>{
 const wait=gate();let signal;const m=factory({transports:{microsoft:async p=>{signal=p.signal;return wait.promise;}}});const c=new AbortController(),pending=m.synthesize({...named,signal:c.signal});await tick();c.abort();assert.equal((await pending).code,'ABORTED');assert.equal(signal.aborted,true);wait.resolve(wav());await tick();assert.equal(m.stats().cacheEntries,0);assert.equal(m.stats().inflight,0);
});
test('scope invalidation cancels only matching private work; fixed cache survives',async()=>{
 const wait=gate();const m=factory({transports:{microsoft:async p=>p.scope?wait.promise:wav()}});await m.synthesize(fixed);const pending=m.synthesize(named);await tick();m.invalidateScope(named.scope);assert.equal((await pending).code,'ABORTED');wait.resolve(wav());await tick();assert.equal((await m.synthesize(fixed)).source,'cache');assert.equal(m.stats().inflight,0);
});
test('global/per-court concurrency and same-key waiter caps reject without new transport work',async()=>{
 const wait=gate();let calls=0;const m=factory({limits:{maxConcurrent:1,maxWaiters:1},transports:{microsoft:async()=>{calls++;return wait.promise;}}});const pending=m.synthesize(named);await tick();assert.equal((await m.synthesize(named)).code,'BUSY');assert.equal((await m.synthesize(fixed)).code,'BUSY');assert.equal(calls,1);wait.resolve(wav());assert.equal((await pending).ok,true);
 const wait2=gate();const n=factory({transports:{microsoft:async()=>wait2.promise}});const p=n.synthesize(named);await tick();assert.equal((await n.synthesize({...named,text:'Otro texto'})).code,'BUSY');wait2.resolve(wav());await p;
});
test('timeouts abort ignored transport, preserve caps and require explicit valid generic fallback',async()=>{
 let signal;const m=factory({limits:{timeoutMs:10},transports:{microsoft:p=>{signal=p.signal;return new Promise(()=>{});}}});assert.deepEqual(await m.synthesize(fixed),{ok:false,code:'UNAVAILABLE'});assert.equal(signal.aborted,true);await tick();assert.equal(m.stats().inflight,0);
 const fallback=()=>({...wav(),generic:true,voiceId:'es-AR-ElenaNeural',locale:'es-AR',sha256:hash(wav().bytes),reference:'approved-generic-manifest:test-only'});
 let calls=0;const n=factory({transports:{microsoft:async()=>{calls++;throw Error('secret provider token');}},fallbackProvider:fallback});const r=await n.synthesize(named);assert.equal(r.source,'fallback');assert.equal(n.stats().cacheEntries,0);assert.doesNotMatch(JSON.stringify(r),/secret provider|Ana|Bruno/);assert.equal(calls,1);
 for(const bad of [()=>({...fallback(),generic:false}),()=>({...fallback(),voiceId:'wrong'}),()=>({...fallback(),sha256:'bad'}),()=>({...fallback(),reference:''}),()=>({...fallback(),contentType:'audio/mpeg'})]){const f=factory({transports:{microsoft:async()=>{throw Error('private');}},fallbackProvider:bad});assert.equal((await f.synthesize(fixed)).code,'UNAVAILABLE');}
 const unavailable=createCourtVoiceSynthesis();assert.equal((await unavailable.synthesize(fixed)).code,'UNAVAILABLE');
});
test('provider MIME/length/PCM header/container/rate validation fails closed without cache',async()=>{
 const cases=[{...wav(),contentType:'text/plain'}, {...wav(),bytes:Buffer.from('RIFFbad')}, {...wav(),sampleRateHz:16000}, {...wav(),channels:2}];
 const malformed=wav();malformed.bytes.writeUInt32LE(999,4);cases.push(malformed);const stereo=wav();stereo.bytes.writeUInt16LE(2,22);cases.push(stereo);const fmt=wav();fmt.bytes.writeUInt16LE(3,20);cases.push(fmt);const over=wav(100);cases.push(over);
 for(const value of cases){const m=factory({limits:{maxAudioBytes:64},transports:{microsoft:async()=>value}});assert.equal((await m.synthesize(fixed)).code,'UNAVAILABLE');assert.equal(m.stats().cacheBytes,0);}
});
test('configuration is bounded; requests cannot override authoritative profiles or install provider URL',async()=>{
 for(const options of [{limits:{ttlMs:0}},{limits:{unknown:1}},{limits:{maxConcurrent:999}},{transports:{tomas:async()=>wav()}},{engineVersions:{microsoft:''}}])assert.throws(()=>factory(options));
 const m=factory();assert.equal((await m.synthesize({...fixed,url:'https://unapproved.invalid'})).code,'INVALID_REQUEST');const c=new AbortController();c.abort();assert.equal((await m.synthesize({...fixed,signal:c.signal})).code,'ABORTED');assert.equal(m.stats().inflight,0);
});

test('timeout may select supplied generic without poisoning cache; abort during fallback and clear fence late result',async()=>{
 const fallback=()=>({...wav(),generic:true,voiceId:'es-AR-ElenaNeural',locale:'es-AR',sha256:hash(wav().bytes),reference:'explicit-approved-generic:test-only'});
 const m=factory({limits:{timeoutMs:10},transports:{microsoft:()=>new Promise(()=>{})},fallbackProvider:fallback});assert.equal((await m.synthesize(fixed)).source,'fallback');assert.equal(m.stats().cacheEntries,0);
 const wait=gate();let signal;const n=factory({transports:{microsoft:async()=>{throw Error('fail');}},fallbackProvider:p=>{signal=p.signal;return wait.promise;}});const abort=new AbortController();const pending=n.synthesize({...fixed,signal:abort.signal});await tick();abort.abort();assert.equal((await pending).code,'ABORTED');assert.equal(signal.aborted,true);wait.resolve(fallback());await tick();assert.equal(n.stats().inflight,0);
 const late=gate();const c=factory({transports:{microsoft:()=>late.promise}});const pc=c.synthesize(named);await tick();c.clear();late.resolve(wav());assert.equal((await pc).code,'ABORTED');await tick();assert.equal(c.stats().cacheBytes,0);
});
test('malformed empty/data/duration and failed internal clock do not become successful audio',async()=>{
 for(const clip of [wav(44),wav(96048)]){const m=factory({limits:{maxDurationSeconds:1},transports:{microsoft:async()=>clip}});assert.equal((await m.synthesize(fixed)).code,'UNAVAILABLE');}
 const m=factory({clock:()=>NaN});assert.equal((await m.synthesize(fixed)).code,'UNAVAILABLE');
});
