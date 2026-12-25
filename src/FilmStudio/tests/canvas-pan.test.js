'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {runInNewContext} = require('node:vm');

const html = readFileSync(require.resolve('../app/index.html'), 'utf8');
const handlers = html.slice(html.indexOf('// ---------- 交互：平移'), html.indexOf('function deleteNode(id)'));

// Stage capture must win before a card can start a move, resize or link.
function element(name) {
  const listeners = [], classes = new Set([name]);
  return {
    classList: {
      add: c => classes.add(c), contains: c => classes.has(c),
      remove: (...names) => names.forEach(c => classes.delete(c)),
      toggle: (c,on) => on ? classes.add(c) : classes.delete(c)
    },
    closest: selector => selector.split(',').some(s => s.trim()===name || s.trim()==='.'+name),
    addEventListener(type,fn,options){ listeners.push({type,fn,capture:options===true || !!options?.capture}); },
    emit(type,event={},capture){
      for(const l of listeners){
        if(event.stopped)break;
        if(l.type===type && (capture===undefined || capture===l.capture)) l.fn(event);
      }
    },
    setPointerCapture(){}, focus(){}
  };
}

function fixture(){
  const stage=element('stage'), document=element('document'), window=element('window');
  const node=element('node'), group=element('gh');
  const card={id:'card',x:20,y:40}, frame={id:'frame',kind:'group',x:0,y:0};
  const S={project:{nodes:[card,frame]},view:{x:30,y:50,k:.5},sel:'prior'};
  document.querySelector=()=>null;
  node.style={};
  document.getElementById=id=>id==='n_frame'?group:id==='n_card'?node:null;
  const saved=[];

  const env={stage,document,window,S,byId:id=>S.project.nodes.find(n=>n.id===id),
    $:()=>({open:false}),ADD_ITEMS:[],world:{querySelectorAll:()=>[]},
    camera:{go:v=>Object.assign(S.view,v),flush(){}},finishViewEdit(){},
    CanvasLayout:require('../app/canvas-layout'),toWorld:(x,y)=>({x:(x-S.view.x)/S.view.k,y:(y-S.view.y)/S.view.k}),
    scheduleScene(){},nodeWidth:()=>280,nodeH:()=>208,renderedEdges:[],drawMini(){},renderAll(){},
    select(){},toast(){},markDirty:()=>saved.push(structuredClone(S.project)),
    nodes:()=>S.project.nodes,CastLayout:{index:()=>new Map()}};
  const {bindNode,bindGroup,mode}=runInNewContext(handlers+'\n({bindNode,bindGroup,mode:()=>drag?.mode})',env);
  bindNode(node,card);
  bindGroup(group,frame);
  function space(type='keydown',target=stage){
    const e={target,key:' ',code:'Space',preventDefault(){this.defaultPrevented=true;}};
    document.emit(type,e);
    return !!e.defaultPrevented;
  }
  function down(target){
    const e={target,pointerId:1,button:0,clientX:100,clientY:200,preventDefault(){},
      stopPropagation(){this.stopped=true;},stopImmediatePropagation(){this.stopped=true;}};
    stage.emit('pointerdown',e,true);
    if(target!==stage)target.emit('pointerdown',e);
    stage.emit('pointerdown',e,false);
    return mode();
  }
  return {S,stage,window,node,group,space,down,saved};
}

for(const start of ['node','group']){
  test('Space + drag over '+start+' pans in screen pixels without changing selection or geometry',()=>{
    const f=fixture(), original=structuredClone(f.S.project);
    assert.equal(f.space(),true);
    assert.equal(f.down(f[start]),'pan');
    const point={pointerId:1,clientX:140,clientY:188};
    f.stage.emit('pointermove',point);
    f.space('keyup');
    f.stage.emit('pointerup',point);
    assert.deepEqual(f.S.view,{x:70,y:38,k:.5});
    assert.deepEqual(f.S.project,original);
    assert.equal(f.S.sel,'prior');
    assert.equal(f.down(f[start]),'move');
  });
}

test('a Space click without dragging keeps the current selection',()=>{
  const f=fixture();
  f.space();
  assert.equal(f.down(f.node),'pan');
  f.stage.emit('pointerup',{pointerId:1,clientX:100,clientY:200});
  assert.equal(f.S.sel,'prior');
  assert.deepEqual(f.S.view,{x:30,y:50,k:.5});
});

test('holding Space across drags claims a connection port and a group, then releases both',()=>{
  const f=fixture();
  f.node.classList.add('port');
  f.node.classList.add('out');
  f.space();
  assert.equal(f.down(f.node),'pan');
  f.stage.emit('pointermove',{pointerId:1,clientX:150,clientY:230});
  f.stage.emit('pointerup',{pointerId:1,clientX:150,clientY:230});
  assert.equal(f.down(f.group),'pan');
  f.space('keyup');
  f.stage.emit('pointermove',{pointerId:1,clientX:60,clientY:185});
  f.stage.emit('pointerup',{pointerId:1,clientX:60,clientY:185});
  assert.deepEqual(f.S.view,{x:40,y:65,k:.5});
  assert.equal(f.down(f.node),'link');
});

test('typing spaces in an editor does not start panning',()=>{
  const f=fixture();
  assert.equal(f.space('keydown',element('input')),false);
  assert.equal(f.space('keydown',{isContentEditable:true}),false);
  assert.equal(f.down(f.node),'move');
});

test('losing focus without a keyup restores normal dragging',()=>{
  const f=fixture();
  assert.equal(f.space(),true);
  assert.equal(f.down(f.stage),'pan');
  f.window.emit('blur');
  assert.equal(f.stage.classList.contains('panning'),false);
  assert.equal(f.down(f.node),'move');
});

test('hover previews membership at half zoom, leaving clears it and releasing commits once',()=>{
  const f=fixture();
  const [card,frame]=f.S.project.nodes;
  Object.assign(frame,{x:500,y:0,w:400,h:500,title:'陶子'});
  f.S.multi=new Set();
  f.down(f.node);
  const inside={clientX:300,clientY:130,altKey:true};
  f.stage.emit('pointermove',inside);
  assert.ok(f.group.classList.contains('group-drop'));
  assert.equal(card.parentGroup,undefined);
  f.stage.emit('pointermove',{...inside,clientX:190});
  assert.ok(!f.group.classList.contains('group-drop'));
  f.stage.emit('pointermove',inside);
  f.stage.emit('pointerup',inside);
  assert.ok(!f.group.classList.contains('group-drop'));
  assert.equal(f.saved.length,1);
  assert.equal(f.saved[0].nodes[0].parentGroup,frame.id);
  assert.equal(card.x,frame.x+26);
});
