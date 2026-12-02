import { createHash, randomBytes } from 'node:crypto';
export const HIGHLIGHT_BUCKET='manual-highlights';
export const hashToken=t=>createHash('sha256').update(String(t)).digest('hex');
export const freshToken=()=>randomBytes(32).toString('base64url');
export const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
export function fail(message,status=400){throw Object.assign(new Error(message),{status});}
export function captureRequest(b={}){if(typeof b.requestId!=='string'||!/^[-\w]{8,100}$/.test(b.requestId))fail('Solicitud inválida.');if(!['panel','watch'].includes(b.source||'panel'))fail('Disparador inválido.');return {requestId:b.requestId,source:b.source||'panel'};}
export function participantIds(game,rows=[]){return [...new Set([...rows,...(Array.isArray(game.equipo_a_jugadores)?game.equipo_a_jugadores:[]),...(Array.isArray(game.equipo_b_jugadores)?game.equipo_b_jugadores:[])].map(x=>x?.user_id).filter(uuid))];}
export class HighlightBus{
 constructor(){this.connections=new Map();this.health=new Map();}
 attach(id,res){const old=this.connections.get(id);if(old&&old!==res)old.end();this.connections.set(id,res);this.health.delete(id);const clear=()=>{if(this.connections.get(id)===res){this.connections.delete(id);this.health.delete(id);}};res.on('close',clear);return clear;}
 ready(id){const h=this.health.get(id);return this.online(id)&&h?.ready===true&&Date.now()-h.at<7000;}
 updateHealth(id,ready){this.health.set(id,{ready:ready===true,at:Date.now()});}
 online(id){return !!this.connections.get(id)&&!this.connections.get(id).destroyed;}
 send(id,command){const res=this.connections.get(id);if(!res||res.destroyed)return false;try{res.write(`data: ${JSON.stringify(command)}\n\n`);return true;}catch{return false;}}
 disconnect(id){const r=this.connections.get(id);this.connections.delete(id);this.health.delete(id);r?.end();}
}
export function cameraCommand(capture,game){return {version:1,action:'capture.previous',commandId:capture.id,seconds:capture.seconds,trigger:capture.source,match:{sedeId:String(game.sede_id),cancha:String(game.cancha).trim(),partidoId:game.id},issuedAt:capture.created_at};}
export function storagePath(game,id){if(!uuid(game.id)||!uuid(id)||!Number.isSafeInteger(+game.sede_id)||+game.sede_id<=0)fail('Identificador inválido.');return `${game.sede_id}/${game.id}/${id}.mp4`;}
