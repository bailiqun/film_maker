const test = require('node:test');
const assert = require('node:assert/strict');
const cast = require('../app/cast-layout');

test('automatic placement shares one cast column, fitting each stage independently', () => {
  const nodes = [];
  function add(id,title,parentGroup,kind='group') {
    const n = {id,title,parentGroup,kind};
    assert.equal(cast.place(nodes,n),true);
    nodes.push(n);
    return n;
  }
  const first = add('a','人物与场景');
  const a = add('a0','小史','a');
  const image = add('i','小史','a0','image');
  const post = {id:'post',kind:'group',title:'后期',x:first.w+80,y:0,w:200};
  const sub = {id:'sub',parentGroup:'post',kind:'text',x:post.x+26,y:40};
  nodes.push(post,sub);
  const text = add('t','简介','a0','text');
  const audio = add('s','试音','a0','audio');
  const next = add('a1','丞相','a');
  const second = add('b','第三版 · 角色与物证');
  const portrait = add('p','沈言 · 红袍青年','b');
  add('pi','沈言','p','image');
  const voice = add('v','沈言 · 青年男声','b');
  add('va','试音','v','audio');
  assert.equal(first.x,second.x);
  assert.equal(first.y,second.y+second.h+84);
  assert.equal(image.y,text.y);
  assert.equal(audio.y,text.y);
  assert.equal(voice.y,portrait.y);
  assert.equal(voice.x,portrait.x+portrait.w+24);
  assert.equal(next.y,a.y+a.h+34+24);
  assert.equal(second.w,voice.x+voice.w+26-second.x);
  assert.ok(first.w>second.w);
  assert.equal(post.x,first.x+first.w+80);
  assert.equal(sub.x,post.x+26);
  const expected = structuredClone(nodes);
  next.y += 692;
  first.h += 692;
  const children = cast.index(nodes);
  for (const stage of [first,second]) cast.fit(stage,children);
  assert.deepEqual(nodes,expected);
});

test('standalone cards and nested groups retain measured clearance', () => {
  const root = {kind:'group',id:'r',title:'角色库',x:10,y:20};
  const g = {kind:'group',id:'g',title:'甲',parentGroup:'r'};
  const t = {kind:'text',id:'t',parentGroup:'g'};
  const map = {kind:'image',id:'m',parentGroup:'r'};
  cast.fit(root,cast.index([root,g,t,map]),n=>n===t?380:0);
  assert.equal(g.h,40+380+26);
  assert.equal(map.y,g.y+g.h+24);
  assert.equal(root.h,map.y+236+26-root.y);
  assert.equal(cast.isStage({...root,title:'人物分镜'}),false);
});
