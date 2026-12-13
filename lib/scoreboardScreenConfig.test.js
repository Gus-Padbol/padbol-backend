import test from'node:test';import assert from'node:assert/strict';import{normalizeScreenConfig}from'./scoreboardScreenConfig.js';
const config=()=>({lista:[{id:'a',nombre:'QA Marca',frase:'',logo:'',banda:true,cierre:true}],banda:true,velocidad:'normal',cierre:true,cierreSec:20,pausa:'now',idle:true,club:true});
test('screen options keep exact order and one closing brand without accepting executable logos',()=>{
 assert.equal(normalizeScreenConfig(config()).lista[0].nombre,'QA Marca');
 for(const patch of [{velocidad:'random'},{banda:'true'},{cierreSec:999},{admin:true},{lista:[{...config().lista[0],logo:'javascript:alert(1)'}]},{lista:[...config().lista,{...config().lista[0],id:'b'}]}])assert.throws(()=>normalizeScreenConfig({...config(),...patch}),e=>e.status===400);
});
