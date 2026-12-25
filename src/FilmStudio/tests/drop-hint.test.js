const test=require('node:test');
const assert=require('node:assert/strict');
const html=require('node:fs').readFileSync(require.resolve('../app/index.html'),'utf8');
const code=html.slice(html.indexOf('let dropHintTimer;'),html.indexOf('async function replaceFile('));
function setup(){
  const handlers=[],style={},imports=[],timers=new Set();
  require('node:vm').runInNewContext(code,{
    window:{addEventListener:(type,fn,capture=false)=>handlers.push({type,fn,capture})},
    $:()=>({style}),setTimeout:fn=>{timers.add(fn);return fn;},clearTimeout:fn=>timers.delete(fn),
    toWorld:()=>({x:1,y:2}),importFiles:files=>imports.push(files)
  });
  function fire(type,panel=false){
    for(const h of handlers)if(h.type===type && (!panel||h.capture))h.fn({
      key:'Escape',target:{closest:sel=>panel&&sel==='#agentPanel'},preventDefault(){},
      dataTransfer:{types:['Files'],files:['pic.png']}
    });
  }
  return {fire,style,imports,expire:()=>[...timers].forEach(fn=>fn())};
}
test('agent attachment hides the canvas hint even when drop propagation stops',()=>{
  const {fire,style,imports}=setup();
  fire('dragenter');assert.equal(style.display,'flex');
  fire('dragover',true);assert.equal(style.display,'none');
  fire('dragover');fire('drop',true);
  assert.equal(style.display,'none');assert.equal(imports.length,0);
});
test('unbalanced drag entries still import once and clear the hint',()=>{
  const {fire,style,imports}=setup();
  fire('dragenter');fire('dragenter');fire('drop');
  assert.equal(style.display,'none');assert.equal(imports.length,1);
});
test('leaving, cancelling or losing external drag events clears the hint',()=>{
  const {fire,style,expire}=setup();
  for(const type of ['blur','dragend','keydown','pagehide','pointerdown']){
    fire('dragover');fire(type);assert.equal(style.display,'none');
  }
  fire('dragenter');fire('dragleave');expire();assert.equal(style.display,'none');
  fire('dragover');expire();assert.equal(style.display,'none');
});
