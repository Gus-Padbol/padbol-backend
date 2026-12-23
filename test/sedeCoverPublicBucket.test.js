import test from 'node:test';
import assert from 'node:assert/strict';
import { ensurePrivateCoverBucket } from '../lib/sedeCoverQa.js';
test('existing public sedes bucket with 20 objects is reused without create/update/policy calls', async () => {
 let created=0, updated=0;
 const storage={getBucket:async id=>{assert.equal(id,'sedes');return {data:{id:'sedes',name:'sedes',public:true,file_size_limit:null,allowed_mime_types:null,object_count:20}};},createBucket(){created++;},updateBucket(){updated++;}};
 assert.equal(await ensurePrivateCoverBucket(storage),true);assert.equal(created,0);assert.equal(updated,0);
});
test('missing bucket fails closed and never provisions at runtime', async () => {
 let created=0;
 await assert.rejects(ensurePrivateCoverBucket({getBucket:async()=>({error:{status:404,statusCode:'404'}}),createBucket(){created++;}}),e=>e.code==='COVER_BUCKET_UNAVAILABLE');
 assert.equal(created,0);
});
