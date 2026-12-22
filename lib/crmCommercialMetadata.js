// Read-only rich metadata enrichment. The caller must already have a scoped,
// authorized case projection and pass only that case's conversation id(s).
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TEXT_LIMITS=Object.freeze({verdict:2000,summary:4000,recommendation:3000,market:4000,climate:2000});
const LIST_LIMIT=12,LIST_ITEM_LIMIT=500,LOCATION_LIMIT=200;
const normalizeKey=value=>String(value??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]/gi,'').toLowerCase();
const textValue=(value,max=LOCATION_LIMIT)=>{if(typeof value!=='string')return null;const text=value.trim();return text&&text.length<=max?text:null;};
const objectValue=value=>{let parsed=value;if(typeof value==='string'){try{parsed=JSON.parse(value);}catch{return null;}}return parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?parsed:null;};
const validScore=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=100;
const validGrade=value=>typeof value==='string'&&/^[A-D]$/.test(value);
const validPriority=value=>typeof value==='string'&&/^[A-C]$/.test(value);
const validDate=value=>typeof value==='string'&&Number.isFinite(Date.parse(value));
const referenceFromId=id=>UUID.test(String(id||''))?`PB-${String(id).replaceAll('-','').toUpperCase()}`:null;
const shortReference=value=>/^[1-9][0-9]{5,11}$/.test(String(value??''))?`PB-${value}`:null;
const CITY_KEYS=new Set(['ciudad','ciudadoregion','city','cityregion','location']);
const COUNTRY_KEYS=new Set(['pais','country']);
function field(fields,keys){for(const [raw,value] of Object.entries(fields||{})){if(!keys.has(normalizeKey(raw)))continue;const text=textValue(value);if(text)return text;}return null;}
function locationFrom(formFields){const fields=objectValue(formFields);if(!fields)return null;const city=field(fields,CITY_KEYS),country=field(fields,COUNTRY_KEYS);return city||country?{...(city?{city}:{}),...(country?{country}:{})}:null;}
function cleanList(value){if(!Array.isArray(value))return null;const items=value.slice(0,LIST_LIMIT).map(item=>textValue(item,LIST_ITEM_LIMIT)).filter(Boolean);return items.length?items:null;}
function analysisDto(source){
  const value=objectValue(source);if(!value)return null;const dto={};
  for(const [field,max] of Object.entries(TEXT_LIMITS)){const text=textValue(value[field],max);if(text)dto[field]=text;}
  if(validPriority(value.priority))dto.priority=value.priority;
  const next=cleanList(value.next_steps);if(next)dto.next_steps=next;
  const risks=cleanList(value.risks);if(risks)dto.risks=risks;
  if(validScore(value.score))dto.score=value.score;
  const grade=validGrade(value.grade)?value.grade:(validGrade(value.qualificationGrade)?value.qualificationGrade:null);
  if(grade)dto.grade=grade;
  return Object.keys(dto).length?dto:null;
}
function canonicalVisibility(value){if(typeof value==='number')return Number.isSafeInteger(value)&&value>=0?value:null;if(typeof value==='string'&&/^(0|[1-9]\d{0,15})$/.test(value)){const parsed=Number(value);return Number.isSafeInteger(parsed)?parsed:null;}return null;}
function metadataForConversation(row,welcome){const metadata={};const conversationState=['nuevo','en_atencion','derivado','cerrado'].includes(row?.estado)?row.estado:null;if(conversationState)metadata.conversationState=conversationState;const visibility=canonicalVisibility(row?.test_visibility_version);if(visibility!==null)metadata.testVisibilityVersion=visibility;const testData=objectValue(row?.qualification_data);if(testData&&(testData.is_test===true||testData.isTest===true||testData.test===true||testData.commercial_test===true))metadata.isTest=true;const reference=referenceFromId(row?.id);if(reference){metadata.ticket_reference=reference;const short=shortReference(row?.ticket_number);if(short)metadata.short_ticket_reference=short;}const qualification=objectValue(row?.qualification_data);const analysis=analysisDto(qualification?.lead_analysis);if(analysis){metadata.leadAnalysis=analysis;if(analysis.score!==undefined)metadata.qualificationScore=analysis.score;if(analysis.grade)metadata.qualificationGrade=analysis.grade;}const location=locationFrom(qualification?.form_submission?.fields);if(location)metadata.location=location;if(welcome)metadata.welcome=welcome;return metadata;}
function rowsFrom(result){return result&&!result.error&&Array.isArray(result.data)?result.data:[];}
async function queryRows(builder){try{return rowsFrom(await builder);}catch{return[];}}


export const CONFIRMED_REPLY_STATUSES=Object.freeze(['sent','delivered','read']);
export const EXPLICIT_ACTIVITY_TYPES=Object.freeze(['phone_call','zoom_meeting','in_person_meeting','email','other','note']);
const SYSTEM_AUTHOR_PREFIXES=['automation:','system:','sistema:','inbound:','bot:','queue:'];
const SYSTEM_AUTHOR_EXACT=new Set(['system','sistema','inbound','experiencia-comercial','automation','bot']);
const NON_CONTACT_ACTIVITY_SUMMARY=/asignaci[oó]n de soporte|derivad|respuesta del contacto recibida|bienvenida por whatsapp|preparaci[oó]n de la revisi[oó]n visual|simulaci[oó]n del proyecto actualizada|alta manual del lead|automat/i;
export function isConfirmedReplyStatus(status){return CONFIRMED_REPLY_STATUSES.includes(String(status||'').trim().toLowerCase());}
export function isExplicitManagementActivity(row={}){
 const type=String(row.activity_type||'').trim().toLowerCase();
 if(!EXPLICIT_ACTIVITY_TYPES.includes(type))return false;
 const author=String(row.author||'').trim().toLowerCase();
 if(!author||SYSTEM_AUTHOR_EXACT.has(author)||SYSTEM_AUTHOR_PREFIXES.some(prefix=>author.startsWith(prefix)))return false;
 if(type==='note'&&NON_CONTACT_ACTIVITY_SUMMARY.test(String(row.summary||'')))return false;
 return true;
}
async function readPage(builder){
 try{const result=await builder;if(result?.error||!Array.isArray(result?.data))return {rows:null,error:true};return {rows:result.data,error:false};}catch{return {rows:null,error:true};}
}
async function readAllRows(db,table,columns,filters,orderColumn,{pageSize=500,maxPages=100}={}){
 const rows=[];let offset=0;
 for(let page=0;page<maxPages;page++){
  let query;
  try{
   query=db.from(table).select(columns);
   for(const [op,col,value] of filters){if(typeof query?.[op]!=='function')return {rows:null,error:true};query=query[op](col,value);}
   const canOrder=typeof query?.order==='function';
   const canRange=typeof query?.range==='function';
   if(!canOrder||!canRange)return {rows:null,error:true};
   if(canOrder)query=query.order(orderColumn,{ascending:false}).order('id',{ascending:false});
   if(canRange)query=query.range(offset,offset+pageSize-1);
  }catch{return {rows:null,error:true};}
  const canRange=typeof query?.range==='function';
  const result=await readPage(query);
  if(result.error)return {rows:null,error:true};
  rows.push(...result.rows);
  if(!canRange||result.rows.length<pageSize)return {rows,error:false};
  offset+=pageSize;
 }
 return {rows:null,error:true,truncated:true};
}
export async function commercialLastContactMap(db,{conversationIds=[]}={}){
 const ids=[...new Set((conversationIds||[]).filter(id=>UUID.test(String(id||''))).map(id=>String(id).toLowerCase()))];
 if(!ids.length)return new Map();
 const unknown=()=>new Map(ids.map(id=>[id,{lastContactAt:null,lastContactVerified:false}]));
 if(typeof db?.from!=='function')return unknown();
 const latest=new Map();
 const remember=(id,value)=>{const at=validDate(value)?Date.parse(value):null;if(at===null||!id)return;const previous=latest.get(id);if(previous===undefined||at>previous)latest.set(id,at);};
 for(let offset=0;offset<ids.length;offset+=100){
  const batch=ids.slice(offset,offset+100);
  const replies=await readAllRows(db,'crm_replies','conversation_id,status,created_at,id',[['in','status',CONFIRMED_REPLY_STATUSES],['in','conversation_id',batch]],'created_at');
  if(replies.error)return unknown();
  for(const row of replies.rows){const id=String(row?.conversation_id||'').toLowerCase();if(!batch.includes(id)||!isConfirmedReplyStatus(row?.status))continue;remember(id,row?.created_at);}
  const activities=await readAllRows(db,'crm_activities','conversation_id,activity_type,summary,author,created_at,id',[['in','activity_type',EXPLICIT_ACTIVITY_TYPES],['in','conversation_id',batch]],'created_at');
  if(activities.error)return unknown();
  for(const row of activities.rows){const id=String(row?.conversation_id||'').toLowerCase();if(!batch.includes(id)||!isExplicitManagementActivity(row))continue;remember(id,row?.created_at);}
  const calls=await readAllRows(db,'crm_commercial_team_calls','conversation_id,status,completed_at,id',[['in','status',['completed']],['in','conversation_id',batch]],'completed_at');
  if(calls.error)return unknown();
  for(const row of calls.rows){const id=String(row?.conversation_id||'').toLowerCase();if(!batch.includes(id)||String(row?.status||'').trim().toLowerCase()!=='completed')continue;remember(id,row?.completed_at);}
 }
 return new Map(ids.map(id=>[id,{lastContactAt:latest.has(id)?new Date(latest.get(id)).toISOString():null,lastContactVerified:true}]));
}

export async function commercialMetadataMap(db,{conversationIds=[],formConversationIds=[]}={}){
  if(typeof db?.from!=='function')return new Map();
  const ids=[...new Set(conversationIds.filter(id=>UUID.test(String(id||''))).map(id=>String(id).toLowerCase()))];
  if(!ids.length)return new Map();
  const authorized=new Set(ids);
  const formIds=[...new Set(formConversationIds.filter(id=>UUID.test(String(id||''))).map(id=>String(id).toLowerCase()).filter(id=>authorized.has(id)))];
  const conversations=new Map(),welcome=new Map();
  for(let offset=0;offset<ids.length;offset+=100){
    const batch=ids.slice(offset,offset+100);
    const rows=await queryRows(db.from('crm_conversations').select('id,ticket_number,qualification_data,test_visibility_version,estado').in('id',batch));
    for(const row of rows){const id=String(row?.id||'').toLowerCase();if(batch.includes(id))conversations.set(id,row);}
  }
  for(let offset=0;offset<formIds.length;offset+=100){
    const batch=formIds.slice(offset,offset+100);
    const rows=await (async()=>{try{return rowsFrom(await db.from('crm_form_welcome_dispatches').select('conversation_id,status,accepted_at').in('conversation_id',batch));}catch{return[];}})();
    for(const row of rows){
      if(row?.status!=='accepted')continue;
      const id=String(row.conversation_id||'').toLowerCase();if(!batch.includes(id))continue;
      const previous=welcome.get(id);
      if(!previous)welcome.set(id,{accepted:true,at:validDate(row.accepted_at)?row.accepted_at:null});
      else if(validDate(row.accepted_at)&&(!previous.at||Date.parse(row.accepted_at)>Date.parse(previous.at)))previous.at=row.accepted_at;
    }
  }
  const result=new Map();
  for(const id of ids){
    const row=conversations.get(id);if(!row)continue;
    const rawWelcome=welcome.get(id);
    const welcomeDto=rawWelcome?{state:'accepted',...(rawWelcome.at?{at:rawWelcome.at}:{})}:null;
    result.set(id,metadataForConversation(row,welcomeDto));
  }
  return result;
}
