'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../app/canvas-layout');

const group = (id,title,parentGroup,layoutRow) => ({id,title,kind:'group',layout:'rows',parentGroup,layoutRow});
const card = (id,kind,parentGroup,layoutRow) => ({id,kind,parentGroup,layoutRow,title:id});
const board = (id,parentGroup) => ({...group(id,'全片分镜',parentGroup),layout:'storyboard'});
const get = (p,id) => p.nodes.find(n=>n.id===id);

function check(project) {
  const boxes = new Map();
  for (const n of project.nodes) {
    const g = get(project,n.parentGroup);
    const frame = n.kind === 'group';
    const left=n.x, right=n.x+(n.w || 280), top=n.y-(frame ? 34 : 0);
    const bottom=n.y+(frame ? n.h : L.height(n));
    assert.ok([left,right,top,bottom].every(Number.isFinite),n.id);
    if (g) assert.ok(g.x<left && g.y<=top && g.x+g.w>right && g.y+g.h>bottom,n.id);
    if (!boxes.has(g)) boxes.set(g,[]);
    for (const b of boxes.get(g)) {
      assert.ok(left>=b.right || right<=b.left || top>=b.bottom || bottom<=b.top,n.id+' overlaps '+b.id);
    }
    boxes.get(g).push({id:n.id,left,right,top,bottom});
  }
  const expected = structuredClone(project);
  assert.equal(L.arrange(project),false);
  assert.deepEqual(project,expected);
}

test('imported cast rows share one column, ordered independently of file order', () => {
  const p = {nodes:[group('style','已选 · 立体动画'), group('cast-b','乙',null,1),
    group('story','故事与筹备'), board('board'), group('cast-a','甲',null,0),
    card('voice','audio','cast-a',2),card('face','image','cast-a',1),card('doc','text','cast-a',0),
    card('other','image','cast-b'),card('second','text','story',1),card('first','text','story',0)]};
  for (const n of p.nodes) Object.assign(n,{x:null,y:null,h:null,generatedLayout:{}});
  L.arrange(p);
  const a=get(p,'cast-a'), b=get(p,'cast-b'), stage=get(p,a.parentGroup);
  assert.ok(get(p,'story').x<stage.x && stage.x<get(p,'style').x && get(p,'style').x<get(p,'board').x);
  assert.equal(b.parentGroup,stage.id);
  assert.ok(a.y<b.y && a.x===b.x);
  assert.ok(get(p,'first').x<get(p,'second').x);
  assert.equal(get(p,'doc').y,get(p,'voice').y);
  assert.ok(get(p,'doc').x<get(p,'face').x && get(p,'face').x<get(p,'voice').x);
  check(p);
});

test('storyboard growth pushes later versions down and adjacent stages right', () => {
  const p = {nodes:[board('v1'),{...board('v2'),layoutRow:2},board('act','v1'),board('shot','act'),
    group('cast','人物与场景'),group('edit','后期'),card('doc','text','shot')]};
  L.arrange(p);
  const initial=structuredClone(p);
  p.nodes.push(card('video','video','shot'),...Array.from({length:8},(_,i)=>card('image'+i,'image','shot')));
  L.arrange(p);
  assert.ok(get(p,'v2').y>get(initial,'v2').y);
  assert.equal(get(p,'cast').x,get(initial,'cast').x);
  assert.ok(get(p,'edit').x>get(initial,'edit').x);
  assert.equal(get(p,'v1').x,get(p,'v2').x);
  check(p);
});

test('loose cards follow their purpose on rename and avoid colliding IDs', () => {
  const p={nodes:[group('auto-image','故事'),card('one','image'),card('two','image'),card('clip','video')]};
  L.arrange(p);
  const one=get(p,'one'), two=get(p,'two');
  assert.notEqual(one.parentGroup,'auto-image');
  assert.equal(one.parentGroup,two.parentGroup);
  one.title='竖版封面';
  L.arrange(p);
  assert.equal(get(p,one.parentGroup).title,'封面素材');
  assert.notEqual(one.parentGroup,two.parentGroup);
  two.title='横版封面';
  L.arrange(p);
  assert.equal(one.parentGroup,two.parentGroup);
  assert.equal(p.nodes.filter(n=>n.title==='图片素材').length,0);
  check(p);
});

test('older spatial groups, explicit root cards, orphan and cyclic imports are safe', () => {
  const p = {nodes:[{...group('g','美术'),x:0,y:0,w:980,h:600},
    {...group('child','布景','g'),x:24,y:80,w:400,h:400},
    {...card('old','image'),x:40,y:100},card('free','audio',null),card('orphan','video','gone'),
    group('x','甲','y'),group('y','乙','x')]};
  L.arrange(p);
  assert.equal(get(p,'old').parentGroup,'child');
  assert.equal(get(p,'free').parentGroup,null);
  assert.equal(get(p,get(p,'orphan').parentGroup).title,'视频素材');
  check(p);
});

test('dropping a card highlights the smallest frame and arranges nested cast without moving unrelated work',()=>{
  const outer=group('cast','人物'), inner=group('tao','人物 · 陶子','cast');
  const photo=card('photo','image','old'),voice=card('voice','audio','tao');
  const p={nodes:[outer,inner,voice,photo,group('old','备用'),card('other','text',null)]};
  L.arrange(p);
  const other=get(p,'other'); other.x=5000;
  get(p,'old').x=7000;
  const point={x:inner.x+30,y:inner.y+50};
  assert.equal(L.dropTarget(p.nodes,photo,point),inner);
  assert.equal(L.dropTarget(p.nodes,outer,point),undefined);
  assert.equal(L.dropTarget(p.nodes,photo,{x:-20,y:-20}),undefined);
  L.moveInto(p,photo,inner);
  assert.equal(photo.parentGroup,inner.id);
  assert.equal(other.x,5000);
  assert.ok(photo.x>=voice.x+280 && photo.x+280<=inner.x+inner.w);
  assert.equal(L.dropTarget(p.nodes,photo,point),undefined);
  assert.equal(L.dropTarget(p.nodes,photo,point,true),inner);
});

test('manual drop into a category survives later automatic organization',()=>{
  const photo=card('photo','image'),sound=card('sound','audio');
  const p={nodes:[photo,sound]};
  L.arrange(p);
  const target=get(p,sound.parentGroup);
  L.moveInto(p,photo,target);
  L.arrange(p);
  assert.equal(photo.parentGroup,target.id);
  check(p);
});

test('four production stages follow visible numbers, and manual positions survive reopening',()=>{
  const p={nodes:[group('G6','04 剪辑与交付'),board('G5'),group('G1','01 剧本与三轮校验'),group('G4','02 造型与产品')]};
  get(p,'G5').title='03 全片分镜 · 12镜 30秒';
  L.arrange(p);
  const order=()=>p.nodes.slice().sort((a,b)=>a.x-b.x).map(n=>n.id);
  assert.deepEqual(order(),['G1','G4','G5','G6']);
  const a=get(p,'G4'),b=get(p,'G5');
  [a.x,b.x]=[b.x,a.x];
  assert.equal(L.restoreWorkflow(p),false);
  for(const n of [a,b])n.generatedLayout.x=n.x;
  assert.equal(L.restoreWorkflow(p),true);
  assert.deepEqual(order(),['G1','G4','G5','G6']);
  check(p);
});

test('sparse storyboard uses only occupied columns, including linked reference cards',()=>{
  const p={nodes:[board('root'),board('one','root'),board('two','root'),card('src','image'),
    {...card('ref','image','one'),sourceId:'src'},card('clip','video','one'),card('solo','video','two')]};
  L.arrange(p);
  assert.equal(get(p,'ref').x,get(p,'one').x+26);
  assert.equal(get(p,'clip').x,get(p,'ref').x+160+16);
  assert.equal(get(p,'solo').x,get(p,'two').x+26);
  assert.equal(get(p,'two').x,get(p,'one').x+get(p,'one').w+24);
  check(p);
});
