import test from 'node:test';
import assert from 'node:assert/strict';
import { registerAltaSedePublicRoutes } from '../routes/altaSedePublic.js';
const response=()=>({statusCode:200,set(){return this;},status(s){this.statusCode=s;return this;},json(b){this.body=b;return this;}});
test('public alta-sede surface exposes only GET /mia and POST /, with authenticated principal and no admin routes',async()=>{
 const routes=[];const calls=[];const auth=(req,res,next)=>{req.user={id:'verified'};next();};
 const service={crear:async args=>{calls.push(['create',args]);return{ok:true,alta:{id:1,estado:'provisoria',titular_email:'PRIVATE',idempotency_key:'SECRET'}};},getOwn:async args=>{calls.push(['own',args]);return{ok:true,alta:{id:1,estado:'provisoria'}};}};
 registerAltaSedePublicRoutes({app:{post:(...a)=>routes.push(a),get:(...a)=>routes.push(a)},authenticate:auth,service});
 assert.deepEqual(routes.map(r=>r[0]),['/api/alta-sede','/api/alta-sede/mia']);
 const post=routes[0][2],get=routes[1][2];
 let res=response();await post({user:{id:'verified'},headers:{'idempotency-key':'real'},body:{principal:{id:'spoof'}}},res);
 assert.equal(res.statusCode,201);assert.equal(calls[0][1].principal.id,'verified');assert.equal(calls[0][1].clave,'real');
 assert.doesNotMatch(JSON.stringify(res.body),/PRIVATE|SECRET|titular_email|idempotency/);
 res=response();await get({user:{id:'verified'}},res);assert.equal(res.statusCode,200);assert.equal(calls[1][1].principal.id,'verified');
});
test('public route returns 401 without principal and never calls service',async()=>{
 let called=0;const routes=[];registerAltaSedePublicRoutes({app:{post:(...a)=>routes.push(a),get:(...a)=>routes.push(a)},authenticate:(req,res,next)=>next(),service:{crear:async()=>{called++;},getOwn:async()=>{called++;}}});
 const res=response();await routes[0][2]({headers:{}},res);assert.equal(res.statusCode,401);assert.equal(called,0);
});
