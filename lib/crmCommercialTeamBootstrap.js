import pg from 'pg';
import {createCommercialFollowupRuntime} from './crmCommercialFollowupWorker.js';
import {createCommercialTeamApi,registerCommercialTeamRoutes} from './crmCommercialTeamApi.js';
import {createCommercialTeamSender} from './crmCommercialTeamSender.js';
import {ensureTranslationCache} from './crmTranslation.js';
import {createCommercialTeamFormSender} from './crmCommercialTeamFormSender.js';
import {createCommercialTeamMedia} from './crmCommercialTeamMedia.js';
import {createWhatsappMediaRepository,createWhatsappMediaAccess} from './whatsappMediaAccess.js';
// One owner only: the caller replaces the old bootstrap, not invokes both.
// These gates are NOT evidence; they must be set only after verified readiness.
export function initializeCommercialRollout({app,db,authUserFromBearer,resolveTrustedSuperadmin,manualWhatsappSender,emailSender,legacyBootstrap,onNewLead=null,leadAnalyzer=null,translateMessage=null,channelProbe=null,sendApprovedTemplate=null,resolveApprovedTemplate=null,env=process.env,poolFactory,fetchImpl}={}) {
 if(env.CRM_COMMERCIAL_TEAM_ENABLED!=='true')return legacyBootstrap({app,db,authUserFromBearer,manualSender:manualWhatsappSender,env,poolFactory});
 // Preserve the existing owner when a team gate is missing; do not mount
 // either half of a new commercial surface.
 if(env.CRM_COMMERCIAL_CASES_ENABLED!=='true'||env.CRM_COMMERCIAL_CASES_RECOVERY_VERIFIED!=='true'||env.CRM_COMMERCIAL_TEAM_VERIFIED!=='true')return legacyBootstrap({app,db,authUserFromBearer,manualSender:manualWhatsappSender,env,poolFactory});
 const commercialDatabaseUrl=env.CRM_COMMERCIAL_CASES_DATABASE_URL||env.DATABASE_URL;
 if(!commercialDatabaseUrl||!db?.rpc||typeof authUserFromBearer!=='function'||typeof resolveTrustedSuperadmin!=='function'||typeof manualWhatsappSender!=='function'||typeof emailSender!=='function')throw Error('COMMERCIAL_TEAM_BOOTSTRAP_INVALID');
 const pool=poolFactory?poolFactory(commercialDatabaseUrl):new pg.Pool({connectionString:commercialDatabaseUrl,max:2});
 const repository=createWhatsappMediaRepository({supabaseAdmin:db,channelId:env.CRM_WHATSAPP_CHANNEL_ID,phoneNumberId:env.CRM_WHATSAPP_PHONE_NUMBER_ID});
 const mediaAccess=createWhatsappMediaAccess({repository,env,fetchImpl:fetchImpl||globalThis.fetch,authorizeConversation:async()=>{}});
 const retrieveMemberMedia=createCommercialTeamMedia({guard:async({actorId,superadmin,caseId,eventId})=>{const r=await db.rpc('crm_commercial_team_media_member',{p_actor:actorId,p_superadmin:superadmin,p_case:caseId,p_event:eventId});if(r.error)throw Object.assign(Error('UNAVAILABLE'),{status:503});return r.data},fetchMemberMedia:mediaAccess});
 const analyzeLead=typeof leadAnalyzer==='function'?async({user,superadmin,conversationId,requestId})=>{const r=await pool.query(`select c.id,c.source_ref,c.subject,c.inbound_body,c.qualification_data,ct.nombre,ct.email_normalized,ct.phone_normalized from public.crm_conversations c join public.crm_contacts ct on ct.id=c.contact_id where c.id=$1 and c.source_channel='email' and c.test_hidden_at is null and c.email_return_linked_to is null and public.crm_commercial_form_is_allowed(c.id)`,[conversationId]);const row=r.rows[0];if(!row||!row.source_ref)throw Object.assign(Error('ANALYSIS_CASE_UNAVAILABLE'),{code:'ANALYSIS_CASE_UNAVAILABLE'});return leadAnalyzer({ingest:{sourceId:row.source_ref,nombre:row.nombre,email:row.email_normalized,phone:row.phone_normalized,subject:row.subject,body:row.inbound_body,qualificationData:row.qualification_data},conversation:row,requestId,user,superadmin});}:null;
 const followup=createCommercialFollowupRuntime({pool,db,env,fetchImpl:fetchImpl||globalThis.fetch});
 followup.start();
 void ensureTranslationCache(pool).catch(()=>{});
 const api=createCommercialTeamApi({getFollowupReadiness:followup.readiness,analyzeLead,translateMessage,channelProbe,sendApprovedTemplate,resolveApprovedTemplate,db,pool,env,fetchImpl:fetchImpl||globalThis.fetch,resolveTrustedSuperadmin,retrieveMemberMedia,onNewLead,sendClaimed:createCommercialTeamSender({pool,send:manualWhatsappSender}),sendFormClaimed:createCommercialTeamFormSender({pool,send:emailSender})});
 registerCommercialTeamRoutes(app,{api,authUserFromBearer});
 return {enabled:true,pool,followup,api,mode:'team'};
}
