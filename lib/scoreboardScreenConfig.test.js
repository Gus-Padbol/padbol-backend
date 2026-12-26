import test from'node:test';import assert from'node:assert/strict';import{normalizeScreenConfig}from'./scoreboardScreenConfig.js';
const config=()=>({lista:[{id:'a',nombre:'QA Marca',frase:'',logo:'',banda:true,cierre:true}],banda:true,velocidad:'normal',cierre:true,cierreSec:20,pausa:'now',idle:true,club:true});
test('screen options keep exact order and one closing brand without accepting executable logos',()=>{
 assert.equal(normalizeScreenConfig(config()).lista[0].nombre,'QA Marca');
 for(const patch of [{velocidad:'random'},{banda:'true'},{cierreSec:999},{admin:true},{lista:[{...config().lista[0],logo:'javascript:alert(1)'}]},{lista:[...config().lista,{...config().lista[0],id:'b'}]}])assert.throws(()=>normalizeScreenConfig({...config(),...patch}),e=>e.status===400);
});
test('mascara omitted keeps previous exact output shape',()=>{
 const out=normalizeScreenConfig(config());
 assert.equal('mascara' in out,false);
 assert.deepEqual(out,config());
});
test('mascara six allowed values are preserved with unrelated options intact',()=>{
 for(const mascara of ['inicial','actual','hibrida','arena','modotv','led']){
  const out=normalizeScreenConfig({...config(),mascara});
  assert.equal(out.mascara,mascara);
  assert.equal(out.lista[0].nombre,'QA Marca');
  assert.equal(out.velocidad,'normal');
 }
});
test('mascara unknown and non-string/null values are rejected with status 400',()=>{
 for(const mascara of ['foo','desconocida',null,5,true,{},[]])assert.throws(()=>normalizeScreenConfig({...config(),mascara}),e=>e.status===400);
});
